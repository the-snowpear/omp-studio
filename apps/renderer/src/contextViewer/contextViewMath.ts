import type {
  ContextCategoryId,
  ContextCategorySummary,
  ContextEntrySummary,
  ContextThinkingGroupSummary,
  ContextViewIndex,
  ContextUsageFacts,
  ServerToolUsage,
  SessionTelemetrySnapshot,
  SessionTelemetrySource,
} from "@omp-studio/studio-protocol";

export type ContextUsageGroup = "messages" | "tools" | "instructions" | "system";
export type ContextUsagePart = { id: string; label: string; tokens: number; color: string; group?: ContextUsageGroup };
type Usage = NonNullable<SessionTelemetrySnapshot["context"]>;

/** Archive provenance takes priority over the source of an old live measurement. */
export function contextSourceLabel(context: ContextUsageFacts & { anchored?: boolean; usedTokens: number }, zh: boolean, source?: SessionTelemetrySource): string {
  if (source === "persisted") return zh ? "归档 · 上次记录" : "Archive · Last observed";
  if (source === "archive-recomputed") return zh ? "归档 · 重新估算" : "Archive · Re-estimated";
  if (context.contextTokensSource === "server") {
    const tail = context.serverContextTokens !== undefined && context.usedTokens > context.serverContextTokens;
    if (tail) return zh ? "服务端实测 + 增量估算" : "Server report + estimated tail";
    return zh ? "服务端实测" : "Server-reported";
  }
  if (context.anchored) return zh ? "用量校准估算" : "Usage-calibrated estimate";
  return zh ? "本地估算" : "Local estimate";
}

export function serverToolLabel(server: ServerToolUsage | undefined, zh: boolean): string {
  const counts = [
    server?.webSearch === undefined ? null : zh ? `搜索 ${server.webSearch} 次` : `Search: ${server.webSearch}`,
    server?.webFetch === undefined ? null : zh ? `抓取 ${server.webFetch} 次` : `Fetch: ${server.webFetch}`,
  ].filter(Boolean);
  return counts.length ? [zh ? "上次响应 · 服务端工具" : "Last response · Server tools", ...counts].join(" · ") : "";
}

/** Local category weights are not independently measured by the server. Allocate once per meter. */
export function contextUsageBreakdown(context: Usage, zh: boolean) {
  const parts = [
    { id: "messages", label: zh ? "对话消息" : "Messages", group: "messages", tokens: context.messagesTokens },
    { id: "tools", label: zh ? "工具定义" : "Tool definitions", group: "tools", tokens: context.systemToolsTokens },
    { id: "instructions", label: zh ? "指令文件" : "Instruction files", group: "instructions", tokens: context.instructionFilesTokens ?? 0 },
    { id: "context", label: zh ? "系统上下文" : "System context", group: "system", tokens: context.systemContextTokens },
    { id: "prompt", label: zh ? "系统提示词" : "System prompt", group: "system", tokens: context.systemPromptTokens },
    { id: "skills", label: zh ? "技能目录" : "Skills", group: "system", tokens: context.skillsTokens },
  ] as const;
  const weights = parts.map(part => part.tokens);
  const known = weights.reduce((sum, weight) => sum + weight, 0);
  // Older telemetry omitted instruction files from its breakdown, not from usage.
  // Only complete weights (including an explicit zero) or a server total can scale up.
  const incomplete = context.instructionFilesTokens === undefined && context.contextTokensSource !== "server";
  const amounts = known === context.usedTokens || (incomplete && known < context.usedTokens)
    ? weights : allocateTokens(weights, context.usedTokens);
  const counts: Record<ContextUsageGroup, number> = { messages: 0, tools: 0, instructions: 0, system: 0 };
  const rows: ContextUsagePart[] = parts.map((part, i) => {
    const tokens = amounts?.[i] ?? part.tokens;
    counts[part.group] += tokens;
    return { ...part, tokens, color: CONTEXT_GROUP_TINT[part.group] };
  }).filter(part => (part.id !== "instructions" && part.id !== "context") || part.tokens > 0);
  const labels = { messages: zh ? "对话消息" : "Messages", tools: zh ? "工具定义" : "Tool definitions", instructions: zh ? "指令文件" : "Instruction files", system: zh ? "提示词与技能" : "Prompt and skills" };
  const segments: ContextUsagePart[] = (Object.keys(counts) as ContextUsageGroup[]).map(group => ({ id: group, group, label: labels[group], tokens: counts[group], color: CONTEXT_GROUP_TINT[group] }));
  const remainder = context.usedTokens - rows.reduce((sum, row) => sum + row.tokens, 0);
  if (remainder > 0) {
    const unattributed = { id: "unattributed", label: zh ? "未归属" : "Unattributed", tokens: remainder, color: "var(--border-strong)" };
    rows.push(unattributed);
    segments.push(unattributed);
  }
  return { rows, segments, freeTokens: Math.max(0, context.contextWindow - context.usedTokens) };
}
/** Four fixed identity groups shared with ContextCard; never status or text colours. */
export const CONTEXT_GROUP_TINT: Record<ContextUsageGroup, string> = {
  messages: "var(--context-messages)",
  tools: "var(--context-tools)",
  instructions: "var(--context-instructions)",
  system: "var(--context-system)",
};
export const CATEGORY_GROUP: Record<ContextCategoryId, ContextUsageGroup> = {
  "system-prompt": "system",
  "instruction-files": "instructions",
  skills: "system",
  "built-in-tools": "tools",
  "custom-tools": "tools",
  "user-messages": "messages",
  "assistant-messages": "messages",
  "assistant-thinking": "messages",
  "tool-calls": "messages",
  "tool-output": "messages",
};
export const CATEGORY_TINT = Object.fromEntries(Object.entries(CATEGORY_GROUP).map(([category, group]) => [category, CONTEXT_GROUP_TINT[group]])) as Record<ContextCategoryId, string>;
export const FREE_TINT = "var(--surface-active)";
export const BUFFER_TINT = "var(--border-strong)";

