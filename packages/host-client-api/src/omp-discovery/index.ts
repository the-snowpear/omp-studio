/**
 * OMP-compatible skill and plugin discovery entry point.
 * Orchestrates all providers and returns a unified result.
 */

import * as os from "node:os";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { DiscoveryResult, DiscoveredPlugin, DiscoveryOptions, DiscoveryWarning } from "./types.js";
import { deduplicateSkills } from "./registry.js";
import { parseManifest } from "./plugin-manifest.js";
import { resolvePluginSkillDirs } from "./plugin-roots.js";
import {
  discoveryScan,
  loadNativeSkills,
  loadManagedSkills,
  loadOmpPluginsSkills,
  loadClaudeSkills,
  loadAgentPluginsSkills,
  loadClaudePluginsSkills,
  loadCodexSkills,
  loadOpencodeSkills,
  loadGithubSkills,
  loadAgentsSkills,
} from "./providers.js";

function scan(options: DiscoveryOptions) {
  return discoveryScan({ home: options.home ?? os.homedir(), cwd: options.cwd ?? process.cwd() });
}

/** Run independent I/O in bounded batches, preserving discovery priority. */
async function batches<T, U>(values: readonly T[], run: (value: T) => Promise<U>) {
  const results: U[] = [];
  for (let i = 0; i < values.length; i += 6) results.push(...await Promise.all(values.slice(i, i + 6).map(run)));
  return results;
}

/**
 * Discover all skills from all providers, deduplicated by priority.
 */
export async function discoverSkills(options: DiscoveryOptions = {}, ctx = scan(options)): Promise<DiscoveryResult> {

  // Run all providers in parallel
  const results = await Promise.all([
    loadNativeSkills(ctx),
    loadOmpPluginsSkills(ctx),
    loadClaudeSkills(ctx),
    loadAgentPluginsSkills(ctx),
    loadClaudePluginsSkills(ctx),
    loadAgentsSkills(ctx),
    loadCodexSkills(ctx),
    loadOpencodeSkills(ctx),
    loadGithubSkills(ctx),
    loadManagedSkills(ctx),
  ]);

  const allSkills = results.flatMap((r) => r.skills);
  const allWarnings = results.flatMap((r) => r.warnings);

  // Deduplicate by priority (higher wins), reporting skipped collisions
  const { skills, warnings: collisionWarnings } = deduplicateSkills(allSkills);

  return {
    skills,
    managedSkills: allSkills.filter(skill => skill.providerId === "omp-managed"),
    plugins: [], // Plugins will be added below
    warnings: [...allWarnings, ...collisionWarnings],
  };
}

/**
 * Resolve a path to its canonical form, or undefined when it does not exist.
 */
async function canonicalPath(p: string): Promise<string | undefined> {
  try {
    return await fs.realpath(path.resolve(p));
  } catch {
    return undefined;
  }
}

/**
 * Discover all plugins: shared OMP roots (user + project, npm ∪ lock union,
 * project shadows user) plus Claude marketplace roots not already covered.
 */
export async function discoverPlugins(options: DiscoveryOptions = {}, ctx = scan(options)): Promise<DiscoveredPlugin[]> {
  const plugins: DiscoveredPlugin[] = [];
  const warnings: DiscoveryWarning[] = [];

  // 1. OMP plugin roots (npm/link/git, user + project)
  const { roots, warnings: rootWarnings } = await ctx.omp();
  warnings.push(...rootWarnings);
  for (const root of roots) {
    plugins.push({
      name: root.name,
      version: root.version,
      root: root.root,
      sourceKind: root.sourceKind,
      enabled: root.enabled,
      hasOmpManifest: root.hasOmpManifest,
      manifest: root.manifest,
      skillDirs: await resolvePluginSkillDirs(root.root, warnings, ctx.json),
    });
  }

  // 2. Claude marketplace plugins, deduplicated against npm/link by canonical path
  const { roots: claudeRoots, warnings: claudeWarnings } = await ctx.claude();
  warnings.push(...claudeWarnings);

  const covered = new Set(await batches(plugins, plugin => canonicalPath(plugin.root)));
  const marketplace = await batches(claudeRoots, async (root): Promise<DiscoveredPlugin | undefined> => {
    const canonical = await canonicalPath(root.path);
    if (canonical && covered.has(canonical)) return undefined;

    let version = root.version;
    let manifest = {};
    // Marketplace installs carry their own manifest and stay "configured";
    // the omp/pi package rule only applies to npm/link/git packages.
    let hasOmpManifest = true;

    const pluginJson = await ctx.json(path.join(root.path, ".claude-plugin", "plugin.json")) as Record<string, unknown> | undefined;
    if (pluginJson && typeof pluginJson.version === "string") {
      version = pluginJson.version;
    }

    try {
      const pkg = JSON.parse(await fs.readFile(path.join(root.path, "package.json"), "utf8")) as Record<string, unknown>;
      if (!pluginJson && typeof pkg.version === "string") version = pkg.version;
      const ompManifest = pkg.omp ?? pkg.pi;
      if (ompManifest !== undefined) {
        manifest = parseManifest(ompManifest);
        hasOmpManifest = true;
      }
    } catch {
      // No package.json / no manifest
    }

    return {
      name: root.plugin,
      version,
      root: root.path,
      sourceKind: "marketplace",
      enabled: root.enabled,
      hasOmpManifest,
      manifest,
      skillDirs: await resolvePluginSkillDirs(root.path, warnings, ctx.json),
    };
  });
  for (const plugin of marketplace) if (plugin) plugins.push(plugin);

  return plugins;
}

/**
 * Discover both skills and plugins.
 */
export async function discoverAll(options: DiscoveryOptions = {}): Promise<DiscoveryResult> {
  const ctx = scan(options);
  const [skillsResult, plugins] = await Promise.all([
    discoverSkills(options, ctx),
    discoverPlugins(options, ctx),
  ]);

  return {
    skills: skillsResult.skills,
    managedSkills: skillsResult.managedSkills,
    plugins,
    warnings: skillsResult.warnings,
  };
}
