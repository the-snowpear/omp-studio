/**
 * Skill discovery providers — native, omp-plugins, claude, agent-plugins,
 * claude-plugins, agents, codex, opencode, github, omp-managed.
 * Each provider scans specific directories with its own priority.
 */

import * as path from "node:path";
import {
  scanSkillsFromDir,
  getAncestorDirs,
  findRepoRoot,
  listClaudePluginRoots,
} from "./helpers.js";
import { getAgentDir } from "./paths.js";
import { listOmpPluginRoots, listSettingsExtensionRoots, readJson, resolvePluginSkillDirs } from "./plugin-roots.js";
import { classifyAgentPluginRoot, legacyProviderAllowed } from "./agent-plugin.js";
import { hostText } from "../locale.js";
import type { LoadContext, DiscoveredSkill, DiscoveryWarning } from "./types.js";

function once<T>(run: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  return () => pending ??= run();
}

/** One invocation owns the filesystem promises. A later refresh always rescans. */
export function discoveryScan({ home, cwd }: LoadContext) {
  const files = new Map<string, Promise<unknown>>();
  return {
    home, cwd,
    repo: once(() => findRepoRoot(cwd, home)),
    omp: once(() => listOmpPluginRoots(home, cwd)),
    claude: once(() => listClaudePluginRoots(home, cwd)),
    extensions: once(() => listSettingsExtensionRoots(home, cwd)),
    json(file: string) {
      if (!files.has(file)) files.set(file, readJson(file));
      return files.get(file)!;
    },
  };
}
type DiscoveryScanContext = ReturnType<typeof discoveryScan>;

export interface ProviderResult {
  readonly skills: DiscoveredSkill[];
  readonly warnings: DiscoveryWarning[];
}

/** Provider chip text on the Skills inventory (same role as MCP `sourceLabel`). */
function providerLabel(providerId: string): string {
  if (providerId === "native") return "OMP";
  if (providerId === "omp-plugins") return hostText("插件", "Plugin");
  if (providerId === "claude") return "Claude";
  if (providerId === "agent-plugins") return "Agent Plugin";
  if (providerId === "claude-plugins") return hostText("Claude 插件", "Claude Plugin");
  if (providerId === "codex") return "Codex";
  if (providerId === "opencode") return "OpenCode";
  if (providerId === "github") return "GitHub";
  if (providerId === "agents") return "Agents";
  if (providerId === "omp-managed") return hostText("托管", "Managed");
  return "OMP";
}

/**
 * Native provider (priority 100):
 * - Project: walk up from cwd to repoRoot, scan <dir>/.omp/skills at each ancestor
 * - User: ~/.omp/agent/skills (profile-scoped)
 */
export async function loadNativeSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  // Find repo root (for ancestor traversal)
  const repoRoot = await ctx.repo();

  // Project-level: walk up from cwd to repoRoot
  const ancestors = getAncestorDirs(ctx.cwd, repoRoot, ctx.home);
  for (const ancestor of ancestors) {
    const dir = path.join(ancestor, ".omp", "skills");
    const { skills, warnings } = await scanSkillsFromDir({
      dir,
      providerId: "native",
      priority: 100,
      scope: "workspace",
      sourceKind: "native",
      sourceLabel: providerLabel("native"),
      requireDescription: true,
    });
    allSkills.push(...skills);
    allWarnings.push(...warnings);
  }

  // User-level: ~/.omp/agent/skills (profile-scoped)
  const userDir = path.join(getAgentDir(ctx.home), "skills");
  const { skills: userSkills, warnings: userWarnings } = await scanSkillsFromDir({
    dir: userDir,
    providerId: "native",
    priority: 100,
    scope: "global",
    sourceKind: "native",
    sourceLabel: providerLabel("native"),
    requireDescription: true,
  });
  allSkills.push(...userSkills);
  allWarnings.push(...userWarnings);

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * Managed skills provider (priority 5):
 * - User: ~/.omp/agent/managed-skills
 */
export async function loadManagedSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const dir = path.join(getAgentDir(ctx.home), "managed-skills");
  const { skills, warnings } = await scanSkillsFromDir({
    dir,
    providerId: "omp-managed",
    priority: 5,
    scope: "builtin",
    sourceKind: "managed",
    sourceLabel: providerLabel("omp-managed"),
    requireDescription: true,
  });
  return { skills, warnings };
}

/**
 * OMP plugins provider (priority 90):
 * - Enabled plugin roots (user + project, npm ∪ lock union) and settings
 *   extension directories: scan <root>/skills. Agent Plugins roots are
 *   exclusive to the agent-plugins provider.
 */
