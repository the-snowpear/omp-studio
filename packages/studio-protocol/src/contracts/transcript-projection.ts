import {
  CONVERSATION_LIMITS, type ConversationContentBlock, type ConversationRole, type RequestUsage, type JsonValue, type LiveCallUsage, type ConversationMessageItem,
  type ContentOmission, type FieldSanitizationNote, type ConversationToolImage, type RichText, type RichTextAtom,
  type RichTextPart, type ConversationAtomReferences, type ToolProjection, type ToolChangeSummary, type ToolOutputGap,
} from "./conversation.js";
import { projectWorkTape, workTapeUpdate, workTapeResultDetails, type WorkTapePatch } from "./work-tape.js";

type NativeRecord = Record<string, unknown>;
type ToolResultBlock = Extract<ConversationContentBlock, { type: "toolResult" }>;

function record(value: unknown): NativeRecord | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as NativeRecord : undefined;
}

export const CONVERSATION_REDACT_KEY_PATTERN =
  /token|secret|password|api[_-]?key|authorization|cookie|providerpayload/iu;

export const CONVERSATION_USAGE_TOKEN_KEYS =
  /^(tokens|tokensBefore|tokensUsed|tokenBudget|remainingTokens|contextTokens|inputTokens|outputTokens|totalTokens|tokenUsage|tokensPerSecond|cacheReadTokens|cacheWriteTokens|reasoningTokens|maxTokens|max_tokens|maxOutputTokens|maxInputTokens|maxCompletionTokens|promptTokens|completionTokens)$/iu;

export function isNumericUsageValue(value: unknown, depth = 0): boolean {
  if (typeof value === "number") return Number.isFinite(value) && value >= 0;
  const counts = record(value);
  if (!counts || depth >= 2) return false;
  const values = Object.values(counts);
  return values.length > 0 && values.every(count => isNumericUsageValue(count, depth + 1));
}

export function conversationRedactKey(key: string, value?: unknown): boolean {
  return CONVERSATION_USAGE_TOKEN_KEYS.test(key)
    ? value !== undefined && !isNumericUsageValue(value)
    : CONVERSATION_REDACT_KEY_PATTERN.test(key);
}

/**
 * FNV-1a 32-bit hex. Must match overlay `publicToolCallId` and the archive
 * reader: a truncated id still has to be unique so live overlay and history
 * pairing keep using the same key.
 */
