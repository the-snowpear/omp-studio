import { cp, mkdtemp, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  RuntimeInstaller, assertSafeVersion, createRuntimeArchive, extractRuntimeArchive, writeJsonAtomic, verifyUpdateManifest,
  verifySignedArtifact, RUNTIME_ARTIFACT_LAYOUT, parseRuntimeInstallationManifest,
  type ComponentRelease, type SignedUpdateManifest, type UpdateComponent, type UnifiedUpdateSnapshot,
  type ActivateOptions, type UpdateErrorStage,
} from "@omp-studio/runtime-installer";
import { STUDIO_PROTOCOL_VERSION, type RuntimeInstallationManifest } from "@omp-studio/studio-protocol";
import { compareSemver } from "./chrome-app-update.js";
import { compareRuntimeVersions } from "./runtime-install.js";
import { installReporter, verificationReporter } from "./startup-progress.js";
import type { ReportStartup } from "./startup-progress-shared.js";
import { discoverUpdates, type DiscoveredUpdates } from "./update-discovery.js";
import { cachedUpdatePath, downloadDifferentialArtifact, isVerifiedFile, type DifferentialInput } from "./differential-artifact.js";
import type { UpdatePrefs } from "./update-prefs-store.js";
import type { HostLog } from "./host-log.js";
import { UpdateRestartBlockedError } from "./update-restart.js";
import { desktopText, getDesktopLanguage } from "./desktop-language-shared.js";
import { scheduledPromptsPauseWarning } from "./tray.js";

interface Journal {
  schema: 2; authorized: boolean;
  pending: Partial<Record<UpdateComponent, SignedUpdateManifest>>;
  previous: Partial<Record<UpdateComponent, SignedUpdateManifest>>;
  watermarks: Record<string, number>;
  rollbackApp?: SignedUpdateManifest;
  rollbackRequested?: boolean;
  runtimeTrial?: { version: string; previousVersion?: string };
  lastError?: string;
  lastErrorStage?: UpdateErrorStage;
  /** A desktop file whose new version failed to start and was swapped back; never offered again. */
  failedApp?: { version: string; sha256: string };
}

/** What the platform installer reports about the last desktop install, read once at startup. */
export interface DesktopInstallOutcome {
  /** "rolled-back": the new version failed to start and the previous one is back. "failed": nothing was replaced. */
  readonly status: "installed" | "rolled-back" | "failed" | "unconfirmed";
  readonly version: string;
  readonly message?: string;
}
export interface UpdateCoordinatorOptions {
  root: string; runtimeRoot: string; repo: string; platform: string; appVersion: string;
  keys: Readonly<Record<string, string | Buffer>>;
  prefs: { read(): Promise<UpdatePrefs> };
  snapshotChanged: (snapshot: UnifiedUpdateSnapshot) => void;
  readonly reportStartup?: ReportStartup;
  isBusy: () => boolean;
  getRestartBlocker?: () => string | undefined;
  scheduledPromptsCount?: () => number;
  confirmScheduledPromptsPause?: (warning: string) => Promise<boolean>;
  beforeQuit: (onShutdownStarted: () => void) => Promise<void>;
  /** Omitted for system-managed Linux installations. Runtime updates remain available. */
  installDesktop?: (path: string, release: ComponentRelease, rollback: boolean, envelope: SignedUpdateManifest, previous?: { path: string; envelope: SignedUpdateManifest }) => Promise<void>;
  manualDesktopDownload?: "app" | "firstInstall";
  linuxDesktopFormat?: "deb";
  desktopRequiresRollbackBase?: boolean;
  /** Why this installation cannot update itself (e.g. macOS App Translocation); undefined when it can. */
  preflightDesktop?: () => Promise<string | undefined>;
  /**
   * "startup" (Windows): a desktop update commits as soon as the new version starts.
   * "confirmed" (macOS): it commits in `confirmDesktopStartup`, once the new version is healthy;
   * until then the swap helper can still put the previous version back.
   */
  desktopCommit?: "startup" | "confirmed";
  desktopInstallOutcome?: () => Promise<DesktopInstallOutcome | undefined>;
  /**
   * Record the installed version as the rollback baseline even without its bytes
   * in the cache (macOS: a dmg install leaves no update zip). The next update then
   * downloads in full, and "restore previous version" becomes available after it.
   */
  trackAppBaselineWithoutBase?: boolean;
  restart: () => void; quit: () => void;
  differential?: DifferentialInput["differential"];
  fetcher?: typeof fetch;
  log?: HostLog;
  bundledRuntimeRoot?: string;
  initialInstallerPath?: string;
  /**
   * Test seam, and macOS's signature check in front of the smoke test;
   * production always runs the signed executable's real smoke test.
   */
  activateOptions?: ActivateOptions;
}

const components = ["app", "runtime"] as const;
type PrepareTarget = UpdateComponent | "all";
export type ReadyUpdateVersions = Partial<Record<UpdateComponent, string>>;