export async function loadOmpPluginsSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  const { roots, warnings } = await ctx.omp();
  allWarnings.push(...warnings);

  const scanRoots: Array<{ dir: string; scope: "workspace" | "global" | "builtin" }> = [];
  for (const root of roots) {
    if (!root.enabled) continue;
    if (!(await legacyProviderAllowed(root.root, "skills"))) continue;
    scanRoots.push({ dir: path.join(root.root, "skills"), scope: "builtin" });
  }
  for (const ext of await ctx.extensions()) {
    if (!(await legacyProviderAllowed(ext.path, "skills"))) continue;
    scanRoots.push({ dir: path.join(ext.path, "skills"), scope: ext.level === "project" ? "workspace" : "builtin" });
  }

  for (const scan of scanRoots) {
    const { skills, warnings: scanWarnings } = await scanSkillsFromDir({
      dir: scan.dir,
      providerId: "omp-plugins",
      priority: 90,
      scope: scan.scope,
      sourceKind: "plugin",
      sourceLabel: providerLabel("omp-plugins"),
      requireDescription: true,
    });
    allSkills.push(...skills);
    allWarnings.push(...scanWarnings);
  }

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * Claude provider (priority 80):
 * - Project: walk up from cwd to repoRoot, scan <dir>/.claude/skills at each ancestor
 * - User: ~/.claude/skills
 */
export async function loadClaudeSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  const repoRoot = await ctx.repo();

  // Project-level: walk up from cwd to repoRoot
  const ancestors = getAncestorDirs(ctx.cwd, repoRoot, ctx.home);
  for (const ancestor of ancestors) {
    const dir = path.join(ancestor, ".claude", "skills");
    const { skills, warnings } = await scanSkillsFromDir({
      dir,
      providerId: "claude",
      priority: 80,
      scope: "workspace",
      sourceKind: "native",
      sourceLabel: providerLabel("claude"),
      requireDescription: false,
    });
    allSkills.push(...skills);
    allWarnings.push(...warnings);
  }

  // User-level: ~/.claude/skills
  const userDir = path.join(ctx.home, ".claude", "skills");
  const { skills: userSkills, warnings: userWarnings } = await scanSkillsFromDir({
    dir: userDir,
    providerId: "claude",
    priority: 80,
    scope: "global",
    sourceKind: "native",
    sourceLabel: providerLabel("claude"),
    requireDescription: false,
  });
  allSkills.push(...userSkills);
  allWarnings.push(...userWarnings);

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * Agent Plugins provider (priority 75):
 * - Candidate roots: marketplace installs ∪ OMP plugin package dirs ∪
 *   settings extension dirs. Only roots whose root plugin.json targets the
 *   Agent Plugins schema contribute skills (exclusive to this provider).
 */
export async function loadAgentPluginsSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  const candidates: Array<{ path: string; scope: "workspace" | "builtin" }> = [];
  const seen = new Set<string>();

  const { roots: marketplaceRoots, warnings: marketplaceWarnings } = await ctx.claude();
  allWarnings.push(...marketplaceWarnings);
  for (const root of marketplaceRoots) {
    if (!root.enabled) continue;
    if (seen.has(root.path)) continue;
    seen.add(root.path);
    candidates.push({ path: root.path, scope: root.scope === "project" ? "workspace" : "builtin" });
  }

  const { roots: ompRoots, warnings: ompWarnings } = await ctx.omp();
  allWarnings.push(...ompWarnings);
  for (const root of ompRoots) {
    if (!root.enabled) continue;
    if (seen.has(root.root)) continue;
    seen.add(root.root);
    candidates.push({ path: root.root, scope: root.scope === "project" ? "workspace" : "builtin" });
  }

  for (const ext of await ctx.extensions()) {
    if (seen.has(ext.path)) continue;
    seen.add(ext.path);
    candidates.push({ path: ext.path, scope: ext.level === "project" ? "workspace" : "builtin" });
  }

  for (const candidate of candidates) {
    let status;
    try {
      status = await classifyAgentPluginRoot(candidate.path);
    } catch {
      allWarnings.push({ message: `Failed to read agent plugin root: ${candidate.path}`, providerId: "agent-plugins" });
      continue;
    }
    if (status.kind !== "standard") continue;

    const { skills, warnings } = await scanSkillsFromDir({
      dir: path.join(candidate.path, "skills"),
      providerId: "agent-plugins",
      priority: 75,
      scope: candidate.scope,
      sourceKind: "plugin",
      sourceLabel: providerLabel("agent-plugins"),
      requireDescription: false,
    });
    allSkills.push(...skills);
    allWarnings.push(...warnings);
  }

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * Claude marketplace plugins provider (priority 70):
 * - Each marketplace root's skills/ (includeSelf) plus any skills paths
 *   declared in .claude-plugin/plugin.json.
 */