export function fnv1aHex(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function publicConversationToolCallId(
  raw: string,
  fallback: string,
): { id: string; truncated: boolean } {
  if (raw.length === 0) return { id: fallback, truncated: true };
  const max = CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS;
  if (raw.length <= max) return { id: raw, truncated: false };
  const digest = fnv1aHex(raw);
  const keep = Math.max(1, max - digest.length - 1);
  return { id: `${raw.slice(0, keep)}-${digest}`, truncated: true };
}

export function shortenHomePath(text: string, homeDir?: string): string {
  if (!homeDir || !text.startsWith(homeDir)) return text;
  const suffix = text.slice(homeDir.length);
  return !suffix || suffix.startsWith("/") || suffix.startsWith("\\") ? "~" + suffix.replaceAll("\\", "/") : text;
}

export function normalizePendingAsyncJob(block: ToolResultBlock, hasFinalResult: boolean, isLiveRunningJob: boolean): ToolResultBlock {
  const data = record(block.data), job = record(data?.async);
  if (hasFinalResult || isLiveRunningJob || job?.state !== "running") return block;
  return { ...block, data: { ...data, async: { ...job, state: "unknown" } } as JsonValue };
}


/**
 * Roles the operator conversation surface may show. Native harness traffic
 * stays hidden; explicitly displayed extension messages retain their own role.
 */
export function isComputerContinueMessage(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const message = value as { role?: unknown; customType?: unknown; attribution?: unknown; display?: unknown };
  return (
    message.role === "custom" &&
    message.customType === "studio-computer-continue" &&
    message.attribution === "user" &&
    message.display === true
  );
}
/** Same token buckets as OMP's usage row, also for archives opened without a Runtime. */
export function projectRequestUsage(value: unknown): RequestUsage | undefined {
  const message = record(value);
  const usage = record(message?.usage);
  if (!usage || typeof usage.input !== "number" || typeof usage.output !== "number") return undefined;
  const orchestration = record(usage.orchestration);
  const cost = record(usage.cost)?.total;
  const count = (n: unknown) => typeof n === "number" ? n : 0;
  const input = usage.input + count(usage.cacheWrite) + count(orchestration?.input);
  const output = usage.output + count(orchestration?.output);
  const cacheRead = count(usage.cacheRead) + count(orchestration?.cacheRead);
  if (!(input || output || cacheRead || cost || message?.duration || message?.ttft)) return undefined;
  return {
    input, output, cacheRead,
    ...(typeof cost === "number" && { cost }),
    ...(typeof message?.completedAt === "number" && { completedAt: message.completedAt }),
    final: message?.stopReason !== "toolUse",
  };
}

/** Only the human-readable transcript and reported duration cross the Live history boundary. */
export function liveCallUsage(data: unknown): LiveCallUsage | undefined {
  const row = record(data);
  if (row?.event !== "usage") return undefined;
  const seconds = record(row.usage)?.seconds;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return undefined;
  const estimate = record(row.estimate);
  const usd = estimate?.usdBudgetEquivalent, credits = estimate?.paidCreditsEquivalent;
  return {
    seconds, final: row.final === true,
    ...(typeof usd === "number" && Number.isFinite(usd) && { usdBudgetEquivalent: usd }),
    ...(typeof credits === "number" && Number.isFinite(credits) && { paidCreditsEquivalent: credits }),
  };
}

export function projectLiveNotice(
  entry: { id: string; parentId: string | null; customType?: unknown; timestamp?: unknown; data?: unknown },
  clean: (source: string, bytes: number) => { text: string },
): ConversationMessageItem | undefined {
  const data = record(entry.data);
  if (!data) return undefined;
  const base = {
    kind: "message" as const, role: "extension" as const, excludeFromContext: true,
    itemId: entry.id, parentId: entry.parentId,
    createdAt: typeof entry.timestamp === "string" ? entry.timestamp : new Date(0).toISOString(),
  };
  if (entry.customType === "live-transcript" && (data.role === "user" || data.role === "assistant")
    && typeof data.text === "string" && data.text.trim()) {
    return { ...base, liveNotice: { kind: "speech", speaker: data.role },
      content: [{ type: "text", text: clean(data.text, CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES).text }] };
  }
  const usage = entry.customType === "live-call" && liveCallUsage(data);
  if (usage) return { ...base, liveNotice: { kind: "usage", usage }, content: [{ type: "text", text: `${usage.seconds}s` }] };
  return undefined;
}

/** OMP starts its turn clock on user prompts and explicitly user-invoked custom messages. */
export function messageOrigin(value: unknown): Pick<ConversationMessageItem, "asyncNotify" | "forwardedBy" | "turnStartedAt"> {
  const message = record(value);
  if (!message) return {};
  const { customType, attribution, timestamp } = message;
  if (customType === "async-notify") return { asyncNotify: true };
  if (customType === "live-delegation") return { forwardedBy: "live" };
  const btw = customType === "btw-inject";
  const origin = btw ? { forwardedBy: "btw" as const } : {};
  if (attribution === "agent" && (message.role === "user" || btw)) {
    return { ...origin, turnStartedAt: null };
  }
  if (message.role !== "user" && !(attribution === "user" && (btw || customType === "skill-prompt" || customType === "collab-prompt"))) return origin;
  const start = typeof timestamp === "string" ? Date.parse(timestamp) : timestamp;
  return typeof start === "number" && Number.isFinite(start) ? { ...origin, turnStartedAt: start } : origin;
}

export function publicConversationRole(role: unknown, message?: unknown): ConversationRole | undefined {
  if (isExecutionMessageRole(role)) return "extension";
  if (isComputerContinueMessage(message)) return "user";
  if (role === "user" || role === "assistant" || role === "system") return role;
  if ((role === "custom" || role === "hookMessage") && message && typeof message === "object") {
    const custom = message as { display?: unknown; customType?: unknown };
    // These native records already have dedicated Studio surfaces, or carry
    // agent-to-agent context rather than an extension's operator-facing body.
    if (
      custom.display === true &&
      typeof custom.customType === "string" &&
      custom.customType !== "async-result" &&
      !custom.customType.startsWith("irc:")
    )
      return custom.customType === "advisor"
        ? "advisor"
        : custom.customType === "agy-assistant-attachments"
          ? "assistant"
          : "extension";
  }
  return undefined;
}

/**
 * Agent-injected user rows that must stay off the operator conversation
 * surface: plan-approval leftovers that kept `synthetic`, and steers injected
 * by agents (peer IRC). A steer attributed to the user is the operator's own
 * 插入纠偏 input — hiding it strands the optimistic composer bubble at the
 * bottom of the timeline, so it must render at its chronological position.
 */
export function isHarnessInjectedUserMessage(message: {
  readonly role?: unknown;
  readonly synthetic?: unknown;
  readonly steering?: unknown;
  readonly attribution?: unknown;
}): boolean {
  if (message.role !== "user") return false;
  if (message.synthetic === true) return true;
  return message.steering === true && message.attribution !== "user";
}

export function isExecutionMessageRole(role: unknown): role is "bashExecution" | "pythonExecution" {
  return role === "bashExecution" || role === "pythonExecution";
}

/** Older runtimes stream out:// replies as writes. An incomplete path is still undecided. */
export function replyWriteState(toolName: string, args: unknown): boolean | undefined {
  if (toolName !== "write") return false;
  const input = record(args);
  const target = input?.path ?? input?.file_path;
  if (typeof target !== "string") return undefined;
  const path = target.trim().toLowerCase();
  if (path.startsWith("out://")) return true;
  return "out://".startsWith(path) ? undefined : false;
}

export function isReplyWriteCall(toolName: string, args: unknown): boolean {
  return replyWriteState(toolName, args) === true;
}

interface HistoryEntry {
  readonly id: string;
  readonly type: string;
  readonly parentId: string | null;
  readonly message?: unknown;
  readonly customType?: unknown;
  readonly data?: unknown;
}

export interface NativeToolOwner {
  readonly itemId: string;
  readonly rawId: string;
  readonly executionId?: string;
  readonly call: NativeRecord;
  argumentsVerbatim?: true;
  result?: NativeRecord;
  final?: NativeRecord;
}

/** Replacing a snapshot resets its gap. Appends account only for bytes
 * actually evicted by this consumer, never the same upstream gap twice. */
export function advanceToolOutputGap(
  previous: ToolOutputGap | undefined, replacement: ToolOutputGap | undefined,
  replace: boolean, dropped: number,
): ToolOutputGap | undefined {
  const gap = replace ? replacement : previous ?? replacement;
  if (!dropped) return gap;
  return { mode: "tail", ...gap, elidedHeadBytes: (gap?.elidedHeadBytes ?? 0) + dropped };
}

export function toolOwnerKey(itemId: string, toolCallId: string): string {
  return JSON.stringify([itemId, toolCallId]);
}

export function nativeJobId(message: NativeRecord): string | undefined {
  const id = record(record(message.details)?.async)?.jobId;
  return typeof id === "string" ? id : undefined;
}

/** Index the native graph before shortening IDs. All branches contribute to
 * ambiguity detection. The caller separately selects visible branch entries. */
export function indexToolHistory(entries: readonly HistoryEntry[]) {
  const owners = new Map<string, NativeToolOwner>();
  const executions = new Map<string, NativeToolOwner>();
  const byResult = new Map<string, NativeToolOwner>();
  const parents = new Map<string, string | null>();
  const jobs = new Map<string, NativeToolOwner | null>();
  const proofs = new Set<string>();
  const finals: NativeRecord[] = [];
  for (const entry of entries) {
    parents.set(entry.id, entry.parentId);
    if (entry.type === "custom") {
      const data = record(entry.data);
      if (!data) continue;
      if (entry.customType === "job_result") finals.push(data);
      if (entry.customType === "tool_execution_start" && data.argumentsVerbatim === true &&
          typeof data.executionId === "string" && typeof data.toolCallId === "string") {
        proofs.add(toolOwnerKey(data.executionId, data.toolCallId));
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const message = record(entry.message);
    if (message?.role === "assistant" && Array.isArray(message.content)) {
      for (const value of message.content) {
        const call = record(value);
        if (call?.type !== "toolCall" || typeof call.id !== "string" || !call.id) continue;
        const owner: NativeToolOwner = { itemId: entry.id, rawId: call.id, call,
          ...(typeof call.executionId === "string" && { executionId: call.executionId }) };
        owners.set(toolOwnerKey(entry.id, call.id), owner);
        if (owner.executionId) executions.set(owner.executionId, owner);
      }
    }
    if (message?.role !== "toolResult" || typeof message.toolCallId !== "string") continue;
    const rawId = message.toolCallId;
    let owner: NativeToolOwner | undefined;
    if (typeof message.executionId === "string") owner = executions.get(message.executionId);
    else if (typeof message.messageId === "string") owner = owners.get(toolOwnerKey(message.messageId, rawId));
    else {
      // Older results are descendants of the calling message. Never walk a sibling branch.
      let parent = entry.parentId;
      for (let hops = 0; parent && hops < parents.size; hops++) {
        const candidate = owners.get(toolOwnerKey(parent, rawId));
        if (candidate?.call.type === "toolCall") {
          owner = candidate;
          break;
        }
        parent = parents.get(parent) ?? null;
      }
    }
    const jobId = nativeJobId(message);
    // A legacy transcript can start at a standalone job receipt. It has its own
    // public row, so a unique (raw call, job) may still settle that row.
    if (!owner && rawId && jobId && !message.executionId && !message.messageId) {
      owner = { itemId: entry.id, rawId, call: { name: message.toolName } };
      owners.set(toolOwnerKey(entry.id, rawId), owner);
    }
    if (!owner || owner.rawId !== rawId || owner.result) continue;
    owner.result = message;
    byResult.set(entry.id, owner);
    if (jobId) {
      const key = toolOwnerKey(rawId, jobId);
      jobs.set(key, jobs.has(key) ? null : owner);
    }
  }
  for (const owner of executions.values()) {
    if (owner.executionId && proofs.has(toolOwnerKey(owner.executionId, owner.rawId))) owner.argumentsVerbatim = true;
  }
  for (const data of finals) {
    const result = record(data.result);
    const jobId = result && nativeJobId(result);
    if (!result || !jobId || typeof data.toolCallId !== "string") continue;
    const owner = typeof data.executionId === "string" ? executions.get(data.executionId)
      : typeof data.messageId === "string" ? owners.get(toolOwnerKey(data.messageId, data.toolCallId))
        : jobs.get(toolOwnerKey(data.toolCallId, jobId));
    if (!owner?.result || owner.final || owner.rawId !== data.toolCallId || nativeJobId(owner.result) !== jobId) continue;
    if (typeof data.messageId === "string" && data.messageId !== owner.itemId) continue;
    const state = record(record(result.details)?.async)?.state;
    if (state !== "completed" && state !== "cancelled" && state !== "failed") continue;
    owner.final = { ...result, toolCallId: owner.rawId, toolName: owner.call.name,
      isError: state === "failed" || result.isError === true };
  }
  return { owners, byResult, executions };
}

function bytes(value: string): number {
  return typeof Buffer !== "undefined" ? Buffer.byteLength(value) : new TextEncoder().encode(value).byteLength;
}

function boundedString(text: string, budget: number): string {
  if (bytes(text) <= budget) return text;
  const utf8 = new TextEncoder().encode(text);
  while (budget && (utf8[budget]! & 0xc0) === 0x80) budget--;
  return new TextDecoder().decode(utf8.subarray(0, budget));
}

export function unavailableBinaryImageBlock(): ConversationContentBlock {
  return { type: "text", text: "", truncated: true, omissions: { text: { state: "unavailable", reason: "binary_image" } } };
}

export function projectUserMessageBlocks(
  content: unknown, options: { homeDir?: string; restoreModelMentions?: ((value: string) => string) | undefined } = {},
): ConversationContentBlock[] {
  const result: ConversationContentBlock[] = [];
  const append = (text: string) => result.push({
    type: "text", text: shortenHomePath(options.restoreModelMentions?.(text) ?? text, options.homeDir),
  });
  if (typeof content === "string") append(content);
  else if (Array.isArray(content)) for (const entry of content) {
    const part = record(entry);
    if (part?.type === "text" && typeof part.text === "string") append(part.text);
    else if (part?.type === "image") result.push(unavailableBinaryImageBlock());
  }
  return result;
}

/** A missing text block is a status update. An explicit empty block clears text. */
export function toolContentText(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return;
  const lines: string[] = [];
  for (const value of content) {
    const block = record(value);
    if (block?.type === "text" && typeof block.text === "string") lines.push(block.text);
  }
  return lines.length ? lines.join("\n") : undefined;
}

export function projectAdvisorContent(details: unknown, content: unknown, homeDir?: string): ConversationContentBlock[] {
  const blocks: ConversationContentBlock[] = [];
  const notes = record(details)?.notes;
  if (Array.isArray(notes)) for (const value of notes) {
    const note = record(value);
    if (typeof note?.note !== "string") continue;
    const severity = note.severity;
    blocks.push({
      type: "text", text: shortenHomePath(note.note, homeDir),
      ...(typeof note.advisor === "string" && { advisor: boundedString(shortenHomePath(note.advisor, homeDir), CONVERSATION_LIMITS.ITEM_ID_MAX_CHARS) }),
      ...((severity === "nit" || severity === "concern" || severity === "blocker") && { severity }),
    });
  }
  if (blocks.length) return blocks;
  const body = toolContentText(content);
  return body && body.replaceAll("\n", "") ? [{ type: "text", text: shortenHomePath(body, homeDir) }] : [];
}

export interface PublicJsonProjection {
  value: JsonValue | undefined;
  changed: boolean;
  sanitization?: FieldSanitizationNote;
  omission?: ContentOmission;
}

/** Clean once, before budget decisions. A local redaction is not a missing field. */
export function projectConversationJson(
  value: unknown, homeDir?: string, maxDepth: number = CONVERSATION_LIMITS.JSON_VALUE_MAX_DEPTH,
): PublicJsonProjection {
  if (value === undefined) return { value, changed: false };
  const seen = new Set<object>();
  const note: { hasRedactions?: true; unsupportedStripped?: true } = {};
  let changed = false;
  const walk = (input: unknown, depth: number): JsonValue | undefined => {
    if (depth > maxDepth) { note.unsupportedStripped = true; return null; }
    if (input === null || typeof input === "boolean") return input;
    if (typeof input === "string") {
      const text = shortenHomePath(input, homeDir);
      changed ||= text !== input;
      return text;
    }
    if (typeof input === "number") {
      if (Number.isFinite(input)) return input;
      note.unsupportedStripped = true;
      return null;
    }
    if (typeof input !== "object") { note.unsupportedStripped = true; return; }
    if (seen.has(input)) { note.unsupportedStripped = true; return null; }
    if (!Array.isArray(input) && Object.getPrototypeOf(input) !== Object.prototype && Object.getPrototypeOf(input) !== null) {
      note.unsupportedStripped = true;
      return;
    }
    seen.add(input);
    try {
      if (Array.isArray(input)) return input.map(item => walk(item, depth + 1) ?? null);
      const result: Record<string, JsonValue> = {};
      for (const [key, item] of Object.entries(input)) {
        if (key === "__proto__") { note.unsupportedStripped = true; continue; }
        if (item === undefined) { changed = true; continue; }
        if (conversationRedactKey(key, item)) {
          note.hasRedactions = true;
          result[key] = "[redacted]";
        } else {
          const projected = walk(item, depth + 1);
          if (projected !== undefined) result[key] = projected;
        }
      }
      return result;
    } finally {
      seen.delete(input);
    }
  };
  const projected = walk(value, 1);
  if (projected === undefined) return { value: undefined, changed: true, omission: { state: "unavailable", reason: "unsupported" } };
  const sanitized = !!(note.hasRedactions || note.unsupportedStripped);
  return { value: projected, changed: changed || sanitized, ...(sanitized && { sanitization: note }) };
}

/** Only typed display fields survive. In particular secret extras and embedded pixels do not. */
export function publicRichText(rich: RichText, homeDir?: string, depth = 0): RichTextPart[] {
  if (depth > 12) return [];
  const parts: RichTextPart[] = [];
  function append(value: RichText, level: number) {
    if (level > 12) return;
    if (Array.isArray(value)) {
      for (const item of value) append(item, level + 1);
      return;
    }
    const part = value as RichTextPart;
    if (typeof part === "string") {
      if (!part) return;
      const previous = parts.at(-1);
      if (typeof previous === "string") parts[parts.length - 1] = previous + part;
      else parts.push(shortenHomePath(part, homeDir));
      return;
    }
    if (!part) return;
    const { type } = part;
    switch (type) {
      case "secret": parts.push({ type, id: part.id, ...(part.n !== undefined && { n: part.n }),
        ...(part.ephemeral !== undefined && { ephemeral: part.ephemeral }), ...(part.ref !== undefined && { ref: part.ref }) }); break;
      case "image":
      case "video": parts.push({ type, n: part.n, ...(part.ref !== undefined && { ref: part.ref }),
        ...(part.dims && { dims: { w: part.dims.w, h: part.dims.h } }), ...(part.link && { link: shortenHomePath(part.link, homeDir) }) }); break;
      case "audio": parts.push({ type, n: part.n, ...(part.ref !== undefined && { ref: part.ref }),
        ...(part.duration !== undefined && { duration: part.duration }), ...(part.waveform && { waveform: part.waveform.slice(0, 32) }),
        ...(part.link && { link: shortenHomePath(part.link, homeDir) }) }); break;
      case "paste": parts.push({ type, n: part.n, ...(part.ref !== undefined && { ref: part.ref }),
        ...(part.wrapped !== undefined && { wrapped: part.wrapped }), content: publicRichText(part.content, homeDir, level + 1) }); break;
      case "model": parts.push({ type, selector: part.selector, name: part.name, ...(part.agent && { agent: part.agent }) }); break;
      case "skill": parts.push({ type, name: part.name, ...(part.path && { path: shortenHomePath(part.path, homeDir) }) }); break;
      case "mention": parts.push({ type, url: part.url, category: part.category, label: part.label,
        ...(part.fallbackLabel && { fallbackLabel: part.fallbackLabel }), ...(part.agent && { agent: part.agent }) }); break;
      case "md": parts.push({ type, data: shortenHomePath(part.data, homeDir) }); break;
    }
  }
  append(rich, depth);
  return parts;
}

type WireKind = "IMG" | "VID" | "AUD" | "ATT" | "MDL";
interface AtomLookup { resolveAtom(kind: WireKind, n: number): RichTextAtom | undefined }

export function* scanWireReferenceTokens(text: string) {
  for (const match of text.matchAll(/\$\$(IMG|VID|AUD|ATT|MDL)([1-9]\d*)\$\$/gu)) {
    const n = Number(match[2]);
    if (Number.isSafeInteger(n)) yield { kind: match[1] as WireKind, n, token: match[0], index: match.index };
  }
}

export function projectArchiveBodyAtoms(
  text: string, sessionId: string, authored: RichText | undefined, resolver: AtomLookup, homeDir?: string,
): { richText?: readonly RichTextPart[]; atomReferences?: ConversationAtomReferences } {
  if (!authored && !text.includes("$$")) return {};
  const parts: RichTextPart[] = [];
  const atomReferences: Record<string, ConversationAtomReferences[string]> = {};
  let start = 0, remaining = 16 * 1024;
  for (const { kind, n, token, index } of scanWireReferenceTokens(text)) {
    const original = resolver.resolveAtom(kind, n);
    if (!original) continue;
    const atom = publicRichText(original, homeDir)[0] as RichTextAtom | undefined;
    if (!atom) continue;
    if (!atomReferences[token]) {
      const ref = { token, sessionId, atom };
      remaining -= bytes(JSON.stringify({ [token]: ref }));
      if (remaining < 0) break;
      atomReferences[token] = ref;
    }
    if (index > start) parts.push(text.slice(start, index));
    parts.push(atom);
    start = index + token.length;
    if (parts.length > 1024) break;
  }
  if (start && start < text.length) parts.push(text.slice(start));
  const richText = publicRichText(authored ?? parts, homeDir);
  const rich = richText.some(part => typeof part !== "string") && bytes(JSON.stringify(richText)) <= 16 * 1024;
  return { ...(rich && { richText }), ...(Object.keys(atomReferences).length && { atomReferences }) };
}

/** Resolve only from the current branch, without opening any referenced path. */
export function archiveAtomResolver(entries: readonly HistoryEntry[], homeDir?: string): AtomLookup {
  const atoms = new Map<string, RichTextAtom>();
  const notices = new Map<number, NativeRecord>();
  const audioNotices = new Map<number, NativeRecord>();
  const add = (parts: readonly RichTextPart[]) => {
    for (const part of parts) {
      if (typeof part === "string") continue;
      if (part.type === "image" || part.type === "video") {
        const ref = part.ref ?? part.n;
        const path = notices.get(part.n)?.path;
        atoms.set((part.type === "image" ? "IMG" : "VID") + ref,
          { ...part, ref, ...(!part.link && typeof path === "string" && { link: path }) });
      } else if (part.type === "audio") {
        const ref = part.ref ?? part.n;
        const path = audioNotices.get(part.n)?.path;
        atoms.set("AUD" + ref, { ...part, ref, ...(!part.link && typeof path === "string" && { link: path }) });
      } else if (part.type === "paste") {
        const ref = part.ref ?? part.n;
        if (part.wrapped) atoms.set("ATT" + ref, { ...part, ref });
        add(publicRichText(part.content, homeDir));
      } else if (part.type === "model" && part.agent && /^m[1-9]\d*$/u.test(part.agent)) {
        const key = "MDL" + part.agent.slice(1);
        if (!atoms.has(key)) atoms.set(key, part);
      }
    }
  };
  for (const entry of entries) {
    if (entry.type === "custom" && entry.customType === "model_mention") {
      const data = record(entry.data);
      if (typeof data?.agent === "string" && /^m[1-9]\d*$/u.test(data.agent) && typeof data.selector === "string") {
        atoms.set("MDL" + data.agent.slice(1), { type: "model", agent: data.agent, selector: data.selector,
          name: typeof data.name === "string" ? data.name : data.selector });
      }
    }
    const message = record(entry.message);
    if (!message) continue;
    const details = record(message.details);
    if (message.role === "custom" && (message.customType === "image-attachment" || message.customType === "video-attachment")
        && typeof details?.index === "number") {
      notices.set(details.index, { ...details, video: message.customType === "video-attachment" });
    } else if (message.role === "custom" && message.customType === "audio-attachment" && typeof details?.index === "number") {
      audioNotices.set(details.index, details);
    } else if (message.role === "assistant") { notices.clear(); audioNotices.clear(); }
    else if (message.role === "user" || (message.customType === "skill-prompt" && message.attribution === "user")) {
      const authored = message.richText ?? details?.richText ?? details?.argsRichText;
      if (authored) add(publicRichText(authored as RichText, homeDir));
      let n = 0, audio = 0;
      if (Array.isArray(message.content)) for (const part of message.content) {
        const block = record(part);
        if (block?.type === "audio") {
          const notice = audioNotices.get(++audio);
          const ref = typeof notice?.ref === "number" ? notice.ref : audio;
          const path = notice?.path ?? block.sourcePath;
          const duration = block.durationSeconds ?? notice?.durationSeconds;
          if (!atoms.has("AUD" + ref)) atoms.set("AUD" + ref, { type: "audio", n: audio, ref,
            ...(typeof path === "string" && { link: shortenHomePath(path, homeDir) }),
            ...(typeof duration === "number" && { duration }) });
          continue;
        }
        if (block?.type !== "image") continue;
        const notice = notices.get(++n);
        const ref = typeof notice?.ref === "number" ? notice.ref : n;
        const key = (notice?.video ? "VID" : "IMG") + ref;
        if (!atoms.has(key)) atoms.set(key, { type: notice?.video ? "video" : "image", n, ref,
          ...(typeof notice?.path === "string" && { link: notice.path }) });
      }
      notices.clear();
      audioNotices.clear();
    }
  }
  return { resolveAtom: (kind, n) => atoms.get(kind + n) };
}

type Dimensions = { width: number; height: number };

/** Read only image headers. The decoder never opens a path or a URL. */
export function probeRasterDimensions(data: Uint8Array): Dimensions | undefined {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...data.subarray(offset, offset + length));
  const size = (width: number, height: number) => width && height ? { width, height } : undefined;
  if (data.length >= 24 && view.getUint32(0) === 0x89504e47 && ascii(12, 4) === "IHDR") {
    return size(view.getUint32(16), view.getUint32(20));
  }
  if (data.length >= 10 && /^GIF8[79]a$/u.test(ascii(0, 6))) return size(view.getUint16(6, true), view.getUint16(8, true));
  if (data.length >= 25 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const format = ascii(12, 4);
    if (format === "VP8L" && data[20] === 0x2f) {
      const flags = view.getUint32(21, true);
      return size((flags & 0x3fff) + 1, ((flags >>> 14) & 0x3fff) + 1);
    }
    if (data.length < 30) return;
    if (format === "VP8X") return size((view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
    if (format === "VP8 ") return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i < data.length && data[i] === 0xff) {
      while (data[i] === 0xff) i++;
      const tag = data[i++]!;
      if (tag === 0xda || tag === 0xd9 || i + 2 > data.length) break;
      if (tag === 1 || (tag >= 0xd0 && tag <= 0xd8)) continue;
      const length = view.getUint16(i);
      if (length < 2 || i + length > data.length) break;
      if (length >= 7 && tag >= 0xc0 && tag <= 0xcf && tag !== 0xc4 && tag !== 0xc8 && tag !== 0xcc) {
        return size(view.getUint16(i + 5), view.getUint16(i + 3));
      }
      i += length;
    }
  }
  return;
}

const TOOL_MEDIA_BYTES = 192 * 1024;
const RASTER_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

interface MediaOptions {
  toolName?: string | undefined;
  homeDir?: string;
  partial?: boolean;
  dimensions?: (data: Uint8Array) => Dimensions | undefined;
}

function newMediaSlots(options: MediaOptions) {
  const media: JsonValue[] = [];
  const images: ConversationToolImage[] = [];
  const seen = new Map<string, number>();
  let remaining = TOOL_MEDIA_BYTES, omitted = 0, frames = 0;
  const add = (block: NativeRecord) => {
    const frame = record(block.computerFrame);
    if (typeof frame?.frameId === "string" && typeof frame.sessionId === "string") {
      if (frames++ >= 50) { omitted++; return; }
      return media.push({ type: "image", mimeType: "image/png", computerFrame: {
        frameId: frame.frameId, sessionId: frame.sessionId,
        ...(typeof frame.toolCallId === "string" && { toolCallId: publicConversationToolCallId(frame.toolCallId, "").id }),
        ...(typeof frame.agentId === "string" && { agentId: frame.agentId }),
      } }) - 1;
    }
    const { mimeType, data } = block;
    if (typeof data !== "string" || !data || data.length > TOOL_MEDIA_BYTES || data.length % 4 ||
        typeof mimeType !== "string" || !RASTER_MIMES.has(mimeType) || !/^[A-Za-z0-9+/]+={0,2}$/u.test(data)) {
      omitted++;
      return;
    }
    if (seen.has(data)) return seen.get(data);
    if (images.length >= 8 || data.length > remaining) { omitted++; return; }
    const raw = Uint8Array.from(atob(data), char => char.charCodeAt(0));
    const dims = options.dimensions?.(raw) ?? probeRasterDimensions(raw);
    const image = { type: "image" as const, mimeType, data, ...(dims && { width: dims.width, height: dims.height }) };
    const cost = bytes(JSON.stringify(image));
    if (cost > remaining) { omitted++; return; }
    remaining -= cost;
    images.push(image);
    const index = media.push(image) - 1;
    seen.set(data, index);
    return index;
  };
  return { add, media, images, omitted: () => omitted };
}

export function mcpName(name: unknown) {
  return typeof name === "string" && /^mcp(?:__|$)|\./iu.test(name);
}

/** Look only along actual dispatch edges. LSP metadata also has serverName. */
export function isMcpSource(name: unknown, details: unknown, depth = 0): boolean {
  if (mcpName(name)) return true;
  const row = record(details);
  if (!row || depth > 12) return false;
  if ("mcpToolName" in row || "rawContent" in row || "structuredContent" in row) return true;
  const nested = (entry: unknown) => {
    const call = record(entry);
    return call && isMcpSource(call.tool, call.inner, depth + 1);
  };
  return !!(nested(row.xdev) || (row.inner && nested(row)) ||
    (Array.isArray(row.toolCommands) && row.toolCommands.some(nested)));
}

function canonicalJson(value: unknown): string | undefined {
  // The input is already a plain JSON tree, or an MCP value whose SDK encoder
  // may have refused a cyclic extension payload.
  try {
    return JSON.stringify(value, (_key, item) => {
      const row = record(item);
      return row ? Object.fromEntries(Object.keys(row).sort().map(key => [key, row[key]])) : item;
    });
  } catch { return; }
}

interface McpProjection {
  content: unknown;
  details: unknown;
  toolProjection: ToolProjection;
  sanitization?: FieldSanitizationNote;
}

/** Regenerate only copies with a known structured origin. Free text is not
 * searched for credential-like substrings. Unattributable spills stay closed. */
export function sanitizeMcpPublicProjection(
  toolName: string | undefined, content: unknown, details: unknown, homeDir?: string,
  addImage?: (block: NativeRecord) => number | undefined,
): McpProjection {
  if (!isMcpSource(toolName, details)) return { content, details, toolProjection: "native-v1" };
  const copies = new Map<string, JsonValue>();
  const binary = new Set<string>();
  const note: { mediaStripped?: true; hasRedactions?: true; unsupportedStripped?: true } = {};
  let clipped = false, unknownOrigin = false;
  const owners = new Set<object>();
  const remember = (raw: unknown, clean: JsonValue | undefined) => {
    const key = canonicalJson(raw);
    if (key !== undefined && clean !== undefined) copies.set(key, clean);
  };
  const stripBinary = (row: NativeRecord): NativeRecord => {
    const { type, mimeType, data } = row;
    if ((type === "image" || type === "audio") && typeof data === "string") {
      binary.add(data);
      note.mediaStripped = true;
      if (type === "image") {
        const mediaIndex = addImage?.(row);
        return { type, mimeType, ...(mediaIndex === undefined ? { omittedReason: "binary_image" } : { mediaIndex }) };
      }
      return { type, mimeType, byteLength: base64Bytes(data), stripped: true };
    }
    const resource = record(row.resource);
    if (resource && typeof resource.blob === "string") {
      const { uri, name, mimeType, blob } = resource;
      binary.add(blob);
      note.mediaStripped = true;
      return { type, resource: { uri, name, mimeType, byteLength: base64Bytes(blob), stripped: true } };
    }
    return row;
  };
  function scrub(value: unknown, depth: number): unknown {
    if (depth > 12) { note.unsupportedStripped = true; return null; }
    if (value && typeof value === "object" && owners.has(value)) { note.unsupportedStripped = true; return null; }
    if (Array.isArray(value)) {
      owners.add(value);
      const items = value.map(item => scrub(item, depth + 1));
      owners.delete(value);
      return items;
    }
    const row = record(value);
    if (!row) return value;
    owners.add(row);
    const stripped = stripBinary(row);
    const meta = record(row.meta);
    if (meta?.truncation || meta?.artifactError || record(meta?.limits)?.columnTruncated) clipped = true;
    const clean: NativeRecord = {};
    for (const [key, child] of Object.entries(stripped)) {
      if (key === "__proto__" || key === "artifactId" || key === "selectorBase" || key === "fullOutputPath") continue;
      if (key === "structuredContent") {
        const publicValue = projectConversationJson(scrub(child, depth + 1), homeDir);
        Object.assign(note, publicValue.sanitization);
        clean[key] = publicValue.value;
        remember(child, publicValue.value);
        const wrapped = record(child);
        if (wrapped && Object.keys(wrapped).length === 1) {
          const [name] = Object.keys(wrapped);
          const raw = wrapped[name!], projected = record(publicValue.value)?.[name!] as JsonValue | undefined;
          remember(raw, projected);
          if (name === "result" && Array.isArray(raw) && Array.isArray(projected)) {
            raw.forEach((item, index) => remember(item, projected[index]));
          }
        }
      } else clean[key] = scrub(child, depth + 1);
    }
    owners.delete(row);
    return clean;
  }
  const clean = scrub(details, 0);
  function regenerate(segment: string, output: boolean): string {
    const prefix = segment.match(/^\s*Error:\s*/u)?.[0] ?? "";
    const body = segment.slice(prefix.length).trim();
    if (!body) return segment;
    const fence = /^```(?:json)?\s*\n([\s\S]*)\n```$/iu.exec(body);
    const candidate = fence?.[1]?.trim() ?? body;
    let replacement = copies.get(JSON.stringify(candidate));
    if (replacement === undefined && copies.size) {
      try {
        const key = canonicalJson(JSON.parse(candidate));
        if (key) replacement = copies.get(key);
      } catch { /* non-JSON free text */ }
    }
    if (binary.has(candidate)) return "";
    if (replacement !== undefined) {
      const text = typeof replacement === "string" ? replacement : JSON.stringify(replacement, null, fence ? 2 : undefined);
      return prefix + (fence ? "```json\n" + text + "\n```" : text);
    }
    if (output && clipped) unknownOrigin = true;
    return segment;
  }
  function cleanText(text: string, output: boolean) {
    // MCP joins adjacent text blocks with a blank line. The meta wrapper adds
    // its own final notice (including the private spill URI) to the last block.
    const notice = text.match(/\r?\n\r?\n(?:\[[^\n]*\](?:\r?\n\r?\nLSP Diagnostics [\s\S]*)?|LSP Diagnostics [\s\S]*)\s*$/u)?.[0];
    const body = notice && (clipped || record(details)?.meta) ? text.slice(0, -notice.length) : text;
    const result = body.split(/\r?\n\r?\n/u).map(part => regenerate(part, output)).join("\n\n");
    return result + (body !== text && !clipped ? notice : "");
  }
  function rewrite(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(rewrite);
    const row = record(value);
    if (!row) return value;
    for (const [key, child] of Object.entries(row)) {
      if (key === "structuredContent") continue;
      if (typeof child === "string" && (key === "text" || key === "output" || key === "result")) row[key] = cleanText(child, false);
      else if (typeof child === "object") rewrite(child);
    }
    return row;
  }
  const projected = typeof content === "string" ? cleanText(content, true)
    : Array.isArray(content) ? content.flatMap(value => {
      const block = record(value);
      return block?.type === "text" && typeof block.text === "string" ? [{ type: "text", text: cleanText(block.text, true) }] : [];
    }) : content;
  if (unknownOrigin) {
    const { serverName, mcpToolName, async } = record(clean) ?? {};
    const job = record(async);
    return { toolProjection: "mcp-summary", content: [], details: {
      ...(typeof serverName === "string" && { serverName }),
      ...(typeof mcpToolName === "string" && { mcpToolName }),
      ...(job && { async: { state: job.state, jobId: job.jobId } }),
    } };
  }
  const safe = projectConversationJson(rewrite(clean), homeDir);
  Object.assign(note, safe.sanitization);
  return { content: projected, details: safe.value, toolProjection: "mcp-v1",
    ...(Object.keys(note).length && { sanitization: note }) };
}

function base64Bytes(text: string): number {
  return Math.max(0, Math.floor(text.length * 3 / 4) - (text.endsWith("==") ? 2 : text.endsWith("=") ? 1 : 0));
}

/** Use producer-supplied counts only. A legacy truncation flag carries no
 * evidence of how many bytes were dropped, or on which side. */
export function projectedOutputGap(data: unknown): ToolOutputGap | undefined {
  const truncation = record(record(record(data)?.meta)?.truncation);
  if (!truncation) return;
  const { direction, elidedBytes, totalBytes, outputBytes } = truncation;
  if (direction === "middle" && typeof elidedBytes === "number" && elidedBytes > 0) {
    return { mode: "head-tail", elidedMiddleBytes: elidedBytes };
  }
  if (direction === "tail" && typeof totalBytes === "number" && typeof outputBytes === "number" && totalBytes > outputBytes) {
    return { mode: "tail", elidedHeadBytes: totalBytes - outputBytes };
  }
  return;
}

export interface ToolMediaProjection {
  output?: string;
  data?: JsonValue;
  images?: readonly ConversationToolImage[];
  workTape?: WorkTapePatch;
  toolProjection: ToolProjection;
  sanitization?: FieldSanitizationNote;
  omission?: ContentOmission;
  truncated: boolean;
}

export function projectToolMediaCore(content: unknown, rawDetails: unknown, options: MediaOptions = {}): ToolMediaProjection {
  const slots = newMediaSlots(options);
  if (Array.isArray(content)) for (const value of content) {
    const block = record(value);
    if (block?.type === "image") slots.add(block);
  }
  const source = sanitizeMcpPublicProjection(options.toolName, content, rawDetails, options.homeDir, slots.add);
  const tape = options.partial ? workTapeUpdate(source.details) : projectWorkTape(source.details);
  const details = projectConversationJson(workTapeResultDetails(source.details, tape), options.homeDir);
  const output = toolContentText(source.content);
  const omitted = slots.omitted();
  const includeMedia = source.toolProjection !== "mcp-summary";
  const note = { ...source.sanitization, ...details.sanitization, ...(omitted && { mediaStripped: true as const }) };
  let data = details.value;
  if (includeMedia && (slots.media.length || omitted)) {
    const fields = record(data) ?? (data === undefined ? {} : { details: data });
    data = { ...fields, media: slots.media, ...(omitted && { mediaOmitted: omitted }) } as JsonValue;
  }
  return {
    toolProjection: source.toolProjection,
    ...(output !== undefined && { output: shortenHomePath(output, options.homeDir) }),
    ...(options.partial && slots.images.length && includeMedia && { images: slots.images }),
    ...(data !== undefined && { data }),
    ...(Object.keys(tape).length && { workTape: tape }),
    ...(Object.keys(note).length && { sanitization: note }),
    ...(details.omission && { omission: details.omission }),
    truncated: !!details.omission,
  };
}

function declaredPath(args: NativeRecord) {
  return args.path ?? args.file_path ?? args.transportPath;
}

export function isPlanToolName(name: string): boolean {
  return /^(?:write|propose|bash|eval|powershell|xdev)$/iu.test(name.trim());
}

export function isPlanArtifactPath(path: string): boolean {
  const normalized = path.trim().toLowerCase();
  return normalized.startsWith("local://") && normalized.endsWith("plan.md");
}

function planTitle(data: NativeRecord, args: NativeRecord) {
  for (const title of [data.title, args.title]) {
    if (typeof title === "string" && title.trim()) return title.trim();
  }
  const content = typeof args.content === "string" && args.content.trim();
  if (!content || content === "?") return;
  if (content.startsWith("{")) {
    try {
      const title = record(JSON.parse(content))?.title;
      if (typeof title === "string" && title.trim()) return title.trim();
    } catch { /* A plain text slug is also a valid proposal. */ }
  }
  if (content.length < 120 && !content.includes("\n")) return content;
}

/** One outer invocation owns one inline card. A later draft only supplies
 * subsequent submissions, never the proposal that preceded it. */
export interface ToolPlan<Body = string> {
  proposal?: { title?: string | undefined; planFilePath?: string | undefined; body?: Body | undefined };
  draft?: Body | undefined;
  draftPath?: string | undefined;
}

export function projectToolPlan(name: string, details: unknown, input: unknown, depth = 0): ToolPlan | undefined {
  if (depth > 8 || !isPlanToolName(name)) return;
  const kind = name.trim().toLowerCase();
  const data = record(details) ?? {}, args = record(input) ?? {};
  const xdev = record(data.xdev);
  if (data.mode === "help" || args.mode === "help" || xdev?.mode === "help" || data.isError === true) return;
  if (xdev && typeof xdev.tool === "string") {
    return projectToolPlan(xdev.tool, xdev.inner, xdev.args ?? args, depth + 1);
  }
  if (kind === "bash" || kind === "eval" || kind === "powershell") {
    if (!Array.isArray(data.toolCommands)) return;
    const found: ToolPlan = {};
    for (const row of data.toolCommands) {
      const call = record(row);
      if (call?.mode !== "execute" || call.exitCode !== 0 || typeof call.tool !== "string") continue;
      const step = projectToolPlan(call.tool, call.inner, call.args, depth + 1);
      if (step?.proposal) {
        const planFilePath = step.proposal.planFilePath ?? found.draftPath ?? found.proposal?.planFilePath;
        const previous = found.draftPath ?? found.proposal?.planFilePath;
        const body = step.proposal.body ?? (previous === planFilePath ? found.draft ?? found.proposal?.body : undefined);
        found.proposal = { ...step.proposal, planFilePath, ...(body && { body }) };
        delete found.draft;
        delete found.draftPath;
      }
      if (step?.draft) { found.draft = step.draft; found.draftPath = step.draftPath; }
    }
    return found.proposal || found.draft ? found : undefined;
  }
  if (kind === "write") {
    const path = declaredPath(args);
    if (typeof path !== "string") return;
    if (isPlanArtifactPath(path)) return { draftPath: path.trim(), draft: typeof args.content === "string" ? args.content : "" };
    if (!/^xd:\/\/propose\/?$/iu.test(path.trim()) || args.content === "?") return;
  } else if (kind !== "propose") return;
  const title = planTitle(data, args);
  const planFilePath = typeof data.planFilePath === "string" ? data.planFilePath.trim() : undefined;
  const body = typeof data.planContent === "string" && data.planContent;
  return { proposal: { ...(title && { title }), ...(planFilePath && { planFilePath }), ...(body && { body }) } };
}

export interface AppliedToolChange {
  readonly file: ToolChangeSummary["files"][number];
  readonly kind: "edit" | "write" | "ast_edit";
  readonly fields: NativeRecord;
  readonly args: NativeRecord;
  /** Position within this one settled snapshot only. */
  readonly dispatchIndex?: number;
}

export function diffCounts(diff: unknown) {
  let add = 0, del = 0;
  if (typeof diff === "string") {
    for (const line of diff.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++ ")) add++;
      if (line.startsWith("-") && !line.startsWith("--- ")) del++;
    }
  } else if (Array.isArray(diff)) {
    for (const row of diff) {
      if (!Array.isArray(row)) continue;
      if (row[0] === "+") add++;
      if (row[0] === "-") del++;
    }
  } else return {};
  return { add, del };
}

function fileFailure(entry: NativeRecord) {
  return entry.isError === true || !!entry.errorText || !!entry.displayErrorText;
}

function resourcePath(value: unknown) {
  return typeof value === "string" && /^[a-z][a-z0-9+.-]*:\/\//iu.test(value.trimStart());
}

function changePath(path: unknown) {
  if (typeof path !== "string" || !path || resourcePath(path) ||
      /\.(?:sqlite3?|db)[/\\]/iu.test(path) || path.includes(" → ")) return;
  return path.replaceAll("\\", "/").trim();
}

/** Shared by the file projector (lines) and the inline highlighter (tokens).
 * Keep the LCS workspace bounded even for two completely unrelated files. */
export function visitSequenceDiff(
  a: readonly string[], b: readonly string[], visit: (mark: "-" | "+" | " ", oldIndex: number, newIndex: number) => void,
): boolean {
  const width = b.length + 1, cells = (a.length + 1) * width;
  const maxSide = 512 + 1; // two 512-token lines, including the empty suffix
  if (cells > maxSide * maxSide) return false;
  const lengths = new Uint16Array(cells);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const k = i * width + j;
      lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1]! : Math.max(lengths[k + width]!, lengths[k + 1]!);
    }
  }
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    const k = i * width + j;
    if (i < a.length && j < b.length && a[i] === b[j]) visit(" ", i++, j++);
    else if (j === b.length || (i < a.length && lengths[k + width]! >= lengths[k + 1]!)) visit("-", i++, j);
    else visit("+", i, j++);
  }
  return true;
}

