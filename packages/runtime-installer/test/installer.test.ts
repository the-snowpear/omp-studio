import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import { truncateSync } from "node:fs";
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { RuntimeInstaller, RuntimeInstallationReferencedError, type InstallProgress, type RuntimeInstallerOptions } from "../src/index.js";

const passingSelfCheck = { run: async () => undefined };
const { privateKey: signingKey, publicKey } = generateKeyPairSync("ed25519");
const trustedPublicKey = publicKey.export({ type: "spki", format: "pem" });

function runtimeInstaller(root: string, options: RuntimeInstallerOptions = {}): RuntimeInstaller {
  return new RuntimeInstaller(root, { trustedKeys: { "test-key": trustedPublicKey }, ...options });
}

async function writeSignature(directory: string, manifest: string, checksums: string): Promise<void> {
  const payload = Buffer.concat([Buffer.from(manifest), Buffer.from("\0"), Buffer.from(checksums)]);
  await writeFile(
    join(directory, "runtime-signature.json"),
    `${JSON.stringify({
      algorithm: "ed25519",
      keyId: "test-key",
      payloadSha256: createHash("sha256").update(payload).digest("hex"),
      signature: sign(null, payload, signingKey).toString("base64url"),
    })}\n`,
  );
}

async function artifact(
  parent: string,
  version: string,
  content = `omp-${version}`,
  channel: "stable" | "canary" = "stable",
  platform = "win32-x64",
): Promise<string> {
  const directory = join(parent, `artifact-${version}`);
  await mkdir(directory);
  const entrypoint = platform.startsWith("win32-") ? "omp.exe" : "omp";
  await writeFile(join(directory, entrypoint), content);
  const manifest = `${JSON.stringify({
      runtimeVersion: version,
      upstreamVersion: "0.0.0",
      upstreamCommit: "45e12e5bb758198a920c6070e7e64cb33b21beac",
      patchsetVersion: "0.1.0",
      studioProtocol: { min: 1, max: 1 },
      profile: "full-parity-v1",
      capabilityHash: "capability-fixture",
      commandManifestHash: "command-fixture",
      platform,
      entrypoint,
      channel,
    })}\n`;
  await writeFile(join(directory, "runtime-manifest.json"), manifest);
  const digest = createHash("sha256").update(content).digest("hex");
  const manifestDigest = createHash("sha256").update(manifest).digest("hex");
  const checksums = `${JSON.stringify({
      algorithm: "sha256",
      files: { [entrypoint]: digest, "runtime-manifest.json": manifestDigest },
    })}\n`;
  await writeFile(join(directory, "checksums.json"), checksums);
  await writeSignature(directory, manifest, checksums);
  return directory;
}

test("installation meters verified entrypoints only, skips copying on reuse, and repairs a failed check", async context => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-runtime-progress-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root);
  const size = 32 * 1024 * 1024 + 17;
  const source = await artifact(temporary, "v1", "x".repeat(size));
  const events: Parameters<InstallProgress>[] = [];
  const onProgress: InstallProgress = (...event) => {
    events.push(event);
    throw new Error("observer unavailable");
  };
  const stages = () => events.filter(([, bytes]) => bytes === undefined).map(([stage]) => stage);
  const completed = () => events.filter(([, bytes, total]) => bytes === size && total === size).map(([stage]) => stage);

  const installed = await installer.install(source, { onProgress });
  await installer.activate("v1", { selfCheck: passingSelfCheck, onProgress });
  assert.equal((await installer.current())?.runtimeVersion, "v1");
  assert.deepEqual(stages(), ["source", "copy", "staged", "activationCheck", "selfCheck", "activate"]);
  assert.deepEqual(completed(), ["source", "staged", "activationCheck"]);
  for (const stage of completed()) {
    const readings = events.filter(([name]) => name === stage);
    assert.deepEqual(readings[0], [stage]);
    assert.deepEqual(readings[1], [stage, 1024 * 1024, size]);
    assert.deepEqual(readings.at(-1), [stage, size, size]);
  }

  events.length = 0;
  assert.deepEqual(await installer.install(source, { onProgress }), installed);
  assert.deepEqual(stages(), ["source", "existing"]);
  assert.deepEqual(completed(), ["source", "existing"]);

  events.length = 0;
  await writeFile(join(root, "versions", "v1", "omp.exe"), "x".repeat(size - 1) + "!");
  await installer.install(source, { onProgress });
  assert.deepEqual(stages(), ["source", "existing", "copy", "staged"]);
  assert.deepEqual(completed(), ["source", "staged"]);
  assert.ok(events.some(([stage, bytes]) => stage === "existing" && bytes !== undefined));

  events.length = 0;
  await writeFile(join(source, "omp.exe"), "y".repeat(size));
  await assert.rejects(installer.install(source, { onProgress }), /Checksum mismatch for omp\.exe/u);
  assert.deepEqual(stages(), ["source"]);
  assert.deepEqual(completed(), []);
  assert.deepEqual(events[1], ["source", 1024 * 1024, size]);
});