export async function loadClaudePluginsSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  const { roots, warnings } = await ctx.claude();
  allWarnings.push(...warnings);

  for (const root of roots) {
    if (!root.enabled) continue;
    if (!(await legacyProviderAllowed(root.path, "skills"))) continue;
    const dirs = await resolvePluginSkillDirs(root.path, allWarnings, ctx.json);
    for (const dir of dirs) {
      const { skills, warnings: scanWarnings } = await scanSkillsFromDir({
        dir,
        providerId: "claude-plugins",
        priority: 70,
        scope: root.scope === "project" ? "workspace" : "builtin",
        sourceKind: "plugin",
        sourceLabel: providerLabel("claude-plugins"),
        includeSelf: true,
        requireDescription: false,
      });
      allSkills.push(...skills);
      allWarnings.push(...scanWarnings);
    }
  }

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * Codex provider (priority 70):
 * - Project: <cwd>/.codex/skills (cwd only, no ancestor walk)
 * - User: ~/.codex/skills
 */
export async function loadCodexSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  // Project
  const projectDir = path.join(ctx.cwd, ".codex", "skills");
  const { skills: projectSkills, warnings: projectWarnings } = await scanSkillsFromDir({
    dir: projectDir,
    providerId: "codex",
    priority: 70,
    scope: "workspace",
    sourceKind: "native",
    sourceLabel: providerLabel("codex"),
    requireDescription: false,
  });
  allSkills.push(...projectSkills);
  allWarnings.push(...projectWarnings);

  // User
  const userDir = path.join(ctx.home, ".codex", "skills");
  const { skills: userSkills, warnings: userWarnings } = await scanSkillsFromDir({
    dir: userDir,
    providerId: "codex",
    priority: 70,
    scope: "global",
    sourceKind: "native",
    sourceLabel: providerLabel("codex"),
    requireDescription: false,
  });
  allSkills.push(...userSkills);
  allWarnings.push(...userWarnings);

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * OpenCode provider (priority 55):
 * - Project: <cwd>/.opencode/skills (cwd only)
 * - User: ~/.config/opencode/skills
 */
export async function loadOpencodeSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  // Project
  const projectDir = path.join(ctx.cwd, ".opencode", "skills");
  const { skills: projectSkills, warnings: projectWarnings } = await scanSkillsFromDir({
    dir: projectDir,
    providerId: "opencode",
    priority: 55,
    scope: "workspace",
    sourceKind: "native",
    sourceLabel: providerLabel("opencode"),
    requireDescription: false,
  });
  allSkills.push(...projectSkills);
  allWarnings.push(...projectWarnings);

  // User
  const userDir = path.join(ctx.home, ".config", "opencode", "skills");
  const { skills: userSkills, warnings: userWarnings } = await scanSkillsFromDir({
    dir: userDir,
    providerId: "opencode",
    priority: 55,
    scope: "global",
    sourceKind: "native",
    sourceLabel: providerLabel("opencode"),
    requireDescription: false,
  });
  allSkills.push(...userSkills);
  allWarnings.push(...userWarnings);

  return { skills: allSkills, warnings: allWarnings };
}

/**
 * GitHub provider (priority 30):
 * - Project: <cwd>/.github/skills (requireDescription: true)
 */
export async function loadGithubSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const dir = path.join(ctx.cwd, ".github", "skills");
  const { skills, warnings } = await scanSkillsFromDir({
    dir,
    providerId: "github",
    priority: 30,
    scope: "workspace",
    sourceKind: "native",
    sourceLabel: providerLabel("github"),
    requireDescription: true, // GitHub skills require description
  });
  return { skills, warnings };
}

/**
 * Agents provider (priority 70):
 * - Project: walk up, scan <dir>/.agent/skills and <dir>/.agents/skills at each ancestor
 * - User: ~/.agent/skills, ~/.agents/skills
 */
export async function loadAgentsSkills(ctx: DiscoveryScanContext): Promise<ProviderResult> {
  const allSkills: DiscoveredSkill[] = [];
  const allWarnings: DiscoveryWarning[] = [];

  const repoRoot = await ctx.repo();
  const ancestors = getAncestorDirs(ctx.cwd, repoRoot, ctx.home);

  // Project-level: .agent and .agents at each ancestor
  for (const ancestor of ancestors) {
    for (const baseDir of [".agent", ".agents"]) {
      const dir = path.join(ancestor, baseDir, "skills");
      const { skills, warnings } = await scanSkillsFromDir({
        dir,
        providerId: "agents",
        priority: 70,
        scope: "workspace",
        sourceKind: "native",
        sourceLabel: providerLabel("agents"),
        requireDescription: false,
      });
      allSkills.push(...skills);
      allWarnings.push(...warnings);
    }
  }

  // User-level: ~/.agent/skills, ~/.agents/skills
  for (const baseDir of [".agent", ".agents"]) {
    const userDir = path.join(ctx.home, baseDir, "skills");
    const { skills, warnings } = await scanSkillsFromDir({
      dir: userDir,
      providerId: "agents",
      priority: 70,
      scope: "global",
      sourceKind: "native",
      sourceLabel: providerLabel("agents"),
      requireDescription: false,
    });
    allSkills.push(...skills);
    allWarnings.push(...warnings);
  }

  return { skills: allSkills, warnings: allWarnings };
}
