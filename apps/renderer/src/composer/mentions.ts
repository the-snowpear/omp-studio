import type { SessionKind, UpgradeResultMap } from "@omp-studio/studio-protocol";
import { invokeUpgrade } from "../runtimeUpgrade";
import { pickableModels } from "../models/modelSelector";
import { readConnectionCached } from "../conversationWorkspace/projectReads";
import { composerMentionsPreview } from "../preview/composerMentionsPreview";
import { mentionScope, mentionSearch, nativeMentionCandidate } from "./mentionScopes";
import { availableDraftSkill, loadRuntimeSkills } from "../skills/runtimeSkills";
import { createPreviewDrawerItems } from "../skillsPreview";
import { CHAT_WORKSPACE_ID, isSystemFilePath, type SystemEntry } from "@omp-studio/client-contract";
import type {
  AgentDefinitionRecord,
  SessionHistoryMatch,
  SkillRecord,
  StudioClient,
  WorkspaceFileTreeReadModel,
  WorkspaceId,
} from "@omp-studio/client-contract";

import { normalizeInput, parentPath } from "../fileBrowser/model";
import { SKIPPED_DIRS } from "../explorer-types";
import { isZh } from "../i18n";
import type { MentionCandidate } from "./types";
import { quoteMentionPath } from "./serialize";
import { createPreviewFileBrowserSource } from "../preview/fileBrowserPreview";
import { getPreviewChatProject, getPreviewProjects, previewSessionId } from "../preview/fixtures";
import { sessionReferenceLabel, sessionSourceKey, type SessionReferenceSource } from "./sessionReference";

/** `@` shows agents, skills (when the query is non-empty), and workspace paths. `/` is the command menu, not a mention. */
const MENTION_LIMIT = 12;

function matchQuery(item: MentionCandidate, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    item.label.toLowerCase().includes(needle) ||
    (item.name !== undefined && item.name.toLowerCase().includes(needle)) ||
    (item.detail !== undefined && item.detail.toLowerCase().includes(needle)) ||
    (item.path !== undefined && item.path.toLowerCase().includes(needle)) ||
    (item.sessionReference?.sessionId.toLowerCase().startsWith(needle) === true)
  );
}

export function filterMentions(items: readonly MentionCandidate[], query: string): MentionCandidate[] {
  return items.filter((item) => matchQuery(item, query)).slice(0, MENTION_LIMIT);
}

function agentCandidate(agent: Pick<AgentDefinitionRecord, "name" | "description">): MentionCandidate {
  return {
    kind: "agent",
    id: `agent:${agent.name}`,
    label: agent.name,
    name: agent.name,
    ...(agent.description ? { detail: agent.description } : {}),
  };
}

function skillCandidate(skill: Pick<SkillRecord, "name" | "desc">): MentionCandidate {
  return {
    kind: "skill",
    id: `skill:${skill.name}`,
    label: skill.name,
    name: skill.name,
    ...(skill.desc ? { detail: skill.desc } : {}),
  };
}

// ---- 工作区文件 / 文件夹候选 ----

export type WorkspaceEntry = {
  readonly type: "file" | "dir";
  readonly name: string;
  /** Workspace-relative, forward slashes, no trailing slash. */
  readonly path: string;
};

/** Lists one directory level. Root is `undefined` / `""`. */
export type DirectoryLister = (path?: string) => Promise<ReadonlyArray<WorkspaceEntry>>;

export type WorkspaceFileIndex = {
  search(query: string): Promise<MentionCandidate[]>;
  invalidate(): void;
};

/* 行为清单不在这里维护：`explorer-types.ts` 是唯一来源，视觉层的灰显消费同一个
   Set（isNoiseDir ⊇ SKIPPED_DIRS）。改这个清单会影响产品行为（@ 提及是否跳过、
   是否递归索引），T2 已裁定「行为层 / 视觉层」共用基线但不相等。 */