export interface MeterSegment {
  key: string;
  tokens: number;
  /** Fraction of the context window. */
  share: number;
  color: string;
  striped?: boolean;
}

export interface EntryGroup {
  key: string;
  group?: ContextThinkingGroupSummary;
  entries: ContextEntrySummary[];
}

/** 1.2M / 12.3k / 987 — the same abbreviation the context card uses. */
export function compactTokens(value: number): string {
  if (!Number.isFinite(value)) return "—";
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(2))}M`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}k`;
  return value.toLocaleString();
}

/** Share of the window as a percentage string; never colour-only, always rendered next to the count. */
export function formatShare(tokens: number, window: number): string {
  if (!Number.isFinite(tokens) || !(window > 0)) return "—";
  const percent = (tokens / window) * 100;
  return percent > 0 && percent < 0.05 ? "<0.1%" : `${percent.toFixed(1)}%`;
}

/** Largest-remainder split of `total` by `weights`, so the parts always add back to the total. */
export function allocateTokens(weights: readonly number[], total: number): number[] | undefined {
  const sum = weights.reduce((value, weight) => value + weight, 0);
  if (!(sum > 0) || !Number.isFinite(sum)) return undefined;
  const shares = weights.map((weight, index) => {
    const exact = (total * weight) / sum;
    return { index, tokens: Math.floor(exact), remainder: exact - Math.floor(exact) };
  });
  let remaining = total - shares.reduce((value, share) => value + share.tokens, 0);
  const ranked = [...shares].sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; index < ranked.length && remaining > 0; index++, remaining--) ranked[index]!.tokens++;
  return shares.map(share => share.tokens);
}

/** Attribute reported usage to categories (and to tool-output groups) by weight. */
export function allocateUsage(
  categories: readonly ContextCategorySummary[],
  used: number,
): Map<string, number> | undefined {
  const allocation = new Map<string, number>();
  const allocate = (siblings: readonly ContextCategorySummary[], total: number): boolean => {
    const shares = allocateTokens(
      siblings.map(category => category.tokens),
      total,
    );
    if (!shares) return false;
    for (const [index, category] of siblings.entries()) {
      allocation.set(category.key ?? category.id, shares[index]!);
      if (category.children?.length) allocate(category.children, shares[index]!);
    }
    return true;
  };
  return allocate(categories, used) ? allocation : undefined;
}

/** Segments of the occupancy meter: used categories, then the auto-compact buffer, then free space. */
export function meterSegments(
  index: ContextViewIndex,
  allocation: ReadonlyMap<string, number> | undefined,
): MeterSegment[] {
  const window = index.contextWindow;
  if (!(window > 0)) return [];
  const segments: MeterSegment[] = [];
  const grouped: Record<ContextUsageGroup, number> = { messages: 0, tools: 0, instructions: 0, system: 0 };
  for (const category of index.categories) grouped[CATEGORY_GROUP[category.id]] += allocation?.get(category.key ?? category.id) ?? category.tokens;
  for (const group of Object.keys(CONTEXT_GROUP_TINT) as ContextUsageGroup[]) {
    const tokens = grouped[group];
    if (tokens > 0) segments.push({ key: group, tokens, share: tokens / window, color: CONTEXT_GROUP_TINT[group] });
  }
  if (index.bufferTokens > 0)
    segments.push({
      key: "buffer",
      tokens: index.bufferTokens,
      share: index.bufferTokens / window,
      color: BUFFER_TINT,
      striped: true,
    });
  if (index.freeTokens > 0)
    segments.push({ key: "free", tokens: index.freeTokens, share: index.freeTokens / window, color: FREE_TINT });
  return segments;
}

/** Token label of an entry. Group members share their group's weight, so they never show `0 tokens`. */
export function entryTokenLabel(entry: ContextEntrySummary, zh: boolean): string {
  if (entry.thinkingGroup) return "—";
  if (entry.interrupted) return zh ? "N/A · 已中断" : "N/A · Interrupted";
  return `${entry.tokens.toLocaleString()} ${entry.tokens === 1 ? "token" : "tokens"}`;
}

/** Consecutive entries of one thinking group share a heading; a page break simply repeats it. */
export function groupEntries(entries: readonly ContextEntrySummary[]): EntryGroup[] {
  const groups: EntryGroup[] = [];
  for (const entry of entries) {
    const group = entry.thinkingGroup;
    const last = groups.at(-1);
    if (group && last?.group?.id === group.id) last.entries.push(entry);
    else groups.push({ key: group?.id ?? entry.id, ...(group ? { group } : {}), entries: [entry] });
  }
  return groups;
}

/** Snapshot time chip: the viewer never re-reads, so the capture time is the only clock that matters. */
export function formatCapturedAt(iso: string, locale: string, hour12?: boolean): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    ...(hour12 === undefined ? {} : { hour12 }),
  });
}

/** Entry timestamp, same shape as the snapshot chip. */
export function formatEntryTime(timestamp: number, locale: string, hour12?: boolean): string {
  return formatCapturedAt(new Date(timestamp).toISOString(), locale, hour12);
}