export class UpdateCoordinator {
  private journal: Journal = { schema: 2, authorized: false, pending: {}, previous: {}, watermarks: {} };
  private found: DiscoveredUpdates = {};
  private controller: AbortController | undefined;
  private activeTask: "check" | "prepare" | "rollback" | "apply" | undefined;
  private activePrepareTarget: PrepareTarget | undefined;
  private activePreparePromise: Promise<void> | undefined;
  private suppressedAutoDownloadKey: string | undefined;
  private disposing = false;
  private initialized = false;
  private journalInvalid = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly installer: RuntimeInstaller;
  private readonly cache: string;
  private snapshot: UnifiedUpdateSnapshot;
  constructor(private readonly options: UpdateCoordinatorOptions) {
    this.cache = join(options.root, "cache");
    this.installer = new RuntimeInstaller(options.runtimeRoot, { trustedKeys: options.keys });
    this.snapshot = { schema: 2, checking: false, app: { component: "app", currentVersion: options.appVersion, phase: "idle" }, runtime: { component: "runtime", phase: "idle" } };
  }
  get state(): UnifiedUpdateSnapshot {
    const runtime = this.journal.pending.runtime?.manifest.runtime ?? this.found.runtime?.manifest.runtime;
    const app = this.journal.pending.app?.manifest.app;
    const manual = !this.options.installDesktop ? this.found.app?.manifest : undefined;
    const manualFile = this.options.manualDesktopDownload === "firstInstall" ? manual?.firstInstall : manual?.app?.file;
    return structuredClone({ ...this.snapshot,
      app: { ...this.snapshot.app, ...(manualFile ? { manualInstallUrl: manualFile.url } : {}), ...(this.options.linuxDesktopFormat === "deb" ? { requiresSystemAuthorization: true } : {}) },
      runtime: { ...this.snapshot.runtime, blockedReason: runtime && this.snapshot.runtime.version
        ? this.runtimeCompatibilityBlocker(runtime, app?.version ?? this.options.appVersion, app?.studioProtocol) : undefined },
      rollbackAppVersion: this.journal.rollbackApp?.manifest.app?.version, rollbackAppPending: this.journal.rollbackRequested === true });
  }
  get hasRuntimeTrial(): boolean { return this.journal.runtimeTrial !== undefined; }
  private emit(): void { if (!this.disposing) this.options.snapshotChanged(this.state); }
  private save(): Promise<void> { return writeJsonAtomic(join(this.options.root, "transaction-v2.json"), this.journal); }
  private verify(value: unknown, kind?: UpdateComponent): SignedUpdateManifest { return verifyUpdateManifest(value, this.options.keys, this.options.repo, this.options.platform, kind === "app" ? this.options.linuxDesktopFormat : undefined); }
  /** A manual installation can supersede an ordinary prepared desktop update. */
  private async reconcileDesktopPending(): Promise<void> {
    const app = this.journal.pending.app?.manifest.app;
    if (!app || this.journal.rollbackRequested || compareSemver(app.version, this.options.appVersion) >= 0) return;
    const runtime = this.journal.pending.runtime?.manifest.runtime;
    if (runtime?.channel === "stable" && app.bundledRuntimeVersion === runtime.version &&
      !await isVerifiedFile(cachedUpdatePath(this.cache, runtime.file), runtime.file)) {
      delete this.journal.pending.runtime;
      this.snapshot.runtime = { component: "runtime", currentVersion: this.snapshot.runtime.currentVersion, phase: "idle" };
    }
    delete this.journal.pending.app;
    this.journal.authorized = false;
    this.snapshot.app = { component: "app", currentVersion: this.options.appVersion, phase: "idle" };
    await this.save();
    this.options.log?.write("info", "update.pending.superseded", `component=app version=${app.version}`);
    this.emit();
  }
  /** An external installation may have completed or superseded a prepared Runtime. */
  private async reconcileRuntimePending(reportStartup?: ReportStartup): Promise<Awaited<ReturnType<RuntimeInstaller["currentManifest"]>>> {
    const current = await this.installer.currentManifest(reportStartup && verificationReporter(reportStartup, "check")).catch(() => undefined);
    this.snapshot.runtime.currentVersion = current?.manifest.runtimeVersion;
    const envelope = this.journal.pending.runtime;
    const release = envelope?.manifest.runtime;
    const manifest = current?.manifest;
    const satisfied = (candidate: ComponentRelease | undefined): boolean => {
      if (!candidate || !manifest || manifest.channel !== candidate.channel || manifest.platform !== this.options.platform) return false;
      if ((compareRuntimeVersions(manifest.runtimeVersion, candidate.version) ?? 0) > 0) return true;
      return manifest.runtimeVersion === candidate.version && manifest.studioProtocol.min === candidate.studioProtocol.min &&
        manifest.studioProtocol.max === candidate.studioProtocol.max;
    };
    // Discovery can predate an external installation even before preparation
    // has created a journal entry.
    if (satisfied(this.found.runtime?.manifest.runtime)) {
      delete this.found.runtime;
      if (!envelope) {
        this.snapshot.runtime = { component: "runtime", currentVersion: manifest!.runtimeVersion, phase: "idle" };
        this.emit();
      }
    }
    if (!release || !manifest || !satisfied(release)) return current;
    // Only a matching release describes the installed bytes. An obsolete
    // candidate must not become the differential baseline for a newer install.
    if (manifest.runtimeVersion === release.version) this.journal.previous.runtime = envelope!;
    delete this.journal.pending.runtime;
    if (this.found.runtime?.manifest.runtime?.file.sha256 === release.file.sha256) delete this.found.runtime;
    this.snapshot.runtime = { component: "runtime", currentVersion: manifest.runtimeVersion, phase: "idle" };
    // A trial's rollback target belongs to the activation that created it.
    // Resolving stale pending state must never reset that recovery intent.
    if (!this.journal.pending.app && this.snapshot.app.phase !== "failed" &&
      (this.journal.lastErrorStage ?? "apply") === "apply") {
      delete this.journal.lastError;
      delete this.journal.lastErrorStage;
      if (this.snapshot.errorStage === "apply") {
        this.snapshot.error = undefined;
        this.snapshot.errorStage = undefined;
      }
    }
    await this.save();
    this.options.log?.write("info", "update.pending.satisfied", `component=runtime version=${release.version}`);
    this.emit();
    return current;
  }