test("an entrypoint truncated during verification loses its stale byte meter", async context => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-runtime-truncated-"));
  context.after(() => rm(temporary, { recursive: true, force: true }));
  const installer = runtimeInstaller(join(temporary, "installed"));
  const size = 32 * 1024 * 1024;
  const source = await artifact(temporary, "v1", "x".repeat(size));
  const events: Parameters<InstallProgress>[] = [];
  await assert.rejects(installer.install(source, {
    onProgress: (...event) => {
      events.push(event);
      if (events.length === 2) truncateSync(join(source, "omp.exe"), 1024 * 1024);
    },
  }), /Checksum mismatch for omp\.exe/u);
  assert.deepEqual(events[1], ["source", 1024 * 1024, size]);
  assert.deepEqual(events.at(-1), ["source"]);
  assert.ok(events.every(([, bytes]) => bytes === undefined || bytes < size));
});

test("POSIX install restores execute bits before activation and on same-version reinstall", { skip: process.platform === "win32" }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-runtime-mode-"));
  try {
    const root = join(temporary, "installed"), installer = runtimeInstaller(root);
    const source = await artifact(temporary, "v1", "signed executable", "stable", "darwin-arm64");
    await chmod(join(source, "omp"), 0o644);
    await installer.install(source);
    const installed = join(root, "versions", "v1", "omp");
    const checkMode = { run: async () => { assert.equal((await stat(installed)).mode & 0o777, 0o755); } };
    await installer.activate("v1", { selfCheck: checkMode });
    await chmod(installed, 0o644);
    await installer.install(source);
    await installer.activate("v1", { selfCheck: checkMode });
    assert.equal((await stat(join(source, "omp"))).mode & 0o777, 0o644);
    assert.equal(await readFile(installed, "utf8"), "signed executable");
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test("WP-003 installs two versions, activates, and rolls back atomically", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  await installer.install(await artifact(temporary, "v2"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  await installer.activate("v2", { selfCheck: passingSelfCheck });
  assert.equal((await installer.rollback()).runtimeVersion, "v1");
  assert.equal(JSON.parse(await readFile(join(temporary, "installed", "current.json"), "utf8")).runtimeVersion, "v1");
});

test("activation verifies installed bytes before running any executable", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-activate-tampered-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root);
  await installer.install(await artifact(temporary, "v1"));
  await writeFile(join(root, "versions", "v1", "omp.exe"), "tampered-after-install");
  let executed = false;
  await assert.rejects(() => installer.activate("v1", { selfCheck: { run: async () => { executed = true; } } }), /Checksum mismatch/u);
  assert.equal(executed, false);
  assert.equal(await installer.current(), undefined);
});

test("managed launch lookup rejects an executable changed after activation", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-launch-integrity-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root);
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  await writeFile(join(root, "versions", "v1", "omp.exe"), "replaced executable");
  await assert.rejects(() => installer.currentManifest(), /Checksum mismatch for omp\.exe/u);
});

test("same-version reinstall repairs corrupt bytes without losing the rollback pointer", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-repair-runtime-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root);
  await installer.install(await artifact(temporary, "v1"));
  const source = await artifact(temporary, "v2");
  await installer.install(source);
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  await installer.activate("v2", { selfCheck: passingSelfCheck });
  const pointer = await readFile(join(root, "current.json"), "utf8");
  await installer.install(source); // A healthy duplicate is idempotent.
  assert.equal(await readFile(join(root, "current.json"), "utf8"), pointer);
  await writeFile(join(root, "versions", "v2", "omp.exe"), "broken");
  await installer.install(source);
  assert.equal(await readFile(join(root, "versions", "v2", "omp.exe"), "utf8"), "omp-v2");
  assert.equal(await readFile(join(root, "current.json"), "utf8"), pointer);
  await installer.activate("v2", { selfCheck: passingSelfCheck });
  assert.equal((await installer.current())?.previousRuntimeVersion, "v1");
  assert.equal((await installer.rollback()).runtimeVersion, "v1");
  assert.deepEqual((await readdir(join(root, "versions"))).sort(), ["v1", "v2"]);
});