/** FileChanges only observes shell-native writes. Absence of a path there
 * says nothing about whether a sequence of dispatched edits was undone. */
function netDispatchChange(list: AppliedToolChange[]): AppliedToolChange | undefined {
  const first = list[0]!, last = list.at(-1)!;
  if (list.length === 1) return first;
  const { path } = last.file;
  const structural = list.some(({ file }) => file.op === "move" || file.op === "delete");
  const move = list.find(({ file }) => file.op === "move")?.file;
  const op = move && last.file.op === "update" ? "move" : structural ? last.file.op : first.file.op === "create" ? "create" : "update";
  const oldText = first.fields.oldText, newText = last.fields.newText;
  const combined = { ...last, args: {}, fields: { diffOmitted: true } };
  if (!structural && typeof oldText === "string" && typeof newText === "string") {
    if (oldText === newText) return;
    const a = oldText ? oldText.split("\n") : [], b = newText ? newText.split("\n") : [];
    let start = 0;
    while (start < a.length && start < b.length && a[start] === b[start]) start++;
    while (a.length > start && b.length > start && a.at(-1) === b.at(-1)) { a.pop(); b.pop(); }
    const diff: JsonValue[] = [];
    let add = 0, del = 0;
    const exact = visitSequenceDiff(a.slice(start), b.slice(start), (mark, i, j) => {
      if (mark === "+") add++;
      if (mark === "-") del++;
      if (diff.length < 500) diff.push([mark, start + i + 1, start + j + 1, mark === "+" ? b[start + j]! : a[start + i]!]);
    });
    if (exact) return {
      ...combined, kind: "edit", fields: { oldText, newText, diff, ...(a.length - start + add > diff.length && { diffOmitted: true }) },
      file: { path, op, add, del, ...(list.some(change => change.file.partial) && { partial: true }) },
    };
  }
  // No reliable endpoints: never report the last intermediate hunk as a net diff.
  return { ...combined, file: { path, op, ...(op === "move" && move?.sourcePath && { sourcePath: move.sourcePath }), partial: true } };
}

