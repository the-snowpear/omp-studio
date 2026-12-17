/**
 * 侧栏「项目 / 会话列表」与 Explorer 文件树展开状态的本地记忆。
 *
 * localStorage 级 Renderer UI 记忆（与 appSettings 同介质），不进 Host。
 * 读写全容错：存储被阻塞或内容损坏时静默退回「无记忆」。
 * 预览模式不写入，避免演示 fixture 污染真实工作区记忆。
 */

import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { unifiedProjectKey } from "../workspaces/unifiedProjects";
import { FAMILY_PAGE_SIZE, INITIAL_FAMILY_LIMIT } from "./directory/sorting";

const EXPANDED_PROJECTS_KEY = "omp.sidebar.expandedProjects";
const EXPLORER_EXPANSION_KEY = "omp.sidebar.explorerExpansion";

/* 上限只防存储无限膨胀；正常使用远达不到。 */
const MAX_PROJECTS = 256;
const MAX_PATHS_PER_WORKSPACE = 512;
const MAX_WORKSPACES = 64;

export type ExpandedProjectsMemory =
  | { readonly restored: false }
  | { readonly restored: true; readonly ids: ReadonlySet<string> };

function readStorage(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    /* 存储被阻塞时记忆只活在本次会话内存里。 */
  }
}

function stringArray(value: unknown, cap: number): string[] | undefined {
  if (!Array.isArray(value) || value.length > cap) return undefined;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || item.length === 0 || item.length > 512) return undefined;
    items.push(item);
  }
  return items;
}

/**
 * 读取侧栏项目展开记忆。键不存在（从未写过）返回 `{ restored: false }`，
 * 调用方据此保留「首启默认展开活动项目」的旧行为；键存在（哪怕为空数组，
 * 即用户收起了所有项目）返回 `{ restored: true }`，启动时按记忆恢复。
 */
export function readExpandedProjects(): ExpandedProjectsMemory {
  const raw = readStorage(EXPANDED_PROJECTS_KEY);
  if (raw === null) return { restored: false };
  try {
    const stored = JSON.parse(raw) as Record<string, unknown>;
    const ids = stringArray(stored.expandedProjects, MAX_PROJECTS);
    if (ids === undefined) return { restored: false };
    const expanded = new Set(ids.map(id => id.includes(":") ? id : unifiedProjectKey(null, id)));
    // Older saved lists have no explicit Chat expansion preference.
    if (stored.chatExpanded !== false) expanded.add(CHAT_WORKSPACE_ID);
    return { restored: true, ids: expanded };
  } catch {
    return { restored: false };
  }
}

export function writeExpandedProjects(ids: ReadonlySet<string>): void {
  const expandedProjects = [...ids].filter(id => id !== CHAT_WORKSPACE_ID).slice(0, MAX_PROJECTS);
  writeStorage(EXPANDED_PROJECTS_KEY, JSON.stringify({ expandedProjects, chatExpanded: ids.has(CHAT_WORKSPACE_ID) }));
}

/** 读取一个工作区记忆的 Explorer 展开目录路径（工作区相对路径）。 */
export function readExplorerExpansion(workspaceId: string): ReadonlySet<string> {
  const raw = readStorage(EXPLORER_EXPANSION_KEY);
  if (raw === null) return new Set();
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const paths = stringArray(value[workspaceId], MAX_PATHS_PER_WORKSPACE);
    return new Set(paths ?? []);
  } catch {
    return new Set();
  }
}

/** 写入一个工作区的展开路径；空集合删除该工作区条目。 */
export function writeExplorerExpansion(workspaceId: string, paths: ReadonlySet<string>): void {
  let stored: Record<string, unknown> = {};
  try {
    const raw = readStorage(EXPLORER_EXPANSION_KEY);
    if (raw !== null) stored = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    /* 损坏内容从空重建。 */
  }
  if (paths.size === 0) delete stored[workspaceId];
  else stored[workspaceId] = [...paths].slice(0, MAX_PATHS_PER_WORKSPACE);
  const keys = Object.keys(stored);
  if (keys.length > MAX_WORKSPACES) {
    for (const key of keys.slice(0, keys.length - MAX_WORKSPACES)) delete stored[key];
  }
  writeStorage(EXPLORER_EXPANSION_KEY, JSON.stringify(stored));
}

/** 测试辅助：清空本模块全部存储，保证用例间互不泄漏。 */
export function __resetExpandMemoryForTests(): void {
  try {
    globalThis.localStorage?.removeItem(EXPANDED_PROJECTS_KEY);
    globalThis.localStorage?.removeItem(EXPLORER_EXPANSION_KEY);
  } catch {
    /* ignore */
  }
}

/** Project expansion and paging are shared by the workspace's sidebar across targets. */
export class SidebarProjectList {
  private state: { expanded: ReadonlySet<string>; limits: Record<string, number> };
  private initialized: boolean;
  private listeners = new Set<() => void>();

  constructor(private readonly remember = true) {
    const memory = remember ? readExpandedProjects() : { restored: false } as const;
    this.initialized = memory.restored;
    this.state = { expanded: memory.restored ? memory.ids : new Set([CHAT_WORKSPACE_ID]), limits: {} };
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;

  expandInitially(key: string) {
    if (!this.initialized) this.expand(key);
  }

  expand(key: string) {
    if (!this.state.expanded.has(key)) this.update(new Set(this.state.expanded).add(key), this.state.limits);
  }

  collapse(key: string) {
    const { expanded, limits } = this.state;
    const nextExpanded = expanded.has(key) ? new Set([...expanded].filter(id => id !== key)) : expanded;
    const { [key]: removed, ...remaining } = limits;
    this.update(nextExpanded, removed === undefined ? limits : remaining);
  }

  toggle(key: string) {
    if (this.state.expanded.has(key)) this.collapse(key);
    else this.expand(key);
  }

  /** This is a count of projected families, independent of Host page sizes. */
  showMore(key: string) {
    this.setLimit(key, (this.state.limits[key] ?? INITIAL_FAMILY_LIMIT) + FAMILY_PAGE_SIZE);
  }

  setLimit(key: string, limit: number) {
    if (this.state.limits[key] !== limit) this.update(this.state.expanded, { ...this.state.limits, [key]: limit });
  }

  private update(expanded: ReadonlySet<string>, limits: Record<string, number>) {
    if (expanded === this.state.expanded && limits === this.state.limits) return;
    if (expanded !== this.state.expanded) {
      this.initialized = true;
      if (this.remember) writeExpandedProjects(expanded);
    }
    this.state = { expanded, limits };
    for (const notify of this.listeners) notify();
  }
}