test("repair preserves referenced installations unless maintenance has stopped their processes", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-repair-referenced-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root, { isRuntimeReferenced: () => true });
  const source = await artifact(temporary, "v1");
  await installer.install(source);
  await installer.install(source); // Healthy referenced copies need no replacement.
  const entrypoint = join(root, "versions", "v1", "omp.exe");
  await writeFile(entrypoint, "broken");
  await assert.rejects(() => installer.install(source), RuntimeInstallationReferencedError);
  assert.equal(await readFile(entrypoint, "utf8"), "broken");
  assert.deepEqual(await readdir(join(root, "versions")), ["v1"]);
  await installer.install(source, { allowReferencedRepair: true });
  assert.equal(await readFile(entrypoint, "utf8"), "omp-v1");
});

test("a corrupt repair source never changes the installed bytes or active pointer", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-repair-source-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root);
  const source = await artifact(temporary, "v1");
  await installer.install(source);
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  const pointer = await readFile(join(root, "current.json"), "utf8");
  await writeFile(join(root, "versions", "v1", "omp.exe"), "installed-broken");
  await writeFile(join(source, "omp.exe"), "source-broken");
  await assert.rejects(() => installer.install(source), /Checksum mismatch/u);
  assert.equal(await readFile(join(root, "versions", "v1", "omp.exe"), "utf8"), "installed-broken");
  assert.equal(await readFile(join(root, "current.json"), "utf8"), pointer);
});

test("prune preserves broken current, previous and externally referenced versions", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-prune-broken-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root, { isRuntimeReferenced: (version) => version === "bound" });
  assert.deepEqual(await installer.prune(), []);
  for (const version of ["current", "previous", "bound", "orphan"]) {
    await mkdir(join(root, "versions", version), { recursive: true });
    await writeFile(join(root, "versions", version, "runtime-manifest.json"), "corrupt");
  }
  await writeFile(join(root, "current.json"), JSON.stringify({ runtimeVersion: "current", previousRuntimeVersion: "previous", activatedAt: "now" }));
  assert.deepEqual(await installer.prune(), ["orphan"]);
  assert.deepEqual((await readdir(join(root, "versions"))).sort(), ["bound", "current", "previous"]);
});

test("WP-003 rejects a checksum mismatch", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-bad-"));
  const source = await artifact(temporary, "bad");
  await writeFile(join(source, "omp.exe"), "tampered");
  await assert.rejects(() => runtimeInstaller(join(temporary, "installed")).install(source), /Checksum mismatch/u);
});

test("SEC-006 rejects unsigned, metadata-tampered, and untrusted Runtime artifacts", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-signature-"));
  const unsigned = await artifact(temporary, "unsigned");
  await writeFile(join(unsigned, "runtime-signature.json"), "{}\n");
  await assert.rejects(() => runtimeInstaller(join(temporary, "installed-a")).install(unsigned), /signature/u);

  const tampered = await artifact(temporary, "tampered-metadata");
  const manifest = JSON.parse(await readFile(join(tampered, "runtime-manifest.json"), "utf8")) as Record<string, unknown>;
  manifest.channel = "canary";
  await writeFile(join(tampered, "runtime-manifest.json"), `${JSON.stringify(manifest)}\n`);
  await assert.rejects(
    () => runtimeInstaller(join(temporary, "installed-b")).install(tampered),
    /signature does not match/u,
  );

  const untrusted = await artifact(temporary, "untrusted");
  await assert.rejects(
    () => new RuntimeInstaller(join(temporary, "installed-c"), { trustedKeys: {} }).install(untrusted),
    /signature verification failed/u,
  );
});

test("RT-007 failed activation preserves the current Runtime", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-activate-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  await assert.rejects(() => installer.activate("missing"));
  assert.equal((await installer.current())?.runtimeVersion, "v1");
});