/** Keep the observed net change ahead of synthetic cards from the same shell.
 * Independent parent invocations are deliberately not coalesced here. */
export function appliedToolChanges(
  name: string, details: unknown, input: unknown, failed: boolean, depth = 0,
): AppliedToolChange[] {
  const data = record(details) ?? {}, args = record(input) ?? {};
  if (depth > 8 || data.touchesNoFiles === true || record(data.async)?.state === "running") return [];
  const xdev = record(data.xdev);
  if (xdev && typeof xdev.tool === "string" && xdev.mode !== "help") {
    return appliedToolChanges(xdev.tool, xdev.inner, xdev.args, failed, depth + 1);
  }
  const kind = name.toLowerCase();
  failed ||= data.isError === true;
  if (kind === "resolve" && data.action === "apply" && typeof data.sourceToolName === "string") {
    return appliedToolChanges(data.sourceToolName, data.sourceResultDetails, undefined, failed, depth + 1);
  }
  if (kind === "bash" || kind === "eval" || kind === "powershell") {
    const partial = failed || data.timedOut === true || !!data.exitCode;
    const net = new Map<string, AppliedToolChange>();
    const byPath = new Map<string, AppliedToolChange[]>();
    const collect = (rows: unknown, observed: boolean) => {
      if (!Array.isArray(rows)) return;
      for (const [dispatchIndex, row] of rows.entries()) {
        const dispatch = record(row);
        if (!dispatch || dispatch.mode !== "execute" || typeof dispatch.tool !== "string") continue;
        const changes = appliedToolChanges(dispatch.tool, dispatch.inner, dispatch.args, dispatch.exitCode !== 0, depth + 1);
        for (const change of changes) {
          const file = partial ? { ...change.file, partial: true as const } : change.file;
          if (observed) net.set(file.path, { ...change, file });
          else if (!net.has(file.path)) {
            const list = byPath.get(file.path) ?? [];
            list.push({ ...change, file, dispatchIndex });
            byPath.set(file.path, list);
          }
        }
      }
    };
    collect(data.changes, true);
    collect(data.toolCommands, false);
    const landed = [...net.values()];
    for (const list of byPath.values()) {
      const change = netDispatchChange(list);
      if (change) landed.push(change);
    }
    return landed;
  }
  const declared = declaredPath(args);
  if (kind === "ast_edit") {
    if (resourcePath(declared) || data.applied !== true || !Array.isArray(data.fileReplacements)) return [];
    return data.fileReplacements.flatMap(value => {
      const fields = record(value), path = changePath(fields?.path);
      if (!path || !fields || fileFailure(fields) || typeof fields.count !== "number" || fields.count <= 0) return [];
      return [{ kind, args, fields, file: { path, op: "update", replacements: fields.count, ...(failed && { partial: true }) } }];
    });
  }
  if (kind !== "edit" && kind !== "write") return [];
  const perFile = kind === "edit" && "perFileResults" in data;
  const rows = perFile ? (Array.isArray(data.perFileResults) ? data.perFileResults : []) : [data];
  const partial = failed || rows.some(entry => record(entry) && fileFailure(entry));
  if (!perFile && (failed || fileFailure(data) || data.errorKind)) return [];
  const changes: AppliedToolChange[] = [];
  for (const entry of rows) {
    const fields = record(entry);
    if (!fields || fileFailure(fields)) continue;
    const logical = perFile ? fields.path : declared;
    if (resourcePath(logical) || resourcePath(fields.path)) continue;
    const path = changePath(fields.move ?? fields.resolvedPath ?? fields.path ?? logical);
    const op = fields.move || fields.op === "move" ? "move" : fields.op === "delete" || (!perFile && args.op === "delete") ? "delete"
      : fields.op === "create" || kind === "write" ? "create" : "update";
    if (!path || (op !== "move" && op !== "delete" && typeof fields.oldText === "string" && fields.oldText === fields.newText)) continue;
    const text = fields.newText ?? args.content;
    const lines = typeof fields.lines === "number" ? fields.lines :
      typeof text === "string" ? (text.length ? text.split("\n").length : 0) : undefined;
    const counts = fields.diffOmitted ? {} : kind === "write" && lines !== undefined ? { add: lines, del: 0 } : diffCounts(fields.diff);
    const sourcePath = op === "move" ? changePath(fields.sourcePath ?? fields.path) : undefined;
    changes.push({ kind, args, fields, file: {
      path, op, ...(sourcePath && sourcePath !== path && { sourcePath }), ...counts, ...(partial && { partial: true }),
    } });
  }
  return changes;
}

