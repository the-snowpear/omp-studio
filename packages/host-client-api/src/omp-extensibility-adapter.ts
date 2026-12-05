/**
 * File-backed configured skills / plugins inventory.
 *
 * OMP-compatible configured scan: native, omp-plugins, claude,
 * agent-plugins, claude-plugins, agents, codex, opencode, github,
 * omp-managed. Not Runtime loadSkills() — the read model never claims the
 * Runtime effective/loaded set. This is a thin sanitizing adapter over the
 * omp-discovery layer (ancestor traversal, marketplace registry stack, …).
 *
 * `setEnabled` implements the whole-package plugin toggle (OMP-native
 * `omp plugin enable/disable <pkg>` semantics): it never uninstalls or
 * touches node_modules, only the config files the discovery layer reads, so
 * `skills.get` reflects the change immediately.
 */

import { randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";
import * as path from "node:path";

import type {
  ConfigWriteResult,
  ExtensibilityReadModel,
  PluginRecord,
  PluginSourceKind,
  SkillRecord,
} from "@omp-studio/client-contract";

import { hostText } from "./locale.js";
import { mapManagedSkillProvenance, readManagedSkillSources, type ManagedSkillSourceRegistry } from "./managed-skill-provenance.js";
import { redactText, sanitizeDisplayText } from "./read-models.js";
import type { HostExtensibilityService, HostManagedSkillSources } from "./services.js";
import { discoverAll, discoverSkills } from "./omp-discovery/index.js";
import type { DiscoveredSkill, DiscoveredPlugin } from "./omp-discovery/types.js";
import { collectDeclaredItems } from "./omp-discovery/plugin-manifest.js";
import { resolveActiveProjectRegistryPath } from "./omp-discovery/helpers.js";
import { getAgentDir, getPluginsDir, getProjectConfigDir } from "./omp-discovery/paths.js";

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DESC_MAX = 240;
const NAME_MAX = 80;

const WRITE_OK = (message: string): ConfigWriteResult => ({
  applied: true,
  runtimeEffect: "new-session",
  message,
});

export interface OmpExtensibilityAdapterOptions {
  readonly home?: string;
  readonly cwd?: string;
  readonly getCwd?: () => string | undefined;
  readonly now?: () => string;
  /** Only registered workspaces and authorized history entries; absence means no provenance links. */
  readonly getManagedSkillSources?: HostManagedSkillSources;
  /** Main-injected Explorer open; paths never leave this adapter. */
  readonly revealDirectory?: (absDir: string) => Promise<void>;
}

function emptyModel(now: string, reason?: string): ExtensibilityReadModel {
  return {
    skills: [],
    plugins: [],
    warnings: [],
    generatedAt: now,
    ...(reason === undefined ? {} : { unavailableReason: reason }),
  };
}

function safeName(value: string, fallback: string): string {
  const trimmed = value.trim();
  const candidate = SKILL_NAME.test(trimmed) ? trimmed : fallback;
  return sanitizeDisplayText(candidate, NAME_MAX) ?? fallback.slice(0, NAME_MAX);
}

function safeDesc(value: string | undefined): string {
  return sanitizeDisplayText(value, DESC_MAX) ?? "";
}

function sourceLabelOf(kind: PluginSourceKind): string {
  if (kind === "marketplace") return hostText("市场", "Marketplace");
  if (kind === "link") return hostText("链接", "Link");
  if (kind === "git") return "git";
  return "npm";
}

/**
 * Convert DiscoveredSkill to SkillRecord (display-layer contract).
 */
function toSkillRecord(skill: DiscoveredSkill, registry?: ManagedSkillSourceRegistry): SkillRecord {
  const desc = safeDesc(skill.description);
  const provenance = skill.providerId === "omp-managed" ? mapManagedSkillProvenance(skill.frontmatter, registry) : undefined;
  return {
    ...(provenance ? { provenance } : {}),
    name: safeName(skill.name, "skill"),
    desc,
    scope: skill.scope,
    sourceKind: skill.sourceKind,
    sourceLabel: skill.sourceLabel,
    enabled: skill.enabled,
    hide: skill.hide || skill.disableModelInvocation,
    ...(desc.length === 0 ? { error: hostText("SKILL.md 缺少 description", "SKILL.md is missing description") } : {}),
  };
}

/**
 * Convert DiscoveredPlugin to PluginRecord (display-layer contract).
 * Packages without an OMP/pi manifest are still listed, marked as error.
 */
function toPluginRecord(plugin: DiscoveredPlugin): PluginRecord {
  const displayName = sanitizeDisplayText(plugin.name, NAME_MAX) ?? "plugin";
  const version = sanitizeDisplayText(plugin.version, 32) ?? "0.0.0";
  const items = collectDeclaredItems(plugin.manifest);
  const err = plugin.hasOmpManifest ? undefined : sanitizeDisplayText(hostText("package.json 缺少 omp/pi", "package.json is missing omp/pi"), 80);

  return {
    name: displayName,
    version,
    sourceKind: plugin.sourceKind,
    srcLabel: sourceLabelOf(plugin.sourceKind),
    enabled: plugin.enabled,
    status: plugin.hasOmpManifest ? "configured" : "error",
    tools: items.toolItems.length,
    commands: items.commandItems.length,
    hooks: items.hookItems.length,
    ui: items.uiItems.length > 0,
    toolItems: items.toolItems,
    commandItems: items.commandItems,
    hookItems: items.hookItems,
    uiItems: items.uiItems,
    ...(err === undefined ? {} : { err }),
  };
}

// ---------------------------------------------------------------------------
// plugins.setEnabled — whole-package toggle over the OMP-native config files
// ---------------------------------------------------------------------------

type PluginScope = "user" | "project";

/** One inventory scope (user plugins dir or project plugins dir). */
interface PluginScopeState {
  readonly scope: PluginScope;
  readonly pluginsDir: string;
  /** installed_plugins.json path (marketplace registry of this scope). */
  readonly registryPath: string;
  /** omp-plugins.lock.json path (runtime config of this scope). */
  readonly lockPath: string;
  readonly registry: Record<string, unknown> | undefined;
  readonly lock: Record<string, unknown> | undefined;
  readonly pkg: Record<string, unknown> | undefined;
  /** Registry keys `name@marketplace` whose plugin name part matches. */
  readonly marketplaceKeys: string[];
  /** Present in the lock or in package.json#dependencies. */
  readonly npmPresent: boolean;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return undefined;
}

async function readJsonFile(filePath: string): Promise<Record<string, unknown> | undefined> {
  try {
    return asRecord(JSON.parse(await fs.readFile(filePath, "utf8")));
  } catch {
    return undefined;
  }
}

/** Atomic JSON write: tmp + rename, with the Windows EPERM fallback. */
async function writeJsonFile(filePath: string, value: unknown): Promise<void> {
  await atomicWriteText(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/** Atomic text write: tmp + rename, with the Windows EPERM fallback. */
async function atomicWriteText(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, { encoding: "utf8", flag: "wx" });
  try {
    await fs.rename(temporary, filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EPERM") {
      // Windows: rename over an existing file can fail; unlink then rename.
      await fs.rm(filePath, { force: true });
      await fs.rename(temporary, filePath);
    } else {
      await fs.rm(temporary, { force: true });
      throw error;
    }
  }
}

/**
 * Rewrite the frontmatter `enabled` key of a SKILL.md without touching any
 * other byte: an existing `enabled:` line gets its value replaced, a
 * missing key is appended before the closing `---`. Throws
 * INVALID_ARGUMENT when the content has no frontmatter block.
 */
function editFrontmatterEnabled(content: string, enabled: boolean): string {
  const match = /^---(\r?\n)([\s\S]*?)\r?\n---(\r?\n?)/.exec(content);
  if (match === null) {
    throw { code: "INVALID_ARGUMENT", message: hostText("SKILL.md 缺少 frontmatter，无法切换", "SKILL.md is missing frontmatter and cannot be toggled") };
  }
  const eol = match[1] as string;
  const block = match[2] as string;
  const value = enabled ? "true" : "false";
  const linePattern = /^(\s*enabled\s*:\s*)[^\r\n]*$/m;
  const nextBlock = linePattern.test(block)
    ? block.replace(linePattern, `$1${value}`)
    : `${block}${eol}enabled: ${value}`;
  const closing = match[3] ?? "";
  return `---${eol}${nextBlock}${eol}---${closing}${content.slice(match.index + match[0].length)}`;
}

/** Keys of `installed_plugins.json` whose plugin name part equals `name`. */
function marketplaceKeysOf(registry: Record<string, unknown> | undefined, name: string): string[] {
  const plugins = asRecord(registry?.plugins);
  if (plugins === undefined) return [];
  const keys: string[] = [];
  for (const key of Object.keys(plugins)) {
    const at = key.lastIndexOf("@");
    const pluginName = at > 0 ? key.slice(0, at) : key;
    if (pluginName === name) keys.push(key);
  }
  return keys;
}

function lockEntryOf(lock: Record<string, unknown> | undefined, name: string): Record<string, unknown> | undefined {
  const plugins = asRecord(lock?.plugins);
  return plugins === undefined ? undefined : asRecord(plugins[name]);
}

function depsContain(pkg: Record<string, unknown> | undefined, name: string): boolean {
  const deps = asRecord(pkg?.dependencies);
  return deps !== undefined && typeof deps[name] === "string";
}

async function readScopeState(pluginsDir: string, scope: PluginScope, name: string): Promise<PluginScopeState> {
  const registryPath = path.join(pluginsDir, "installed_plugins.json");
  const lockPath = path.join(pluginsDir, "omp-plugins.lock.json");
  const [registry, lock, pkg] = await Promise.all([
    readJsonFile(registryPath),
    readJsonFile(lockPath),
    readJsonFile(path.join(pluginsDir, "package.json")),
  ]);
  return {
    scope,
    pluginsDir,
    registryPath,
    lockPath,
    registry,
    lock,
    pkg,
    marketplaceKeys: marketplaceKeysOf(registry, name),
    npmPresent: lockEntryOf(lock, name) !== undefined || depsContain(pkg, name),
  };
}

/** Version of `<pluginsDir>/node_modules/<name>/package.json`, if readable. */
async function readVersionOf(pluginsDir: string, name: string): Promise<string | undefined> {
  const pkg = await readJsonFile(path.join(pluginsDir, "node_modules", ...name.split("/"), "package.json"));
  return typeof pkg?.version === "string" ? pkg.version : undefined;
}

/**
 * Project-level toggles are also recorded in `<cwd>/.omp/plugin-overrides.json`
 * `disabled` (the same file the discovery layer reads): disabling adds the
 * name, enabling removes it. Other keys are preserved.
 */
async function updateProjectOverrides(cwd: string, name: string, enabled: boolean): Promise<void> {
  const overridesPath = path.join(cwd, ".omp", "plugin-overrides.json");
  const current = (await readJsonFile(overridesPath)) ?? {};
  const disabled = Array.isArray(current.disabled)
    ? current.disabled.filter((entry): entry is string => typeof entry === "string")
    : [];
  const nextDisabled = enabled
    ? disabled.filter((entry) => entry !== name)
    : disabled.includes(name)
      ? disabled
      : [...disabled, name];
  await writeJsonFile(overridesPath, { ...current, disabled: nextDisabled });
}

async function applyMarketplaceToggle(state: PluginScopeState, name: string, enabled: boolean): Promise<void> {
  const registry = state.registry ?? { version: 2, plugins: {} };
  const plugins = asRecord(registry.plugins) ?? {};
  const nextPlugins: Record<string, unknown> = { ...plugins };
  for (const key of state.marketplaceKeys) {
    const entries = Array.isArray(nextPlugins[key]) ? (nextPlugins[key] as unknown[]) : [];
    nextPlugins[key] = entries.map((entry) => ({
      ...(asRecord(entry) ?? {}),
      enabled,
    }));
  }
  await writeJsonFile(state.registryPath, { ...registry, plugins: nextPlugins });
}

async function applyNpmToggle(state: PluginScopeState, name: string, enabled: boolean): Promise<void> {
  const lock = state.lock ?? { plugins: {}, settings: {} };
  const plugins = asRecord(lock.plugins) ?? {};
  const previous = asRecord(plugins[name]);
  const version = previous?.version ?? (await readVersionOf(state.pluginsDir, name));
  const nextPlugins = {
    ...plugins,
    [name]: {
      ...(previous ?? {}),
      ...(version === undefined ? {} : { version }),
      enabled,
    },
  };
  await writeJsonFile(state.lockPath, { ...lock, plugins: nextPlugins });
}

// ---------------------------------------------------------------------------
// Service factory
// ---------------------------------------------------------------------------

export function createOmpExtensibilityService(
  options: OmpExtensibilityAdapterOptions = {}
): HostExtensibilityService {
  const now = options.now ?? (() => new Date().toISOString());
  const resolveCwd = (): string => options.getCwd?.() ?? options.cwd ?? process.cwd();

  const findSkill = async (input: {
    readonly name: string;
    readonly scope?: "user" | "project";
  }): Promise<DiscoveredSkill> => {
    const { name } = input;
    if (typeof name !== "string" || name.trim().length === 0) {
      throw { code: "INVALID_ARGUMENT", message: "skills name must not be empty" };
    }
    if (input.scope !== undefined && input.scope !== "user" && input.scope !== "project") {
      throw { code: "INVALID_ARGUMENT", message: "skills scope must be 'user' or 'project'" };
    }
    const home = options.home ?? homedir();
    const cwd = resolveCwd();
    const { skills } = await discoverSkills({ home, cwd });
    let target: DiscoveredSkill | undefined;
    if (input.scope === undefined) {
      target = skills.find((skill) => skill.name === name && skill.scope !== "builtin") ?? skills.find((skill) => skill.name === name);
    } else {
      const want = input.scope === "user" ? "global" : "workspace";
      target = skills.find((skill) => skill.name === name && skill.scope === want)
        ?? (want === "global" ? skills.find((skill) => skill.name === name && skill.scope === "builtin") : undefined);
    }
    if (target === undefined) {
      const detail = input.scope === undefined ? "" : ` in ${input.scope} scope`;
      throw { code: "INVALID_ARGUMENT", message: `Skill "${name}" is not installed${detail}` };
    }
    return target;
  };

  return {
    async get(): Promise<ExtensibilityReadModel> {
      const generatedAt = now();
      try {
        const home = options.home ?? homedir();
        const cwd = resolveCwd();

        // Call the new discovery layer
        const { skills, managedSkills, plugins, warnings } = await discoverAll({ home, cwd });

        const sessionIds = new Set(managedSkills.flatMap(skill => [
          ...(readManagedSkillSources(skill.frontmatter)?.sessionIds ?? []),
        ]));
        let registry: ManagedSkillSourceRegistry | undefined;
        if (sessionIds.size > 0 && options.getManagedSkillSources) {
          registry = await Promise.resolve().then(() => options.getManagedSkillSources!([...sessionIds])).catch(() => undefined);
        }
        return {
          skills: skills.map(skill => toSkillRecord(skill, registry)),
          ...(managedSkills.length ? { managedSkills: managedSkills.map(skill => toSkillRecord(skill, registry)) } : {}),
          plugins: plugins.map(toPluginRecord),
          warnings: warnings.map((w) => redactText(w.message)).slice(0, 32),
          generatedAt,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : "skills.get failed";
        return emptyModel(generatedAt, redactText(message));
      }
    },

    async setEnabled(input: {
      readonly name: string;
      readonly enabled: boolean;
      readonly scope?: "user" | "project";
    }): Promise<ConfigWriteResult> {
      const { name, enabled } = input;
      if (typeof name !== "string" || name.trim().length === 0) {
        throw { code: "INVALID_ARGUMENT", message: "plugins.setEnabled name must not be empty" };
      }
      if (typeof enabled !== "boolean") {
        throw { code: "INVALID_ARGUMENT", message: "plugins.setEnabled enabled must be a boolean" };
      }
      if (input.scope !== undefined && input.scope !== "user" && input.scope !== "project") {
        throw { code: "INVALID_ARGUMENT", message: "plugins.setEnabled scope must be 'user' or 'project'" };
      }

      const home = options.home ?? homedir();
      const cwd = resolveCwd();
      const userDir = getPluginsDir(home);
      const projectRegistryPath = await resolveActiveProjectRegistryPath(cwd);
      const projectDir =
        projectRegistryPath === undefined ? undefined : path.dirname(projectRegistryPath);

      const userState = await readScopeState(userDir, "user", name);
      const projectState =
        projectDir !== undefined && projectDir !== userDir
          ? await readScopeState(projectDir, "project", name)
          : undefined;

      const inUser = userState.marketplaceKeys.length > 0 || userState.npmPresent;
      const inProject =
        projectState !== undefined &&
        (projectState.marketplaceKeys.length > 0 || projectState.npmPresent);

      if (!inUser && !inProject) {
        throw { code: "INVALID_ARGUMENT", message: `Plugin "${name}" is not installed` };
      }

      // Scope disambiguation (mirrors OMP's marketplace setPluginEnabled):
      // an explicit scope edits exactly that inventory; without one, the
      // winning (project-shadowing-user) record is the target.
      let target: PluginScopeState;
      if (inUser && inProject) {
        if (input.scope === undefined) target = projectState!;
        else target = input.scope === "user" ? userState : projectState!;
      } else if (inProject) {
        if (input.scope === "user") {
          throw { code: "INVALID_ARGUMENT", message: `Plugin "${name}" is not installed in user scope` };
        }
        target = projectState!;
      } else {
        if (input.scope === "project") {
          throw { code: "INVALID_ARGUMENT", message: `Plugin "${name}" is not installed in project scope` };
        }
        target = userState;
      }

      if (target.marketplaceKeys.length > 0) {
        // Marketplace installs: installed_plugins.json entries carry enabled.
        await applyMarketplaceToggle(target, name, enabled);
      } else {
        // npm/link/git packages: the scope lock file is the runtime config.
        await applyNpmToggle(target, name, enabled);
      }
      // Project-level toggles are also recorded in plugin-overrides.json so
      // the disable survives lock regeneration and applies project-wide.
      if (target.scope === "project") {
        await updateProjectOverrides(cwd, name, enabled);
      }

      const where = target.scope === "project" ? hostText("（项目级）", " (project)") : hostText("（用户级）", " (user)");
      return WRITE_OK(
        enabled
          ? hostText(`已启用插件 ${name}${where}，新会话生效。`, `Enabled plugin ${name}${where}; takes effect in a new session.`)
          : hostText(`已禁用插件 ${name}${where}，新会话生效。`, `Disabled plugin ${name}${where}; takes effect in a new session.`),
      );
    },

    async setSkillEnabled(input: {
      readonly name: string;
      readonly enabled: boolean;
      readonly scope?: "user" | "project";
    }): Promise<ConfigWriteResult> {
      const { name, enabled } = input;
      if (typeof name !== "string" || name.trim().length === 0) {
        throw { code: "INVALID_ARGUMENT", message: "skills.setEnabled name must not be empty" };
      }
      if (typeof enabled !== "boolean") {
        throw { code: "INVALID_ARGUMENT", message: "skills.setEnabled enabled must be a boolean" };
      }
      if (input.scope !== undefined && input.scope !== "user" && input.scope !== "project") {
        throw { code: "INVALID_ARGUMENT", message: "skills.setEnabled scope must be 'user' or 'project'" };
      }

      const home = options.home ?? homedir();
      const cwd = resolveCwd();
      const { skills } = await discoverSkills({ home, cwd });

      // The winning (deduplicated) record is the one the UI lists. An
      // explicit scope maps user → global, project → workspace and only
      // considers that scope's visible record.
      let target: DiscoveredSkill | undefined;
      if (input.scope === undefined) {
        target = skills.find((skill) => skill.name === name && skill.scope !== "builtin") ?? skills.find((skill) => skill.name === name);
      } else {
        const want = input.scope === "user" ? "global" : "workspace";
        target = skills.find((skill) => skill.name === name && skill.scope === want);
      }
      if (target === undefined) {
        const detail = input.scope === undefined ? "" : ` in ${input.scope} scope`;
        throw { code: "INVALID_ARGUMENT", message: `Skill "${name}" is not installed${detail}` };
      }
      if (target.scope === "builtin") {
        throw { code: "INVALID_ARGUMENT", message: hostText(`Skill "${name}" 是内置技能，不可切换`, `Skill "${name}" is built in and cannot be toggled`) };
      }

      let content: string;
      try {
        content = await fs.readFile(target.path, "utf8");
      } catch {
        throw { code: "UNAVAILABLE", message: hostText(`Skill "${name}" 的 SKILL.md 不可读`, `Cannot read SKILL.md for skill "${name}"`) };
      }
      await atomicWriteText(target.path, editFrontmatterEnabled(content, enabled));

      const where = target.scope === "workspace" ? hostText("（项目级）", " (project)") : hostText("（用户级）", " (user)");
      return WRITE_OK(
        enabled
          ? hostText(`已启用技能 ${name}${where}。`, `Enabled skill ${name}${where}.`)
          : hostText(`已禁用技能 ${name}${where}。`, `Disabled skill ${name}${where}.`),
      );
    },

    async revealSkill(input: {
      readonly name: string;
      readonly scope?: "user" | "project";
    }): Promise<ConfigWriteResult> {
      const reveal = options.revealDirectory;
      if (reveal === undefined) {
        throw { code: "UNAVAILABLE", message: hostText("无法打开系统文件资源管理器。", "Unable to open the system file manager.") };
      }
      const target = await findSkill(input);
      const directory = path.dirname(target.path);
      try {
        await fs.access(directory);
      } catch {
        throw { code: "UNAVAILABLE", message: hostText(`Skill "${target.name}" 没有本地目录`, `Skill "${target.name}" has no local directory`) };
      }
      await reveal(directory);
      return WRITE_OK(hostText(`已打开 ${target.name} 所在目录`, `Opened folder for ${target.name}`));
    },

    async revealSkillRoot(input?: {
      readonly scope?: "user" | "project";
    }): Promise<ConfigWriteResult> {
      const reveal = options.revealDirectory;
      if (reveal === undefined) {
        throw { code: "UNAVAILABLE", message: hostText("无法打开系统文件资源管理器。", "Unable to open the system file manager.") };
      }
      if (input?.scope !== undefined && input.scope !== "user" && input.scope !== "project") {
        throw { code: "INVALID_ARGUMENT", message: "skills.revealRoot scope must be 'user' or 'project'" };
      }
      const home = options.home ?? homedir();
      const cwd = resolveCwd();
      const scope = input?.scope ?? "user";
      const directory =
        scope === "project"
          ? path.join(getProjectConfigDir(cwd), "skills")
          : path.join(getAgentDir(home), "skills");
      await fs.mkdir(directory, { recursive: true });
      await reveal(directory);
      return WRITE_OK(scope === "project" ? hostText("已打开项目技能目录", "Opened project skills folder") : hostText("已打开用户技能目录", "Opened user skills folder"));
    },
  };
}