/** Bounded so the first `@` keystroke stays responsive on a large repo. */
const WALK_DIR_BUDGET = 400;
const WALK_ENTRY_BUDGET = 6_000;
const WALK_DEPTH_BUDGET = 8;
/** Directories listed concurrently per BFS level. */
const WALK_BATCH = 8;
/** Non-Git workspaces still refresh without a separate filesystem watcher. */
const WORKSPACE_INDEX_CACHE_MS = 5_000;

function depthOf(path: string): number {
  return path.length === 0 ? 0 : path.split("/").length;
}

/** Referencing a generated tree is never useful, so it is not a candidate either. */
function mentionable(entry: WorkspaceEntry): boolean {
  return entry.type !== "dir" || !SKIPPED_DIRS.has(entry.name);
}

/** Dot-directories stay listable by name but are not walked into. */
function descendable(entry: WorkspaceEntry): boolean {
  return mentionable(entry) && !entry.name.startsWith(".");
}

async function walkWorkspace(list: DirectoryLister): Promise<WorkspaceEntry[]> {
  const entries: WorkspaceEntry[] = [];
  let pending: string[] = [""];
  let listed = 0;
  while (pending.length > 0 && listed < WALK_DIR_BUDGET && entries.length < WALK_ENTRY_BUDGET) {
    const batch = pending.splice(0, WALK_BATCH);
    listed += batch.length;
    const levels = await Promise.all(
      batch.map(async (dir) => {
        try {
          return await list(dir === "" ? undefined : dir);
        } catch {
          return [];
        }
      }),
    );
    const next: string[] = [];
    for (const level of levels) {
      for (const entry of level) {
        if (!mentionable(entry)) continue;
        if (entries.length >= WALK_ENTRY_BUDGET) break;
        entries.push(entry);
        if (entry.type === "dir" && descendable(entry) && depthOf(entry.path) < WALK_DEPTH_BUDGET) {
          next.push(entry.path);
        }
      }
    }
    pending = [...pending, ...next];
  }
  return entries;
}

function entryCandidate(entry: WorkspaceEntry): MentionCandidate {
  return {
    kind: entry.type === "dir" ? "dir" : "file",
    id: `${entry.type}:${entry.path}`,
    label: entry.name,
    path: entry.path,
    // Capsules show only the basename, so the menu carries the parent folder.
    ...(entry.path === entry.name ? {} : { detail: entry.path }),
  };
}

/**
 * Lower sorts first: basename prefix, then basename substring, then path
 * substring. Ties break on path length so shallow paths win.
 */
function entryRank(entry: WorkspaceEntry, needle: string): number | null {
  if (needle.length === 0) return 3;
  const name = entry.name.toLowerCase();
  if (name.startsWith(needle)) return 0;
  if (name.includes(needle)) return 1;
  if (entry.path.toLowerCase().includes(needle)) return 2;
  return null;
}

function rankEntries(entries: readonly WorkspaceEntry[], needle: string): MentionCandidate[] {
  const scored: Array<{ entry: WorkspaceEntry; rank: number }> = [];
  for (const entry of entries) {
    const rank = entryRank(entry, needle);
    if (rank !== null) scored.push({ entry, rank });
  }
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const depth = depthOf(a.entry.path) - depthOf(b.entry.path);
    if (depth !== 0) return depth;
    return a.entry.path.localeCompare(b.entry.path);
  });
  return scored.map((item) => entryCandidate(item.entry));
}