test("WP-062 currentManifest reports the active installation read-only", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-currentmanifest-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  assert.equal(await installer.currentManifest(), undefined);
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  const installed = await installer.currentManifest();
  assert.ok(installed);
  assert.equal(installed.record.runtimeVersion, "v1");
  assert.equal(installed.manifest.runtimeVersion, "v1");
  assert.equal(installed.manifest.profile, "full-parity-v1");
  assert.equal(installed.entrypointPath, join(temporary, "installed", "versions", "v1", "omp.exe"));
  assert.equal((await installer.current())?.runtimeVersion, "v1");
});

// The installed tree is an ordinary directory, so verifying once at install
// time proves nothing about what a later launch reads. Without this the only
// symptom of an edited manifest is the Runtime Resolver reporting an opaque
// "managed runtime command manifest hash drift".
test("SEC-006 currentManifest rejects an installed manifest edited after install", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-posttamper-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  const manifestPath = join(temporary, "installed", "versions", "v1", "runtime-manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as { commandManifestHash: string };
  manifest.commandManifestHash = "sha256:planted-by-a-standard-user";
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  await assert.rejects(() => installer.currentManifest(), /signature does not match/u);
});

test("WP-003 activation self-check runs on the installed entrypoint before current.json is switched", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-selfcheck-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  const checked: string[] = [];
  await installer.activate("v1", {
    selfCheck: { run: async (entrypointPath) => { checked.push(entrypointPath); } },
  });
  assert.equal(checked.length, 1);
  assert.equal(checked[0], join(temporary, "installed", "versions", "v1", "omp.exe"));
  assert.equal((await installer.current())?.runtimeVersion, "v1");
});

test("WP-003 failed activation self-check preserves current and quarantines the candidate", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-quarantine-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });
  await installer.install(await artifact(temporary, "v2"));

  const events: Parameters<InstallProgress>[] = [];
  await assert.rejects(
    () =>
      installer.activate("v2", {
        onProgress: async (...event) => {
          events.push(event);
          throw new Error("observer unavailable");
        },
        selfCheck: { run: async () => { throw new Error("smoke failed"); } },
      }),
    /failed its activation self-check.*quarantine/u,
  );
  assert.deepEqual(events, [["activationCheck"], ["selfCheck"]]);

  assert.equal((await installer.current())?.runtimeVersion, "v1");
  const versionDirectories = await readdir(join(temporary, "installed", "versions"));
  assert.ok(!versionDirectories.includes("v2"), "failed candidate must leave the installable set");
  const quarantined = versionDirectories.filter((name) => name.startsWith(".quarantine-v2-"));
  assert.equal(quarantined.length, 1);
  const quarantineName = quarantined[0];
  assert.ok(quarantineName);
  await readFile(join(temporary, "installed", "versions", quarantineName, "runtime-manifest.json"));
  await readFile(join(temporary, "installed", "versions", quarantineName, "omp.exe"));
});