export function extractBoundedChangesSummary(
  toolName: string, details: unknown, failed = false, args?: unknown, maxBytes = 4096,
): ToolChangeSummary | undefined {
  const data = record(details) ?? {};
  const name = toolName.toLowerCase();
  if (!["edit", "write", "ast_edit", "resolve", "reject"].includes(name) &&
      !data.toolCommands && !data.changes && !data.changesOmitted && !data.xdev) return;
  if (name === "ast_edit" && data.applied === false) return { state: "preview", files: [] };
  if (name === "reject" || (name === "resolve" && data.action !== "apply")) return { state: "empty", files: [] };
  const changes = appliedToolChanges(name, data, args, failed);
  const files: ToolChangeSummary["files"][number][] = [];
  let left = maxBytes - 96;
  let omittedFiles = typeof data.changesOmitted === "number" ? data.changesOmitted : 0;
  for (const { file } of changes) {
    const cost = bytes(JSON.stringify(file)) + 1;
    if (cost > left || files.length >= 32) { omittedFiles++; continue; }
    files.push(file);
    left -= cost;
  }
  const unknown = !files.length && !failed && !data.touchesNoFiles && !resourcePath(declaredPath(record(args) ?? {})) &&
    ((name === "edit" && !Array.isArray(data.perFileResults)) || (name === "ast_edit" && !!data.filesTouched));
  return { state: omittedFiles || unknown ? "incomplete" : files.length ? "confirmed" : "empty", files,
    ...(omittedFiles && { omittedFiles }) };
}

