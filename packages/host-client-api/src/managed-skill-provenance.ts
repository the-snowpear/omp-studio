import * as path from "node:path";
import { workspacePathKey } from "@omp-studio/studio-host";
import type { ManagedSkillProvenanceView } from "@omp-studio/studio-protocol";
import { sanitizeDisplayText } from "./read-models.js";

/** Supplied only by Host's registered workspace inventory and authorized session history. */
export interface ManagedSkillSourceRegistry {
  readonly workspaces: ReadonlyArray<{ workspaceId: string; root: string }>;
  readonly sessions: ReadonlyArray<{ workspaceId: string; sessionId: string; nativeSessionId?: string; label?: string }>;
}
const timestamp = (value: unknown): string | undefined => typeof value === "string" && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : undefined;
const strings = (value: unknown): string[] => Array.isArray(value)
  ? value.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
  : [];

export function readManagedSkillSources(frontmatter: Record<string, unknown>) {
  const value = frontmatter["x-omp-provenance"] ?? frontmatter.xOmpProvenance;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.generator !== "learn" && raw.generator !== "manage_skill") return undefined;
  const updated = timestamp(raw.updated);
  if (!updated) return undefined;
  const created = timestamp(raw.created);
  return { generator: raw.generator, created, updated, projects: new Set(strings(raw.projects)), sessionIds: new Set(strings(raw.sessions)) } as const;
}

/** Unmapped sources contribute counts only. No raw path, native ID or guessed jump target is published. */
export function mapManagedSkillProvenance(frontmatter: Record<string, unknown>, registry?: ManagedSkillSourceRegistry): ManagedSkillProvenanceView | undefined {
  const sources = readManagedSkillSources(frontmatter);
  if (!sources) return undefined;
  const { generator, created, updated, projects, sessionIds } = sources;
  const workspaceIds = new Set(registry?.workspaces.map(workspace => workspace.workspaceId));
  const projectKeys = new Set([...projects].filter(project => path.isAbsolute(project)).map(project => workspacePathKey(project)));
  const authorizedProjects = new Set(registry?.workspaces
    .filter(workspace => projectKeys.has(workspacePathKey(workspace.root)))
    .map(workspace => workspace.workspaceId));
  const seen = new Set<string>();
  const sessions: ManagedSkillProvenanceView["sessions"] = [];
  for (const session of registry?.sessions ?? []) {
    if (!workspaceIds.has(session.workspaceId) || !sessionIds.has(session.nativeSessionId ?? session.sessionId)) continue;
    // If projects were recorded, the session must belong to one of those authorized roots.
    if (projects.size && !authorizedProjects.has(session.workspaceId)) continue;
    const key = JSON.stringify([session.workspaceId, session.sessionId]);
    if (seen.has(key)) continue;
    seen.add(key);
    const label = sanitizeDisplayText(session.label, 160);
    sessions.push({ workspaceId: session.workspaceId, sessionId: session.sessionId, ...(label ? { label } : {}) });
  }
  return { generator, ...(created ? { created } : {}), updated, projectCount: projects.size, sessionCount: sessionIds.size, sessions };
}