test("repeated rejected candidates retain one quarantine and explicit activation can recover", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-runtime-rejection-"));
  try {
    const root = join(temporary, "installed");
    const source = await artifact(temporary, "v1");
    const fail = { selfCheck: { run: async () => { throw new Error("worker probe failed"); } } };
    for (let attempt = 0; attempt < 3; attempt++) {
      // Each instance represents a new desktop launch. Explicit installs still
      // verify and execute the candidate instead of treating rejection as trust.
      const installer = runtimeInstaller(root);
      await installer.install(source);
      await assert.rejects(() => installer.activate("v1", fail), /worker probe failed/u);
      assert.equal(await installer.current(), undefined);
      assert.equal(await installer.isArtifactRejected(source), true);
      assert.equal((await readdir(join(root, "versions"))).length, 1);
    }
    const installer = runtimeInstaller(root);
    await mkdir(join(temporary, "changed"));
    const changed = await artifact(join(temporary, "changed"), "v1", "different signed bytes");
    assert.equal(await installer.isArtifactRejected(changed), false);
    await installer.install(source);
    await installer.activate("v1", { selfCheck: passingSelfCheck });
    assert.equal((await installer.current())?.runtimeVersion, "v1");
    assert.equal(await installer.isArtifactRejected(source), false);
    await assert.rejects(() => readFile(join(root, "rejected.json")), { code: "ENOENT" });
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test("quarantine pruning reclaims historical failures without deleting installable versions", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-runtime-old-quarantine-"));
  try {
    const root = join(temporary, "installed"), installer = runtimeInstaller(root);
    await installer.install(await artifact(temporary, "v1"));
    await installer.activate("v1", { selfCheck: passingSelfCheck });
    for (const name of [".quarantine-v1-old", ".quarantine-v2-old", ".quarantine-v2-new", ".staging-in-progress"]) {
      await mkdir(join(root, "versions", name));
      await writeFile(join(root, "versions", name, "omp.exe"), "failed candidate");
    }
    assert.equal((await installer.pruneQuarantined()).length, 2);
    assert.equal((await readdir(join(root, "versions"))).filter(name => name.startsWith(".quarantine-")).length, 1);
    assert.equal((await installer.current())?.runtimeVersion, "v1");
    assert.equal(await readFile(join(root, "versions", "v1", "omp.exe"), "utf8"), "omp-v1");
    assert.equal(await readFile(join(root, "versions", ".staging-in-progress", "omp.exe"), "utf8"), "failed candidate");
  } finally { await rm(temporary, { recursive: true, force: true }); }
});

test("a Windows-locked old quarantine cannot replace the probe error or change the active Runtime", { skip: process.platform !== "win32" }, async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-quarantine-locked-"));
  const root = join(temporary, "installed"), installer = runtimeInstaller(root);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    await installer.install(await artifact(temporary, "v1"));
    await installer.activate("v1", { selfCheck: passingSelfCheck });
    const before = await installer.current();
    const locked = join(root, "versions", ".quarantine-locked");
    await mkdir(locked);
    // Windows will not remove a process's cwd, even when the directory is empty.
    child = spawn(process.execPath, ["-e", 'process.stdout.write("ready"); setInterval(() => {}, 1000);'], {
      cwd: locked, stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
    });
    await once(child, "spawn");
    await once(child.stdout!, "data");
    await installer.install(await artifact(temporary, "v2"));
    const probeError = new Error("actual daemon probe failure");
    await assert.rejects(() => installer.activate("v2", {
      selfCheck: { run: async () => { throw probeError; } },
    }), (error: Error) => error.cause === probeError);
    assert.deepEqual(await installer.current(), before);
    assert.ok((await readdir(join(root, "versions"))).includes(".quarantine-locked"));
    const exited = once(child, "close");
    child.kill();
    await exited;
    child = undefined;
    assert.deepEqual(await installer.pruneQuarantined(), [".quarantine-locked"]);
  } finally {
    if (child) {
      const exited = once(child, "close");
      child.kill();
      await exited;
    }
    await rm(temporary, { recursive: true, force: true });
  }
});

test("WP-003 self-check failure never quarantines a Runtime referenced by current.json", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-active-selfcheck-"));
  const installer = runtimeInstaller(join(temporary, "installed"));
  await installer.install(await artifact(temporary, "v1"));
  await installer.activate("v1", { selfCheck: passingSelfCheck });

  await assert.rejects(
    () =>
      installer.activate("v1", {
        selfCheck: { run: async () => { throw new Error("transient failure"); } },
      }),
    /referenced installation and current\.json were preserved/u,
  );

  assert.equal((await installer.current())?.runtimeVersion, "v1");
  await readFile(join(temporary, "installed", "versions", "v1", "omp.exe"));
  assert.deepEqual(
    (await readdir(join(temporary, "installed", "versions"))).filter((name) => name.startsWith(".quarantine-")),
    [],
  );
});

test("WP-003 requires checksums for the manifest and entrypoint", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-coverage-"));
  const source = await artifact(temporary, "missing-manifest-checksum");
  const digest = createHash("sha256").update("omp-missing-manifest-checksum").digest("hex");
  const manifest = await readFile(join(source, "runtime-manifest.json"), "utf8");
  const checksums = `${JSON.stringify({ algorithm: "sha256", files: { "omp.exe": digest } })}\n`;
  await writeFile(join(source, "checksums.json"), checksums);
  await writeSignature(source, manifest, checksums);
  await assert.rejects(
    () => runtimeInstaller(join(temporary, "installed")).install(source),
    /must cover runtime-manifest.json/u,
  );
});