export function projectToolResultCore(
  message: NativeRecord, fallbackId: string, options: MediaOptions & { args?: unknown } = {},
): ToolResultBlock {
  const rawId = typeof message.toolCallId === "string" ? message.toolCallId : "";
  const id = publicConversationToolCallId(rawId, fallbackId);
  const name = typeof message.toolName === "string" ? message.toolName : options.toolName;
  const toolName = name && boundedString(shortenHomePath(name, options.homeDir), CONVERSATION_LIMITS.TOOL_NAME_MAX_CHARS);
  const media = projectToolMediaCore(message.content ?? message.output ?? message.message, message.details, { ...options, toolName });
  const isError = message.isError === true;
  const changesSummary = toolName && media.toolProjection !== "mcp-summary"
    ? extractBoundedChangesSummary(toolName, media.data, isError, options.args) : undefined;
  return {
    type: "toolResult", toolCallId: id.id, isError, toolProjection: media.toolProjection,
    ...(toolName && { toolName }), ...(media.output !== undefined && { output: media.output }),
    ...(media.data !== undefined && { data: media.data }),
    ...(media.omission && { omissions: { data: media.omission } }),
    ...(media.sanitization && { sanitizations: { data: media.sanitization } }),
    ...(changesSummary && { changesSummary }),
    ...((id.truncated || media.truncated || (name && name !== toolName)) && { truncated: true }),
  };
}

/** Invalidate replay only after a committed leaf change. A normal stop keeps the existing transcript. */
export function changedSessionBranch(kind: string, result: unknown): boolean {
  const outcome = result as { withdrawn?: unknown; cancelled?: boolean; aborted?: boolean } | undefined;
  if (kind === "core.abort") return !!outcome?.withdrawn;
  return (kind === "session.tree.navigate" || kind === "session.rewind.execute" || kind === "session.rewind.undo")
    && !outcome?.cancelled && !outcome?.aborted;
}