  private restartBlocker(): string | undefined {
    return this.options.getRestartBlocker?.() ?? (this.options.isBusy() ? desktopText("任务仍在运行，请完成后重启更新", "Tasks are still running; wait until they finish before restarting to update") : undefined);
  }
  private async pruneCache(): Promise<void> {
    const retained = new Set<string>();
    for (const envelope of [...Object.values(this.journal.pending), ...Object.values(this.journal.previous), this.journal.rollbackApp]) {
      if (!envelope) continue;
      for (const component of [envelope.manifest.app, envelope.manifest.runtime]) if (component) { retained.add(component.file.sha256); retained.add(component.blockmap.sha256); }
    }
    for (const entry of await readdir(this.cache, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name) || retained.has(entry.name)) continue;
      const target = join(this.cache, entry.name);
      if (Date.now() - (await stat(target)).mtimeMs > 7 * 24 * 60 * 60 * 1000) await rm(target, { recursive: true, force: true });
    }
  }

  private verifyStartupRuntime(directory: string, stage: "packageCheck" | "restore") {
    const { reportStartup } = this.options;
    reportStartup?.(stage, stage === "restore" ? "recovery" : undefined);
    return verifySignedArtifact({
      directory, layout: RUNTIME_ARTIFACT_LAYOUT, parseManifest: parseRuntimeInstallationManifest,
      requireCovered: m => ["runtime-manifest.json", m.entrypoint], trustedKeys: this.options.keys,
      ...(reportStartup ? {
        watchFile: (manifest: RuntimeInstallationManifest) => manifest.entrypoint,
        onBytes: verificationReporter(reportStartup, stage),
      } : {}),
    });
  }

  /** Called before creating Host, so no Runtime process can hold a candidate open. */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const { reportStartup } = this.options;
    await mkdir(this.cache, { recursive: true });
    try {
      const raw = JSON.parse(await readFile(join(this.options.root, "transaction-v2.json"), "utf8")) as Journal;
      if (raw.schema !== 2 || typeof raw.authorized !== "boolean" || !raw.pending || !raw.previous || !raw.watermarks) throw new Error("Invalid update journal");
      for (const collection of [raw.pending, raw.previous]) for (const kind of ["app", "runtime"] as const) if (collection[kind]) collection[kind] = this.verify(collection[kind], kind);
      if (raw.rollbackApp) raw.rollbackApp = this.verify(raw.rollbackApp, "app");
      if (raw.rollbackRequested !== undefined && typeof raw.rollbackRequested !== "boolean") throw new Error("Invalid rollback intent");
      if (raw.runtimeTrial) {
        assertSafeVersion(raw.runtimeTrial.version);
        if (raw.runtimeTrial.previousVersion) assertSafeVersion(raw.runtimeTrial.previousVersion);
        // Older builds persisted a trial `attempts` counter; it is no longer
        // part of the schema but must not invalidate a still-valid journal.
        delete (raw.runtimeTrial as Record<string, unknown>).attempts;
      }
      for (const sequence of Object.values(raw.watermarks)) if (!Number.isSafeInteger(sequence) || sequence < 0) throw new Error("Invalid update watermark");
      this.journal = raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.journalInvalid = true;
        this.snapshot.error = desktopText("更新状态损坏；请从诊断恢复或重新安装，已停止自动更新", "Update state is corrupted; recover from Diagnostics or reinstall. Automatic updates have stopped.");
        this.snapshot.errorStage = "recovery";
        reportStartup?.("failed");
        this.emit(); return;
      }
    }
    await this.applyDesktopInstallOutcome();
    await this.reconcileDesktopPending();
    const app = this.journal.pending.app?.manifest.app;
    if (app && app.version === this.options.appVersion) {
      reportStartup?.("confirm", "update");
      if (this.options.desktopCommit !== "confirmed") this.promoteApp();
    }
    // A failed desktop installation leaves authorization pending; never activate
    // a Runtime requiring that desktop until the new executable actually starts.
    // A pending desktop matching this executable is started, awaiting confirmation.
    const otherDesktopPending = this.journal.pending.app !== undefined && this.journal.pending.app.manifest.app?.version !== this.options.appVersion;
    if (this.journal.authorized && otherDesktopPending && this.journal.pending.runtime?.manifest.runtime) {
      reportStartup?.("failed");
      this.snapshot.error = desktopText("桌面更新事务不完整，请使用历史 Setup 恢复", "Desktop update transaction is incomplete; recover using a previous Setup installer");
      this.snapshot.errorStage = "recovery";
      this.journal.authorized = false;
    }
    await this.reconcileRuntimePending(reportStartup);
    const runtimeEnvelope = this.journal.pending.runtime;
    if (this.journal.authorized && !otherDesktopPending && runtimeEnvelope?.manifest.runtime) {
      const release = runtimeEnvelope.manifest.runtime;
      try {
        this.assertRuntimeCompatible(release, this.options.appVersion);
        reportStartup?.("archive", "update");
        const archive = cachedUpdatePath(this.cache, release.file);
        if (!await isVerifiedFile(archive, release.file) && this.options.bundledRuntimeRoot) {
          await mkdir(join(this.cache, release.file.sha256), { recursive: true });
          await createRuntimeArchive(join(this.options.bundledRuntimeRoot, release.version), archive);
        }
        if (!await isVerifiedFile(archive, release.file)) throw new Error("Runtime archive checksum mismatch");
        const temp = await mkdtemp(join(this.options.root, "runtime-stage-"));
        try {
          reportStartup?.("extract");
          await extractRuntimeArchive(archive, temp);
          const verified = await this.verifyStartupRuntime(temp, "packageCheck");
          if (verified.manifest.runtimeVersion !== release.version || verified.manifest.channel !== release.channel || verified.manifest.platform !== this.options.platform || verified.manifest.studioProtocol.min !== release.studioProtocol.min || verified.manifest.studioProtocol.max !== release.studioProtocol.max) throw new Error("Runtime archive does not match catalog");
          const previous = await this.installer.current();
          // Recovery may re-enter after current.json switched but before the
          // final journal save. Keep the original trial's rollback target.
          if (this.journal.runtimeTrial?.version !== release.version) {
            const previousVersion = previous?.runtimeVersion === release.version
              ? previous.previousRuntimeVersion : previous?.runtimeVersion;
            this.journal.runtimeTrial = { version: release.version, ...(previousVersion ? { previousVersion } : {}) };
          }
          await this.save();
          const progress = reportStartup ? { onProgress: installReporter(reportStartup) } : undefined;
          await this.installer.install(temp, progress);
          await this.installer.activate(release.version, progress ? { ...this.options.activateOptions, ...progress } : this.options.activateOptions);
          this.journal.previous.runtime = runtimeEnvelope;
          delete this.journal.pending.runtime;
        } finally { await rm(temp, { recursive: true, force: true }); }
      } catch (error) {
        // A resumed activation can fail while the candidate is already active.
        // Leave its trial available for the Host-startup rollback path.
        if ((await this.installer.current().catch(() => undefined))?.runtimeVersion !== this.journal.runtimeTrial?.version) delete this.journal.runtimeTrial;
        this.snapshot.runtime = { ...this.snapshot.runtime, phase: "failed", message: String(error), errorStage: "recovery" };
        reportStartup?.("failed");
      }
    }
    this.journal.authorized = false;
    if (this.journal.lastError) {
      this.snapshot.error = this.journal.lastError;
      this.snapshot.errorStage = this.journal.lastErrorStage ?? "apply";
    }
    const current = await this.installer.current().catch(() => undefined);
    this.snapshot.runtime.currentVersion = current?.runtimeVersion;
    for (const kind of ["app", "runtime"] as const) {
      const release = this.journal.pending[kind]?.manifest[kind];
      if (!release || this.snapshot[kind].phase === "failed") continue;
      this.snapshot[kind] = kind === "app" && release.version === this.options.appVersion
        ? { ...this.snapshot[kind], version: release.version, phase: "verifying", message: desktopText("正在确认新版本", "Confirming new version") }
        : { ...this.snapshot[kind], version: release.version, phase: "ready" };
    }
    await this.save(); await this.pruneCache().catch(() => {}); this.emit();
  }

  private promoteApp(): void {
    if (this.journal.previous.app) this.journal.rollbackApp = this.journal.previous.app;
    this.journal.previous.app = this.journal.pending.app!;
    delete this.journal.pending.app;
    delete this.journal.rollbackRequested;
  }

  /** The swap helper's verdict: a version that failed to start is dropped and never offered again. */
  private async applyDesktopInstallOutcome(): Promise<void> {
    const outcome = await this.options.desktopInstallOutcome?.().catch(() => undefined);
    const pending = this.journal.pending.app?.manifest.app;
    if (!outcome || !pending || outcome.version !== pending.version || pending.version === this.options.appVersion) return;
    if (outcome.status !== "rolled-back" && outcome.status !== "failed") return;
    this.options.reportStartup?.("failed");
    const message = outcome.message ?? desktopText("桌面更新未能完成", "Desktop update could not complete");
    if (outcome.status === "rolled-back") {
      this.journal.failedApp = { version: pending.version, sha256: pending.file.sha256 };
      delete this.journal.pending.app;
      delete this.journal.rollbackRequested;
      await this.restoreCompatibleRuntime();
      this.snapshot.app = { ...this.snapshot.app, version: pending.version, phase: "failed", message, errorStage: "recovery" };
    }
    // If nothing was replaced, initialize() restores the verified package as ready.
    // Keep the failed install visible separately so the user can retry the same version.
    this.journal.authorized = false;
    this.journal.lastError = message;
    this.journal.lastErrorStage = "recovery";
  }

  /**
   * The failed desktop may already have activated a Runtime that this desktop
   * cannot talk to; go back to the previous Runtime when it verifies and can.
   */
  private async restoreCompatibleRuntime(): Promise<void> {
    const speaks = (protocol: { min: number; max: number }): boolean => protocol.min <= STUDIO_PROTOCOL_VERSION && protocol.max >= STUDIO_PROTOCOL_VERSION;
    try {
      const { reportStartup } = this.options;
      const active = await this.installer.currentManifest(reportStartup && verificationReporter(reportStartup, "check"));
      const previousVersion = (await this.installer.current())?.previousRuntimeVersion;
      if (!active || speaks(active.manifest.studioProtocol) || !previousVersion) return;
      const previous = await this.verifyStartupRuntime(join(this.options.runtimeRoot, "versions", previousVersion), "restore");
      if (speaks(previous.manifest.studioProtocol)) await this.installer.rollback();
      else this.options.reportStartup?.("failed");
    } catch {
      // The Host reports the incompatible Runtime; Diagnostics can still roll it back.
      this.options.reportStartup?.("failed");
    }
  }

  /** "confirmed" commit: the new desktop is healthy, so it becomes the installed version. */
  async confirmDesktopStartup(): Promise<void> {
    if (this.options.desktopCommit !== "confirmed" || this.journalInvalid || !this.initialized) return;
    const app = this.journal.pending.app?.manifest.app;
    if (!app || app.version !== this.options.appVersion) return;
    this.promoteApp();
    if (this.journal.failedApp?.sha256 === app.file.sha256) delete this.journal.failedApp;
    delete this.journal.lastError;
    delete this.journal.lastErrorStage;
    this.snapshot.error = undefined;
    this.snapshot.errorStage = undefined;
    this.snapshot.app = { component: "app", currentVersion: this.options.appVersion, phase: "idle" };
    await this.save(); await this.pruneCache().catch(() => {}); this.emit();
  }

  private runtimeCompatibilityBlocker(release: ComponentRelease, appVersion: string, protocol: ComponentRelease["studioProtocol"] = { min: STUDIO_PROTOCOL_VERSION, max: STUDIO_PROTOCOL_VERSION }): string | undefined {
    if (compareSemver(appVersion, release.minAppVersion) < 0) return desktopText(`Runtime 至少需要桌面 ${release.minAppVersion}，请先更新桌面`, `Runtime requires Desktop ${release.minAppVersion} or newer; update the desktop app first`);
    if (release.studioProtocol.min > protocol.max || release.studioProtocol.max < protocol.min) return desktopText("Runtime 需要兼容的桌面协议，请先更新桌面", "Runtime requires a compatible desktop protocol version; update the desktop app first");
    return undefined;
  }
  private assertRuntimeCompatible(release: ComponentRelease, appVersion: string, protocol?: ComponentRelease["studioProtocol"]): void {
    const reason = this.runtimeCompatibilityBlocker(release, appVersion, protocol);
    if (reason) throw new Error(reason);
  }
  async check(): Promise<UnifiedUpdateSnapshot> {
    if (this.activeTask || this.disposing || this.journalInvalid) return this.state;
    this.activeTask = "check";
    const controller = this.controller = new AbortController();
    try { return await this.runCheck(controller); }
    finally { this.activeTask = undefined; this.controller = undefined; }
  }

  private async runCheck(controller: AbortController): Promise<UnifiedUpdateSnapshot> {
    const deadline = new AbortController();
    const timeout = setTimeout(() => deadline.abort(new Error("Update check timed out")), 60_000);
    const signal = AbortSignal.any([controller.signal, deadline.signal]);
    this.snapshot.checking = true; this.snapshot.error = undefined; this.snapshot.errorStage = undefined; this.emit();
    try {
      const prefs = await this.options.prefs.read();
      await this.reconcileDesktopPending();
      const installedRuntime = await this.reconcileRuntimePending();
      if (this.journal.pending.runtime?.manifest.runtime?.channel !== undefined && this.journal.pending.runtime.manifest.runtime.channel !== prefs.runtimeChannel) {
        delete this.journal.pending.runtime;
        this.snapshot.runtime = { component: "runtime", currentVersion: this.snapshot.runtime.currentVersion, phase: "idle" };
      }
      this.found = await discoverUpdates({ repo: this.options.repo, platform: this.options.platform, keys: this.options.keys, mirror: prefs.mirrorPrefix, channel: prefs.runtimeChannel, signal, watermarks: this.journal.watermarks, currentVersions: { app: this.options.appVersion, runtime: this.snapshot.runtime.currentVersion }, cacheDirectory: join(this.options.root, "catalog-cache"), ...(this.options.linuxDesktopFormat ? { linuxDesktopFormat: this.options.linuxDesktopFormat } : {}), ...(this.options.log ? { log: this.options.log } : {}), ...(this.options.fetcher ? { fetcher: this.options.fetcher } : {}) });
      for (const kind of ["app", "runtime"] as const) {
        const baseline = this.found.baselines?.[kind], release = baseline?.manifest[kind];
        if (kind === "app" && !this.options.installDesktop) continue;
        if (!release || this.journal.previous[kind]?.manifest[kind]?.file.sha256 === release.file.sha256) continue;
        const path = cachedUpdatePath(this.cache, release.file);
        await mkdir(join(this.cache, release.file.sha256), { recursive: true });
        let usable = false;
        try {
          if (!await isVerifiedFile(path, release.file)) {
            if (kind === "app" && this.options.initialInstallerPath && await isVerifiedFile(this.options.initialInstallerPath, release.file)) await cp(this.options.initialInstallerPath, path);
            else if (kind === "runtime") await createRuntimeArchive(join(this.options.runtimeRoot, "versions", release.version), path);
          }
          usable = await isVerifiedFile(path, release.file);
        } catch { /* No usable base: next update downloads the complete artifact. */ }
        if (usable || (kind === "app" && this.options.trackAppBaselineWithoutBase)) this.journal.previous[kind] = baseline!;
      }
      for (const kind of ["app", "runtime"] as const) {
        const envelope = this.found[kind], release = envelope?.manifest[kind];
        if (!release) { if (!this.journal.pending[kind]) this.snapshot[kind] = { component: kind, currentVersion: this.snapshot[kind].currentVersion, phase: "idle" }; continue; }
        this.journal.watermarks[`${kind}:${release.channel}:${this.options.platform}`] = release.sequence;
        const current = this.snapshot[kind].currentVersion;
        const newer = kind === "app" ? compareSemver(release.version, current ?? "0.0.0") > 0 : installedRuntime?.manifest.channel !== release.channel || (compareRuntimeVersions(release.version, current ?? "0.0.0") ?? 1) > 0;
        const failedBefore = kind === "app" && this.journal.failedApp?.sha256 === release.file.sha256;
        if (!newer || failedBefore || (kind === "app" && release.version === prefs.skippedAppVersion)) {
          delete this.found[kind];
          if (!this.journal.pending[kind]) this.snapshot[kind] = { component: kind, currentVersion: current, phase: "idle" };
          continue;
        }
        if (!this.journal.pending[kind] && this.snapshot[kind].version !== release.version) {
          this.snapshot[kind] = { component: kind, currentVersion: current, version: release.version, totalBytes: release.file.size, phase: "idle" };
        }
        this.snapshot.releaseNotesUrl = envelope!.manifest.releaseNotesUrl;
      }
      if (this.suppressedAutoDownloadKey && this.autoDownloadKey() !== this.suppressedAutoDownloadKey) {
        this.suppressedAutoDownloadKey = undefined;
      }
      await this.save();
    } catch (error) {
      this.found = {}; // A retry must rediscover the signed catalog, not prepare a stale candidate.
      if (!controller.signal.aborted) {
        this.snapshot.error = error instanceof Error ? error.message : String(error);
        this.snapshot.errorStage = "check";
        this.options.log?.write("warn", "update.check.failed", this.snapshot.error);
      }
    } finally { clearTimeout(timeout); this.snapshot.checking = false; this.emit(); }
    return this.state;
  }

  private targetsFor(target: PrepareTarget): UpdateComponent[] {
    return components.filter(kind => {
      const release = this.found[kind]?.manifest[kind];
      if (!release || (target !== "all" && target !== kind)) return false;
      if (this.options.installDesktop) return true;
      return kind === "runtime" && (target === kind || !this.runtimeCompatibilityBlocker(release, this.options.appVersion));
    });
  }

  private matchesPending(kind: UpdateComponent): boolean {
    const release = this.found[kind]?.manifest[kind], pending = this.journal.pending[kind]?.manifest[kind];
    return !!release && !!pending && release.version === pending.version && release.channel === pending.channel && release.file.sha256 === pending.file.sha256;
  }

  private autoDownloadKey(): string | undefined {
    return this.targetsFor("all").filter(kind => !(this.matchesPending(kind) && this.snapshot[kind].phase === "ready"))
      .map(kind => {
        const release = this.found[kind]!.manifest[kind]!;
        return `${kind}:${release.channel}:${release.version}:${release.file.sha256}`;
      }).join("|") || undefined;
  }

  /** A cache miss may move work back to the desktop before the initially announced Runtime. */
  private releaseQueuedTransfer(active: UpdateComponent): void {
    for (const kind of components) {
      if (kind !== active && this.snapshot[kind].phase === "downloading") this.snapshot[kind].phase = "idle";
    }
  }

  private markDownloading(kind: UpdateComponent): void {
    this.releaseQueuedTransfer(kind);
    const release = this.found[kind]!.manifest[kind]!;
    this.snapshot[kind] = { component: kind, currentVersion: this.snapshot[kind].currentVersion, version: release.version,
      phase: "downloading", totalBytes: release.file.size };
  }

  /** IPC acknowledges ownership of the task; subsequent outcomes are snapshot events. */
  startPrepare(target: PrepareTarget = "all"): UnifiedUpdateSnapshot {
    if (this.journalInvalid) throw new Error(this.snapshot.error);
    if (this.journal.rollbackRequested) throw new Error(desktopText("桌面回滚已准备，请重启应用完成恢复", "Desktop rollback is staged; restart the app to finish recovery"));
    if (this.activeTask === "prepare" && (this.activePrepareTarget === "all" || this.activePrepareTarget === target)) return this.state;
    if (this.activeTask || this.disposing) throw new Error(desktopText("已有正在进行的更新任务", "An update task is already in progress"));
    this.activeTask = "prepare";
    this.activePrepareTarget = target;
    this.suppressedAutoDownloadKey = undefined;
    this.snapshot.error = undefined;
    this.snapshot.errorStage = undefined;
    const controller = this.controller = new AbortController();
    const first = this.targetsFor(target).find(kind => !this.matchesPending(kind));
    if (first) this.markDownloading(first);
    else this.snapshot.checking = !this.found.app && !this.found.runtime;
    this.activePreparePromise = this.runPrepare(target, controller, first).finally(() => {
      // A component may have finished its journal write while cancellation was in flight.
      if (controller.signal.aborted && !this.disposing) this.suppressedAutoDownloadKey = this.autoDownloadKey();
      this.activeTask = undefined;
      this.controller = undefined;
      this.activePrepareTarget = undefined;
      this.activePreparePromise = undefined;
      this.snapshot.checking = false;
      this.emit();
    });
    // The waiting entry point retains the rejection; IPC observes the error via the snapshot.
    void this.activePreparePromise.catch(() => {});
    this.emit();
    return this.state;
  }

  async prepare(target: PrepareTarget = "all"): Promise<void> {
    this.startPrepare(target);
    await this.activePreparePromise;
  }

  private async runPrepare(target: PrepareTarget, controller: AbortController, active: UpdateComponent | undefined): Promise<void> {
    const { signal } = controller;
    try {
      await this.reconcileDesktopPending();
      await this.reconcileRuntimePending();
      signal.throwIfAborted();
      if (!this.found.app && !this.found.runtime) await this.runCheck(controller);
      if (this.snapshot.error) throw new Error(this.snapshot.error);
      signal.throwIfAborted();
      const prefs = await this.options.prefs.read();
      for (const kind of this.targetsFor(target)) {
        active = kind;
        signal.throwIfAborted();
        const envelope = this.found[kind]!, release = envelope.manifest[kind]!;
        if (kind === "app" && this.options.preflightDesktop) {
          const reason = await this.options.preflightDesktop();
          if (reason !== undefined) {
            this.snapshot.app = { ...this.snapshot.app, version: release.version, phase: "failed", message: reason, errorStage: "prepare" }; this.emit();
            if (target === "app") throw new Error(reason);
            continue;
          }
        }
        if (kind === "runtime" && release.channel !== prefs.runtimeChannel) throw new Error(desktopText("Runtime 通道已更改，请重新检查更新", "Runtime channel changed; check for updates again"));
        if (kind === "runtime") {
          const targetApp = this.journal.pending.app?.manifest.app?.version ?? this.options.appVersion;
          const protocol = this.journal.pending.app?.manifest.app?.studioProtocol ?? { min: STUDIO_PROTOCOL_VERSION, max: STUDIO_PROTOCOL_VERSION };
          const reason = this.runtimeCompatibilityBlocker(release, targetApp, protocol);
          if (reason) throw new Error(reason);
        }
        if (kind === "app" && this.options.desktopRequiresRollbackBase) {
          const previous = this.journal.previous.app?.manifest.app;
          if (!previous || previous.version !== this.options.appVersion) throw new Error(desktopText("找不到当前版本的签名 deb 清单，无法准备恢复包；请手动安装新版", "The signed deb catalog for the installed version is unavailable; install the new version manually"));
          if (!await isVerifiedFile(cachedUpdatePath(this.cache, previous.file), previous.file)) {
            this.markDownloading(kind);
            await downloadDifferentialArtifact({ release: previous, root: this.cache, mirror: prefs.mirrorPrefix, signal, fetcher: this.options.fetcher, ...(this.options.log ? { log: this.options.log } : {}),
              progress: (_method, receivedBytes, totalBytes) => { this.snapshot.app = { ...this.snapshot.app, receivedBytes, totalBytes, message: desktopText("正在准备当前版本的恢复包", "Preparing the current version for recovery") }; this.emit(); } });
          }
        }
        const bundled = kind === "runtime" && release.channel === "stable" && this.journal.pending.app?.manifest.app?.bundledRuntimeVersion === release.version;
        if (this.matchesPending(kind) && (bundled || await isVerifiedFile(cachedUpdatePath(this.cache, release.file), release.file))) {
          Object.assign(this.snapshot[kind], { phase: "ready", message: undefined, errorStage: undefined });
          continue;
        }
        this.markDownloading(kind);
        this.emit();
        if (bundled) Object.assign(this.snapshot.runtime, { method: "reuse", receivedBytes: 0, totalBytes: 0 });
        else await downloadDifferentialArtifact({ release, previous: this.journal.previous[kind]?.manifest[kind], root: this.cache, mirror: prefs.mirrorPrefix, signal, fetcher: this.options.fetcher, differential: this.options.differential, ...(this.options.log ? { log: this.options.log } : {}),
          progress: (method, receivedBytes, totalBytes, message) => { this.snapshot[kind] = { ...this.snapshot[kind], method, receivedBytes, totalBytes, message }; this.emit(); },
        });
        signal.throwIfAborted();
        this.journal.pending[kind] = envelope;
        await this.save();
        this.snapshot[kind].phase = "ready";
        if (kind === "runtime" && (await this.installer.current())?.runtimeVersion === release.version) await this.reconcileRuntimePending();
        // Publish the handoff together with the next component's start, not an intermediate all-idle frame.
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (signal.aborted) {
        const interrupted = components.find(kind => this.snapshot[kind].phase === "downloading") ?? active;
        if (interrupted && this.snapshot[interrupted].phase !== "ready") {
          this.snapshot[interrupted] = { ...this.snapshot[interrupted], phase: "cancelled", message: undefined, errorStage: undefined };
        }
      } else if (active) {
        this.releaseQueuedTransfer(active);
        this.snapshot[active] = { ...this.snapshot[active], phase: "failed", message, errorStage: "prepare" };
      } else if (!this.snapshot.error) {
        this.snapshot.error = message;
        this.snapshot.errorStage = "prepare";
      }
      if (!signal.aborted) this.options.log?.write("warn", "update.prepare.failed", `component=${active ?? target} ${message}`);
      throw error;
    }
  }

  cancel(): void {
    if (!this.disposing && this.activeTask === "prepare") this.suppressedAutoDownloadKey = this.autoDownloadKey();
    this.controller?.abort(new Error("Update cancelled"));
  }
  async apply(expected?: ReadyUpdateVersions): Promise<{ ok: boolean; deferred?: boolean; message?: string }> {
    if (this.journalInvalid) return { ok: false, message: this.snapshot.error ?? "Invalid update journal" };
    if (this.activeTask || this.disposing) return { ok: false, message: desktopText("更新尚未准备完成", "Update is not ready to apply yet") };
    this.activeTask = "apply";
    let stopped = false;
    try {
      await this.reconcileDesktopPending();
      const hadReadyRuntime = this.snapshot.runtime.phase === "ready";
      await this.reconcileRuntimePending();
      // A failed/cancelled replacement can leave an older verified file in the journal.
      // Only authorize versions that are still ready and were shown when Restart was clicked.
      const pending: Journal["pending"] = {};
      for (const kind of components) {
        const part = this.snapshot[kind];
        const version = part.phase === "ready" ? part.version : undefined;
        const envelope = this.journal.pending[kind];
        if ((expected && expected[kind] !== version) || (version && version !== envelope?.manifest[kind]?.version)) {
          return { ok: false, deferred: true, message: desktopText("更新版本已变化，请确认后再重启。", "The updates have changed. Review the versions before restarting.") };
        }
        if (version && envelope) pending[kind] = envelope;
      }
      const pendingApp = pending.app;
      if (!pendingApp && !pending.runtime) return hadReadyRuntime && !this.journal.pending.runtime ? { ok: true } : { ok: false, message: desktopText("没有待应用的更新", "No pending update to apply") };
      const blocker = this.restartBlocker();
      if (blocker) throw new UpdateRestartBlockedError(blocker);
      const prefs = await this.options.prefs.read();
      if (pending.runtime?.manifest.runtime?.channel && pending.runtime.manifest.runtime.channel !== prefs.runtimeChannel) throw new Error(desktopText("Runtime 通道已更改，请重新检查更新", "Runtime channel changed; check for updates again"));
      for (const kind of ["app", "runtime"] as const) {
        const envelope = pending[kind];
        if (!envelope) continue;
        const release = this.verify(envelope, kind).manifest[kind]!;
        const bundled = kind === "runtime" && release.channel === "stable" && pendingApp?.manifest.app?.bundledRuntimeVersion === release.version;
        if (!bundled && !await isVerifiedFile(cachedUpdatePath(this.cache, release.file), release.file)) throw new Error("Update checksum mismatch before apply");
      }
      // Pending components can come from different checks/preparation attempts.
      // Validate the final pair after authentication, immediately before quit.
      const targetApp = pendingApp?.manifest.app;
      const targetRuntime = pending.runtime?.manifest.runtime;
      if (targetRuntime) {
        this.assertRuntimeCompatible(targetRuntime, targetApp?.version ?? this.options.appVersion,
          targetApp?.studioProtocol);
      } else if (targetApp) {
        const current = await this.installer.currentManifest();
        if (current && (current.manifest.studioProtocol.max < targetApp.studioProtocol.min || current.manifest.studioProtocol.min > targetApp.studioProtocol.max)) throw new Error(desktopText("请同时准备兼容的 Runtime 更新", "Prepare a compatible Runtime update together"));
      }
      const scheduledCount = this.options.scheduledPromptsCount?.() ?? 0;
      if (scheduledCount > 0 && this.options.confirmScheduledPromptsPause &&
        !await this.options.confirmScheduledPromptsPause(scheduledPromptsPauseWarning(getDesktopLanguage(), scheduledCount))) {
        return { ok: true, deferred: true, message: desktopText("已取消重启，定时提示词继续等待发送", "Restart cancelled; scheduled prompts remain active") };
      }
      const finalBlocker = this.restartBlocker();
      if (finalBlocker) throw new UpdateRestartBlockedError(finalBlocker);
      delete this.journal.lastError;
      delete this.journal.lastErrorStage;
      this.snapshot.error = undefined;
      this.snapshot.errorStage = undefined;
      this.journal.pending = pending;
      this.journal.authorized = true;
      await this.save();
      for (const kind of components) {
        if (pending[kind]) this.snapshot[kind] = { ...this.snapshot[kind], phase: "applying", message: undefined, errorStage: undefined };
      }
      this.emit();
      await this.options.beforeQuit(() => { stopped = true; });
      // Older injected ports do not report the marker, but a completed shutdown
      // still needs recovery if the platform installer subsequently fails.
      stopped = true;
      this.options.log?.write("info", "update.apply.started");
      const app = pendingApp?.manifest.app;
      if (app) {
        // Shutdown takes seconds; re-verify the exact bytes about to be
        // executed so a cache swap in that window cannot launch them.
        if (!await isVerifiedFile(cachedUpdatePath(this.cache, app.file), app.file)) throw new Error("Update checksum mismatch after shutdown");
        if (!this.options.installDesktop) throw new Error(desktopText("请从发布页下载 Linux 安装包完成桌面升级", "Download the Linux installer from the release page to upgrade the desktop app"));
        const previous = this.journal.previous.app;
        const previousRelease = previous ? this.verify(previous, "app").manifest.app : undefined;
        const previousPath = previousRelease ? cachedUpdatePath(this.cache, previousRelease.file) : undefined;
        const backup = previous && previousRelease && previousPath && await isVerifiedFile(previousPath, previousRelease.file) ? { path: previousPath, envelope: previous } : undefined;
        await this.options.installDesktop(cachedUpdatePath(this.cache, app.file), app, this.journal.rollbackRequested === true, this.verify(pendingApp, "app"), backup);
        this.options.quit();
      } else this.options.restart();
      return { ok: true };
    } catch (error) {
      this.journal.authorized = false;
      for (const kind of ["app", "runtime"] as const) {
        if (this.snapshot[kind].phase === "applying") this.snapshot[kind].phase = "ready";
      }
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof UpdateRestartBlockedError && !stopped) {
        delete this.journal.lastError;
        delete this.journal.lastErrorStage;
        this.snapshot.error = undefined;
        this.snapshot.errorStage = undefined;
        await this.save();
        this.emit();
        this.options.log?.write("info", "update.apply.deferred", message);
        return { ok: true, deferred: true, message };
      }
      this.journal.lastError = message;
      this.journal.lastErrorStage = "apply";
      this.snapshot.error = message;
      this.snapshot.errorStage = "apply";
      this.emit();
      this.options.log?.write("error", "update.apply.failed", `shutdownStarted=${stopped} ${message}`);
      try { await this.save(); }
      finally { if (stopped) this.options.restart(); }
      return { ok: false, message };
    } finally { this.activeTask = undefined; }
  }
  async rollbackDesktop(): Promise<{ ok: boolean; message?: string }> {
    if (this.activeTask || this.disposing || this.options.isBusy()) return { ok: false, message: desktopText("请先完成任务和下载", "Finish running tasks and downloads first") };
    const envelope = this.journal.rollbackApp;
    if (!envelope?.manifest.app) return { ok: false, message: desktopText("没有可验证的上一桌面版本，请下载历史安装包恢复", "No verifiable previous desktop version is available; download a previous installer to recover") };
    this.activeTask = "rollback";
    const controller = this.controller = new AbortController();
    try {
      const app = this.verify(envelope, "app").manifest.app!;
      const runtime = await this.installer.currentManifest();
      if (runtime && (runtime.manifest.studioProtocol.min > app.studioProtocol.max || runtime.manifest.studioProtocol.max < app.studioProtocol.min)) return { ok: false, message: desktopText("当前 Runtime 与上一桌面不兼容，请先回滚 Runtime", "Current Runtime is incompatible with the previous desktop version; roll back the Runtime first") };
      const prefs = await this.options.prefs.read();
      await downloadDifferentialArtifact({ release: app, root: this.cache, mirror: prefs.mirrorPrefix, signal: controller.signal, fetcher: this.options.fetcher, ...(this.options.log ? { log: this.options.log } : {}), progress: () => {} });
      this.journal.pending = { app: envelope };
      this.journal.rollbackRequested = true;
      await this.save();
      this.snapshot.runtime = { component: "runtime", currentVersion: this.snapshot.runtime.currentVersion, phase: "idle" };
      this.snapshot.app = { ...this.snapshot.app, version: app.version, phase: "ready", message: desktopText("上一版本已准备，点击重启恢复", "Previous version is staged; click Restart to recover") }; this.emit();
      return { ok: true };
    } catch (error) { return { ok: false, message: String(error) }; }
    finally { this.controller = undefined; this.activeTask = undefined; }
  }
  /** Returns true only when Host should be recreated on the verified previous Runtime. */
  async completeStartup(ready: boolean, workspaceSelected: boolean): Promise<boolean> {
    const trial = this.journal.runtimeTrial;
    if (!trial || !workspaceSelected) return false;
    if (ready) { delete this.journal.runtimeTrial; await this.save(); return false; }
    try {
      if (!trial.previousVersion) throw new Error(desktopText("没有可回退的 Runtime", "No previous Runtime to roll back to"));
      const directory = join(this.options.runtimeRoot, "versions", trial.previousVersion);
      const old = await this.verifyStartupRuntime(directory, "restore");
      if (old.manifest.studioProtocol.min > STUDIO_PROTOCOL_VERSION || old.manifest.studioProtocol.max < STUDIO_PROTOCOL_VERSION) throw new Error(desktopText("上一 Runtime 与当前桌面不兼容", "Previous Runtime is incompatible with the current desktop version"));
      const { reportStartup, activateOptions } = this.options;
      await this.installer.activate(trial.previousVersion, reportStartup ? { ...activateOptions, onProgress: installReporter(reportStartup) } : activateOptions);
      this.snapshot.runtime = { component: "runtime", currentVersion: trial.previousVersion, phase: "failed", message: desktopText("新 Runtime 启动失败，已恢复上一版本", "New Runtime failed to start; restored the previous version"), errorStage: "recovery" };
      delete this.journal.runtimeTrial; await this.save(); this.emit(); return true;
    } catch (error) {
      this.options.reportStartup?.("failed");
      this.snapshot.runtime = { ...this.snapshot.runtime, phase: "failed", message: desktopText(`Runtime 恢复失败：${String(error)}`, `Runtime recovery failed: ${String(error)}`), errorStage: "recovery" };
      delete this.journal.runtimeTrial; await this.save(); this.emit(); return false;
    }
  }
  startBackground(): void {
    const tick = async () => {
      try {
        const prefs = await this.options.prefs.read();
        if (!prefs.autoCheck || this.disposing || this.activeTask || this.journal.rollbackRequested) return;
        await this.check();
        const latestPrefs = await this.options.prefs.read();
        if (this.disposing || this.activeTask || this.snapshot.error || !latestPrefs.autoCheck || latestPrefs.autoDownload === false) return;
        if (!this.targetsFor("all").length) return;
        const key = this.autoDownloadKey();
        if (key && key === this.suppressedAutoDownloadKey) return;
        await this.prepare();
      } catch { /* Errors are represented by snapshot; no background dialog. */ }
    };
    this.initialTimer = setTimeout(() => void tick(), 15_000);
    this.timer = setInterval(() => void tick(), 4 * 60 * 60 * 1000);
    this.initialTimer.unref(); this.timer.unref();
  }
  dispose(): void {
    this.disposing = true;
    clearTimeout(this.initialTimer);
    clearInterval(this.timer);
    this.cancel();
  }
}