test("SEC-005 rejects a symlinked Runtime entrypoint", async (context) => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-symlink-"));
  const outside = join(temporary, "outside.exe");
  const source = join(temporary, "artifact-symlink");
  await mkdir(source);
  await writeFile(outside, "external-binary");
  try {
    await symlink(outside, join(source, "omp.exe"), "file");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      context.skip("Windows developer mode is required to create a file symlink");
      return;
    }
    throw error;
  }
  const manifest = `${JSON.stringify({
    runtimeVersion: "symlink",
    upstreamVersion: "0.0.0",
    upstreamCommit: "45e12e5bb758198a920c6070e7e64cb33b21beac",
    patchsetVersion: "0.1.0",
    studioProtocol: { min: 1, max: 1 },
    profile: "full-parity-v1",
    capabilityHash: "capability-fixture",
    commandManifestHash: "command-fixture",
    platform: "win32-x64",
    entrypoint: "omp.exe",
    channel: "stable",
  })}\n`;
  await writeFile(join(source, "runtime-manifest.json"), manifest);
  const checksums = `${JSON.stringify({
      algorithm: "sha256",
      files: {
        "omp.exe": createHash("sha256").update("external-binary").digest("hex"),
        "runtime-manifest.json": createHash("sha256").update(manifest).digest("hex"),
      },
    })}\n`;
  await writeFile(join(source, "checksums.json"), checksums);
  await writeSignature(source, manifest, checksums);
  await assert.rejects(
    () => runtimeInstaller(join(temporary, "installed")).install(source),
    /cannot contain symbolic links/u,
  );
});

test("WP-064 uninstall protects active and externally referenced Runtime versions", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-uninstall-"));
  const referenced = new Set(["bound"]);
  const installer = runtimeInstaller(join(temporary, "installed"), {
    isRuntimeReferenced: (version) => referenced.has(version),
  });
  for (const version of ["active", "bound", "free"]) await installer.install(await artifact(temporary, version));
  await installer.activate("active", { selfCheck: passingSelfCheck });
  await assert.rejects(() => installer.uninstall("active"), /current\.json/u);
  await assert.rejects(() => installer.uninstall("bound"), /active Thread binding/u);
  await installer.uninstall("free");
  await assert.rejects(() => readFile(join(temporary, "installed", "versions", "free", "runtime-manifest.json")), {
    code: "ENOENT",
  });
});

test("WP-064 pruning keeps at least two stable versions and every referenced version", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-prune-"));
  const referenced = new Set(["canary-bound"]);
  const installer = runtimeInstaller(join(temporary, "installed"), {
    isRuntimeReferenced: (version) => referenced.has(version),
  });
  for (const version of ["stable-1", "stable-2", "stable-3"]) {
    await installer.install(await artifact(temporary, version, undefined, "stable"));
  }
  await installer.install(await artifact(temporary, "canary-old", undefined, "canary"));
  await installer.install(await artifact(temporary, "canary-bound", undefined, "canary"));

  const removed = await installer.prune();
  assert.ok(removed.includes("canary-old"));
  assert.ok(!removed.includes("canary-bound"));
  const remaining = (await readdir(join(temporary, "installed", "versions"))).filter(name => !name.startsWith("."));
  assert.equal(remaining.filter(name => name.startsWith("stable-")).length, 2);
  assert.ok(remaining.includes("canary-bound"));
});

test("prepareStaging runs on the private staged copy before it is verified and published", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-prepare-"));
  const root = join(temporary, "installed");
  const seen: { directory: string; published: boolean }[] = [];
  const installer = runtimeInstaller(root, {
    prepareStaging: async (directory) => {
      const published = await readdir(join(root, "versions")).then(names => names.includes("v1"));
      seen.push({ directory, published });
    },
  });
  await installer.install(await artifact(temporary, "v1"));
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.published, false);
  assert.equal(dirname(seen[0]!.directory), join(root, "versions"));
  assert.match(basename(seen[0]!.directory), /^\.staging-v1-[0-9a-f]+$/u);
  assert.equal(await readFile(join(root, "versions", "v1", "omp.exe"), "utf8"), "omp-v1");
});

test("a staging fix-up that changes bytes fails verification and publishes nothing", async () => {
  const temporary = await mkdtemp(join(tmpdir(), "omp-studio-installer-prepare-tamper-"));
  const root = join(temporary, "installed");
  const installer = runtimeInstaller(root, {
    prepareStaging: async (directory) => { await writeFile(join(directory, "omp.exe"), "changed"); },
  });
  const source = await artifact(temporary, "v1");
  await assert.rejects(() => installer.install(source));
  assert.deepEqual(await readdir(join(root, "versions")), []);
});