function dedupeById(items: readonly MentionCandidate[]): MentionCandidate[] {
  const seen = new Set<string>();
  const out: MentionCandidate[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

/**
 * Caches one bounded workspace walk and filters it locally, so typing after `@`
 * does not re-hit the Host per keystroke. Git changes invalidate it immediately;
 * a short expiry also covers non-Git folders. A query containing `/` lists that
 * directory on demand, reaching paths beyond the walk budget.
 */
export function createWorkspaceFileIndex(list: DirectoryLister): WorkspaceFileIndex {
  let walk: Promise<WorkspaceEntry[]> | null = null;
  const dirCache = new Map<string, Promise<ReadonlyArray<WorkspaceEntry>>>();
  let expiresAt = 0;
  const invalidate = () => {
    walk = null;
    dirCache.clear();
    expiresAt = Date.now() + WORKSPACE_INDEX_CACHE_MS;
  };
  const listDir = (path: string): Promise<ReadonlyArray<WorkspaceEntry>> => {
    const cached = dirCache.get(path);
    if (cached) return cached;
    const request = list(path === "" ? undefined : path).catch(() => {
      if (dirCache.get(path) === request) { dirCache.delete(path); walk = null; }
      return [] as WorkspaceEntry[];
    });
    dirCache.set(path, request);
    return request;
  };
  return {
    invalidate,
    async search(query: string): Promise<MentionCandidate[]> {
      if (Date.now() >= expiresAt) invalidate();
      const raw = query.trim().replaceAll("\\", "/");
      const needle = raw.toLowerCase();
      const slash = raw.lastIndexOf("/");
      if (slash !== -1) {
        const dir = raw.slice(0, slash);
        const tail = raw.slice(slash + 1).toLowerCase();
        const siblings = await listDir(dir);
        const inDir = rankEntries(siblings, tail);
        if (inDir.length > 0) return inDir.slice(0, MENTION_LIMIT);
      }
      walk ??= walkWorkspace((path) => listDir(path ?? ""));
      return rankEntries(await walk, needle).slice(0, MENTION_LIMIT);
    },
  };
}

export function followWorkspaceFileIndex(client: Pick<StudioClient, "subscribe">, workspaceId: WorkspaceId, index: WorkspaceFileIndex): () => void {
  return client.subscribe({ scope: "all" }, event => {
    if (event.kind === "git.repository.changed" && event.repository.workspaceId === workspaceId) index.invalidate();
  });
}

/** Wraps the `workspace.fileTree` query as a directory lister. */
export function workspaceDirectoryLister(client: StudioClient, workspaceId: WorkspaceId): DirectoryLister {
  return async (path) => {
    const model: WorkspaceFileTreeReadModel = await client.query("workspace.fileTree", {
      workspaceId,
      ...(path === undefined || path === "" ? {} : { path }),
    });
    return model.nodes.map((node) => ({ type: node.type, name: node.name, path: node.path }));
  };
}

// ---- 预览模式演示数据 ----

function previewAgentCandidates(zh = isZh()): MentionCandidate[] {
  return [
    { kind: "agent", id: "agent:explore", label: "explore", name: "explore", detail: zh ? "快速扫仓库、定位相关文件" : "Quickly scan the repo and locate relevant files" },
    { kind: "agent", id: "agent:code-reviewer", label: "code-reviewer", name: "code-reviewer", detail: zh ? "审阅 diff 与回归风险" : "Review diff and regression risks" },
    { kind: "agent", id: "agent:generalPurpose", label: "generalPurpose", name: "generalPurpose", detail: zh ? "通用子代理" : "General-purpose subagent" },
  ];
}

const PREVIEW_ENTRIES: ReadonlyArray<WorkspaceEntry> = [
  { type: "dir", name: "src", path: "apps/renderer/src" },
  { type: "dir", name: "composer", path: "apps/renderer/src/composer" },
  { type: "file", name: "App.tsx", path: "apps/renderer/src/App.tsx" },
  { type: "file", name: "ChipComposer.tsx", path: "apps/renderer/src/composer/ChipComposer.tsx" },
  { type: "file", name: "workbench.css", path: "apps/renderer/src/styles/workbench.css" },
  { type: "file", name: "package.json", path: "package.json" },
  { type: "file", name: "AGENTS.md", path: "AGENTS.md" },
];

export async function previewMentions(trigger: "@" | "/" | "^", query: string, zh = isZh()): Promise<MentionCandidate[]> {
  if (trigger === "/") return [];
  const scope = trigger === "^" ? "models" : mentionScope(query);
  if (scope === "models") {
    const data = (await import("../preview/modelConfigFixtures")).createPreviewModelConfig(zh);
    const models = data.availableModels.filter(model => (model.kind ?? "chat") === "chat");
    return modelMentionCandidates(models.map(model => ({
      selector: model.selector, name: model.name,
      efforts: (model.thinking ?? [])
        .filter(level => !models.some(other => other.selector === `${model.selector}:${level}`))
        .map(level => ({ selector: `${model.selector}:${level}`, name: `${model.name} · ${level}` })),
    })), mentionSearch(query));
  }
  if (scope === "agents") return filterMentions(previewAgentCandidates(zh), mentionSearch(query));
  if (scope === "skills") return previewSkillCandidates(zh).filter(item => matchQuery(item, mentionSearch(query)));
  if (scope === "files") return rankEntries(PREVIEW_ENTRIES, mentionSearch(query).trim().replaceAll("\\", "/").toLowerCase());
  if (scope) return filterMentions(composerMentionsPreview(zh).filter(item => item.category === scope).map(nativeMentionCandidate), mentionSearch(query));
  const agents = filterMentions(previewAgentCandidates(zh), query);
  const skills = query.trim().length === 0 ? [] : filterMentions(previewSkillCandidates(zh), query);
  const entries = rankEntries(PREVIEW_ENTRIES, query.trim().replaceAll("\\", "/").toLowerCase());
  return dedupeById([...agents, ...skills, ...entries]).slice(0, MENTION_LIMIT);
}

/**
 * The `^` candidate set does not depend on the query, so it is fetched once per
 * client and filtered locally per keystroke — mirroring the workspace file
 * index. Failures are cached for the same TTL: on a Runtime too old for
 * `session.models.mentions` every keystroke would otherwise fire a command that
 * can never succeed.
 */
const MODEL_MENTION_CACHE_TTL_MS = 60_000;

type ModelMentionChoices = UpgradeResultMap["session.models.mentions"]["available"];
type ModelMentionCacheEntry = { readonly at: number; readonly value: Promise<ModelMentionChoices> };

const modelMentionCache = new WeakMap<StudioClient, ModelMentionCacheEntry>();

export async function loadDraftModelMentions(client: StudioClient, query: string, workspaceId: string | undefined, zh: boolean) {
  const models = await readConnectionCached(client, "models.mentions", { workspaceId, locale: zh ? "zh" : "en" }, async () => {
    const data = await client.query("models.get", {});
    return pickableModels(data, true)
      .filter(model => (model.kind ?? "chat") === "chat")
      .map(({ selector, name }) => ({ selector, name }));
  });
  return modelMentionCandidates(models, query);
}

function modelMentionCandidates(models: readonly Pick<ModelMentionChoices[number], "selector" | "name" | "efforts">[], query: string): MentionCandidate[] {
  const rows = models.map((model): MentionCandidate => ({ kind: "model", id: model.selector, name: model.selector, label: model.name, detail: model.selector }));
  const colon = query.lastIndexOf(":");
  if (colon > 0) {
    const base = models.find(model => model.selector === query.slice(0, colon));
    for (const effort of base?.efforts ?? []) rows.push({ kind: "model", id: effort.selector, name: effort.selector, label: effort.name, detail: effort.selector });
  }
  return filterMentions(rows, query);
}
function loadModelMentionCandidates(client: StudioClient, query: string): Promise<MentionCandidate[]> {
  const cached = modelMentionCache.get(client);
  if (cached !== undefined && Date.now() - cached.at < MODEL_MENTION_CACHE_TTL_MS) return cached.value.then(models => modelMentionCandidates(models, query));
  const value = invokeUpgrade(client, "session.models.mentions", {}).then(result => result.available);
  value.catch(() => {});
  modelMentionCache.set(client, { at: Date.now(), value });
  return value.then(models => modelMentionCandidates(models, query));
}

export function previewSkillCandidates(zh: boolean): MentionCandidate[] {
  return createPreviewDrawerItems(zh).flatMap(item =>
    item.kind === "skill" && !item.error ? [skillCandidate(item)] : []);
}

export async function loadSkillCandidates(client: StudioClient, sessionId: string | undefined, zh: boolean): Promise<MentionCandidate[]> {
  if (sessionId) {
    const skills = await loadRuntimeSkills(client, sessionId);
    return skills.map(skill => skillCandidate({
      name: skill.name,
      desc: [skill.namespace, skill.source, skill.description, skill.conflict && (zh ? "名称冲突" : "Name conflict")].filter(Boolean).join(" · "),
    }));
  }
  const { skills } = await client.query("skills.get", {});
  return skills.filter(availableDraftSkill).map(skillCandidate);
}

export async function loadMentions(
  client: StudioClient,
  trigger: "@" | "/" | "^",
  query: string,
  files?: WorkspaceFileIndex,
  runtimeSessionId?: string,
  zh = isZh(),
): Promise<MentionCandidate[]> {
  if (trigger === "/") return [];
  const scope = trigger === "^" ? "models" : mentionScope(query);
  if (scope === "models") return loadModelMentionCandidates(client, mentionSearch(query));
  const search = mentionSearch(query);
  if (scope === "files") return files?.search(search) ?? [];
  if (scope === "skills") {
    const skills = await loadSkillCandidates(client, runtimeSessionId, zh);
    return dedupeById(skills.filter(item => matchQuery(item, search)));
  }
  const roles = client.query("agents.definitions.get", {})
    .then(model => model.agents.filter(agent => !agent.disabled).map(agentCandidate).filter(item => matchQuery(item, search)))
    .catch(() => []);
  if (scope === "agents") return roles;
  const [agents, skills, entries] = await Promise.all([
    roles,
    query.trim() ? loadSkillCandidates(client, runtimeSessionId, zh).then(items => filterMentions(items, query)).catch(() => []) : [],
    files?.search(query).catch(() => [] as MentionCandidate[]) ?? Promise.resolve([] as MentionCandidate[]),
  ]);
  return dedupeById([...agents, ...skills, ...entries]).slice(0, MENTION_LIMIT);
}


function sessionMention(source: SessionReferenceSource & { sessionId: string }, zh: boolean): MentionCandidate {
  const { sessionId } = source;
  const nativeUrl = "session://" + sessionId;
  // Start inline until the selected source has been checked for local ID collisions.
  const reference = { sessionId, nativeUrl, source, matches: [], messages: [] };
  return {
    kind: "session", category: "chat",
    id: sessionSourceKey(source),
    label: sessionReferenceLabel(reference, zh),
    ...(source.workspaceName ? { detail: source.workspaceName } : {}),
    sessionReference: reference,
  };
}

function historySessionMention({ workspaceId, workspaceName, entry }: SessionHistoryMatch, zh: boolean): MentionCandidate[] {
  return entry.sessionId ? [sessionMention({
    targetId: null, workspaceId, workspaceName, sessionId: entry.sessionId,
    historyId: entry.historyId, threadId: entry.threadId, title: entry.title, archived: entry.status === "archived",
  }, zh)] : [];
}

export function previewSessionMentions(query: string, zh: boolean, kind: SessionKind): MentionCandidate[] {
  const projects = kind === "chat" ? [...getPreviewProjects(zh), getPreviewChatProject(zh)] : [getPreviewChatProject(zh)];
  return filterMentions(projects.flatMap(project => project.threads.filter(thread => thread.msgs > 0).map(thread =>
    sessionMention({
      targetId: null, workspaceId: project.id as WorkspaceId, sessionId: previewSessionId(thread.id),
      workspaceName: project.name, title: thread.title, previewThreadId: thread.id, archived: thread.status === "archived",
    }, zh))), query);
}

const SESSION_MENTION_CACHE_MS = 30_000;

/** Share one recent catalog read while the user types after @chat:. */
export function createLocalSessionMentionSearch(client: StudioClient, zh: boolean, kind: SessionKind) {
  const chat = { workspaceId: CHAT_WORKSPACE_ID, name: zh ? "纯对话" : "Chat" };
  let cache: { expires: number; candidates: Promise<MentionCandidate[]> } | undefined;
  async function load(): Promise<MentionCandidate[]> {
    const projects = kind === "chat"
      ? (await client.query("projects.list", {}).catch(() => ({ workspaces: [] }))).workspaces
      : [];
    return (await Promise.all([chat, ...projects].map(async project => {
      const history = await client.query("history.directoryIndex", { workspaceId: project.workspaceId, limit: 200 });
      return history.entries.map(entry => sessionMention({
        targetId: null, workspaceId: project.workspaceId, workspaceName: project.name,
        sessionId: entry.sessionId, historyId: entry.historyId, threadId: entry.threadId,
        title: entry.title, archived: entry.status === "archived",
      }, zh));
    }).map(request => request.catch(() => [])))).flat();
  }
  return async (query: string): Promise<MentionCandidate[]> => {
    if (!cache || cache.expires < Date.now()) cache = { expires: Date.now() + SESSION_MENTION_CACHE_MS, candidates: load() };
    const candidates = filterMentions(await cache.candidates, query);
    // The recent list is bounded. A native ID or prefix can locate an older entry.
    if (candidates.length || !/^[0-9a-f-]{8,36}$/iu.test(query)) return candidates;
    const matches = await client.query("history.locate", { sessionId: query }).catch(() => []);
    return matches
      .filter(match => kind === "chat" || match.workspaceId === CHAT_WORKSPACE_ID)
      .flatMap(match => historySessionMention(match, zh))
      .slice(0, MENTION_LIMIT);
  };
}

type AbsoluteFileEntry = Pick<SystemEntry, "name" | "path" | "type" | "denied">;

/** Only inspect the directory the user typed in the absolute or home-relative @path token. */
export async function loadAbsoluteFileMentions(query: string, list: (path: string) => Promise<readonly AbsoluteFileEntry[]>): Promise<MentionCandidate[]> {
  const path = query.trim().replace(/^["']|["']$/gu, "");
  const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  if (slash < 0 || !isSystemFilePath(path)) return [];
  const base = path.slice(0, slash + 1);
  const needle = path.slice(slash + 1).toLowerCase();
  const entries = await list(base).catch(() => []);
  return entries
    .filter(entry => !entry.denied && entry.name.toLowerCase().startsWith(needle))
    .slice(0, MENTION_LIMIT)
    .map(entry => {
      const file = { kind: entry.type, category: "files", id: entry.path, label: entry.name, detail: entry.path, path: entry.path } as const;
      if (entry.type !== "dir") return file;
      const quoted = quoteMentionPath(entry.path.replace(/[\\/]+$/u, "") + "/");
      const token = quoted.startsWith('"') || quoted.startsWith("'") ? quoted.slice(0, -1) : quoted;
      return { ...file, appendSpace: false, insertText: "@" + token };
    });
}

export function previewAbsoluteFileMentions(query: string, zh: boolean): Promise<MentionCandidate[]> {
  return loadAbsoluteFileMentions(query, async path => {
    const source = createPreviewFileBrowserSource(undefined, Date.now(), zh ? "zh" : "en");
    const places = await source.places();
    const directory = parentPath(normalizeInput(path, places) + ".", places.separator);
    return (await source.list(directory)).entries;
  });
}
