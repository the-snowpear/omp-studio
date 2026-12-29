import {
  CONVERSATION_LIMITS, READ_BLOCK_DEFAULT_ENCODED_BYTES,
  type ContentLocation, type ContentOmission, type ContentPart, type ConversationContentBlock,
  type ConversationItem, type ConversationMessageItem, type ConversationRuntimeEvent, type DeferredContentRef, type JsonValue,
  type SessionTranscriptReadBlockInput, type SessionTranscriptReadBlockResult, type TranscriptContentCursor,
} from "./conversation.js";
import { projectToolPlan } from "./transcript-projection.js";

/** The same public bytes are budgeted in the archive reader and the live Runtime.
 * Signing is supplied by the executing service. Nothing here owns data or credentials. */
export interface ProjectionAuthority {
  reference(location: ContentLocation, text: string): DeferredContentRef;
  resolve(token: string, version: string): ContentLocation | undefined;
  digest(text: string): string;
}

export function projectionAuthority(
  source: DeferredContentRef["source"], scope: readonly (string | number)[],
  digest: (value: string) => string, sign: (value: string) => string,
  equal: (left: string, right: string) => boolean,
): ProjectionAuthority {
  const scopeKey = JSON.stringify([source, ...scope]);
  const mac = (key: string, version: string) => sign(scopeKey + "\n" + key + "\n" + version);
  return {
    digest,
    reference(location, text) {
      const key = Buffer.from(JSON.stringify(location)).toString("base64url");
      // A projection's version is portable. Its access token is authority-specific.
      const version = digest(key + "\n" + digest(text));
      return { source, ref: source + "." + key + "." + mac(key, version), version, totalBytes: Buffer.byteLength(text), part: location.part };
    },
    resolve(token, version) {
      const [kind, key, tag, extra] = token.split(".");
      if (kind !== source || !key || !tag || extra !== undefined || !equal(tag, mac(key, version))) return;
      // Only our own authenticated payloads reach the decoder.
      return JSON.parse(Buffer.from(key, "base64url").toString()) as ContentLocation;
    },
  };
}

export function transcriptEncodedBytes(value: unknown): number {
  const json = JSON.stringify(value);
  return typeof Buffer !== "undefined" ? Buffer.byteLength(json) : new TextEncoder().encode(json).byteLength;
}

/** Pixels consume a separate inline budget. The signed field contains only
 * their metadata and the recoverable frame references. */
export function withoutToolPixels(value: JsonValue | undefined): JsonValue | undefined {
  const data = objectValue(value);
  if (!data || !Array.isArray(data.media)) return value;
  const media = data.media.map(entry => {
    const image = objectValue(entry);
    if (!image || typeof image.data !== "string") return entry;
    const { data: _pixels, ...metadata } = image;
    return metadata;
  });
  return { ...data, media };
}

function partValue(block: ConversationContentBlock, part: ContentPart): JsonValue | undefined {
  if (block.type === "text" || block.type === "thinking") return block.type === part ? block.text : undefined;
  if (block.type === "toolCall") return part === "arguments" ? block.arguments : undefined;
  if (part === "output") return block.output;
  if (part === "data") return withoutToolPixels(block.data);
  return;
}

export function isPublicFieldReadable(block: ConversationContentBlock, part: ContentPart): boolean {
  const state = block.omissions?.[part]?.state;
  if (state === "unavailable" || state === "redacted" || ("toolProjection" in block && block.toolProjection === "mcp-summary")) return false;
  const value = partValue(block, part);
  return value !== undefined && (!block.sanitizations?.[part]?.hasRedactions || transcriptEncodedBytes(value) > 512);
}

export function publicField(block: ConversationContentBlock, part: ContentPart): string | undefined {
  if (!isPublicFieldReadable(block, part) || block.omissions?.[part]?.state === "deferred") return;
  const value = partValue(block, part);
  return part === "arguments" || part === "data" ? JSON.stringify(value) : value as string;
}

export function fieldEvidence(block: ConversationContentBlock, part: ContentPart) {
  return {
    ...("toolProjection" in block && block.toolProjection && { toolProjection: block.toolProjection }),
    ...(block.type === "toolCall" && part === "arguments" && block.argumentsVerbatim && { argumentsVerbatim: true as const }),
  };
}

/** Use the public tool id across live and persisted ordering. Text ordinals are absolute within the item. */
export function fieldLocation(itemId: string, block: ConversationContentBlock, blockIndex: number, part: ContentPart): ContentLocation {
  return "toolCallId" in block ? { itemId, toolCallId: block.toolCallId, part } : { itemId, blockIndex, part };
}

export function locatePublicField(item: ConversationMessageItem, location: ContentLocation) {
  if (item.itemId !== location.itemId) return;
  const index = location.blockIndex ?? item.content.findIndex(block =>
    "toolCallId" in block && block.toolCallId === location.toolCallId &&
    block.type === (location.part === "arguments" ? "toolCall" : "toolResult"));
  const block = item.content[index];
  if (!block || (location.toolCallId !== undefined && (!("toolCallId" in block) || block.toolCallId !== location.toolCallId))) return;
  const text = publicField(block, location.part);
  return text === undefined ? undefined : { location: fieldLocation(item.itemId, block, index, location.part), text, evidence: fieldEvidence(block, location.part) };
}

export function readBlockOffset(input: SessionTranscriptReadBlockInput, version: string) {
  const previous = input.relocate?.previousVersion;
  return previous !== undefined && previous !== version ? 0 : input.offset ?? 0;
}

/** Account for escaping while scanning at most one frame of UTF-8. A file-backed
 * pending projection can supply just the range beginning at dataStart. */
export function readBlockSlice(
  ref: DeferredContentRef & { readonly argumentsVerbatim?: true }, bytes: Uint8Array, input: SessionTranscriptReadBlockInput, dataStart = 0,
): SessionTranscriptReadBlockResult | undefined {
  const max = input.maxEncodedBytes ?? READ_BLOCK_DEFAULT_ENCODED_BYTES;
  const offset = readBlockOffset(input, ref.version);
  const start = offset - dataStart;
  if (offset > ref.totalBytes || start < 0 || start > bytes.length || (bytes[start]! & 0xc0) === 0x80) return;
  const restarted = input.relocate?.previousVersion !== undefined && input.relocate.previousVersion !== ref.version;
  const base = { ...ref, offset, ...(restarted && { restartedFromZero: true as const }) };
  let remaining = max - transcriptEncodedBytes({ ...base, text: "", nextOffset: ref.totalBytes, truncated: true });
  let end = start;
  while (end < bytes.length && remaining > 0) {
    const byte = bytes[end]!;
    const cost = byte === 34 || byte === 92 ? 2 : byte >= 32 ? 1
      : byte === 8 || byte === 9 || byte === 10 || byte === 12 || byte === 13 ? 2 : 6;
    if (cost > remaining) break;
    remaining -= cost;
    end++;
  }
  while (end > start && (bytes[end]! & 0xc0) === 0x80) end--;
  const nextOffset = offset + end - start, truncated = nextOffset < ref.totalBytes;
  if (truncated && nextOffset === offset) return;
  const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(start, end));
  const result = { ...base, text, truncated, ...(truncated && { nextOffset }) };
  return transcriptEncodedBytes(result) <= max ? result : undefined;
}

interface TurnEntry { kind: ConversationItem["kind"]; role?: string }
function boundary(item: TurnEntry) {
  return item.kind !== "message" || item.role === "user";
}

export function transcriptPageStart(items: readonly TurnEntry[], end: number, limit: number) {
  const start = Math.max(0, end - limit);
  if (!start || start === end || boundary(items[start]!)) return start;
  const max = limit >= CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT ? CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_MAX : limit;
  for (let i = start - 1; i >= Math.max(0, end - max); i--) if (boundary(items[i]!)) return i;
  for (let i = start + 1; i < end; i++) if (boundary(items[i]!)) return i;
  return start;
}

function prefix(value: string, budget: number): string {
  if (budget <= 0) return "";
  let end = 0;
  while (end < value.length && budget > 0) {
    const point = value.codePointAt(end)!;
    const size = point === 34 || point === 92 ? 2 : point < 32 ? 6 :
      point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    if (size > budget) break;
    budget -= size;
    end += point > 0xffff ? 2 : 1;
  }
  if (end === value.length) return value;
  const line = end ? value.lastIndexOf("\n", end - 1) + 1 : 0;
  return value.slice(0, line >= end * 0.75 ? line : end);
}

function objectValue(value: JsonValue | undefined) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, JsonValue> : undefined;
}

const SUMMARY_KEYS = ["path", "file_path", "transportPath", "title", "mode", "command", "summary", "diffStats", "exitCode", "status", "omitted", "serverName", "mcpToolName"];
const FRAME_REFERENCE_BYTES = 2048;

/** Keep stable counts even if not all references or pixel data fit. */
function mediaShell(record: Record<string, JsonValue>, shell: Record<string, JsonValue>) {
  let left = FRAME_REFERENCE_BYTES - 2;
  for (const key of ["media", "computerFrames"]) {
    const entries = record[key];
    if (!Array.isArray(entries)) continue;
    const kept: JsonValue[] = [];
    for (const entry of entries) {
      const part = objectValue(entry);
      if (typeof part?.data === "string") { kept.push(entry); continue; }
      const size = transcriptEncodedBytes(entry) + 1;
      if (size > left) continue;
      kept.push(entry);
      left -= size;
    }
    shell[key] = kept;
  }
  if (typeof record.mediaOmitted === "number") shell.mediaOmitted = record.mediaOmitted;
}

function countFrames(value: JsonValue | undefined) {
  const data = objectValue(value);
  const frames = Array.isArray(data?.computerFrames) ? data.computerFrames.length : 0;
  return frames + (Array.isArray(data?.media) ? data.media.filter(item => objectValue(item)?.computerFrame).length : 0);
}

function budgetMedia(items: readonly ConversationItem[], maxBytes: number) {
  let left = Math.min(192 * 1024, Math.floor(maxBytes / 3));
  return items.map(item => item.kind !== "message" ? item : {
    ...item, content: item.content.map((block): ConversationContentBlock => {
      if (block.type !== "toolResult") return block;
      const data = objectValue(block.data);
      if (!data) return block;
      const frameRefTotal = countFrames(data);
      let inlineCount = 0, omitted = 0;
      const media = Array.isArray(data.media) ? data.media.map(entry => {
        const image = objectValue(entry);
        if (!image || typeof image.data !== "string") return entry;
        const cost = transcriptEncodedBytes(entry);
        if (cost <= left) { left -= cost; inlineCount++; return entry; }
        omitted++;
        const { data: _pixels, ...metadata } = image;
        return metadata;
      }) : undefined;
      const omittedCount = omitted + (typeof data.mediaOmitted === "number" ? data.mediaOmitted : 0);
      if (!media && !omittedCount && !frameRefTotal) return block;
      return {
        ...block,
        ...(omitted && { data: { ...data, media: media! } }),
        mediaSummary: { inlineCount, omittedCount, totalCount: inlineCount + omittedCount + frameRefTotal, frameRefTotal },
      };
    }),
  });
}

type ToolCall = Extract<ConversationContentBlock, { type: "toolCall" }>;

function toolShell(value: JsonValue, block: ConversationContentBlock, call?: ToolCall): Record<string, JsonValue> {
  const record = objectValue(value), shell: Record<string, JsonValue> = {};
  if (record) for (const key of SUMMARY_KEYS) {
    const part = record[key];
    if (typeof part === "string") shell[key] = prefix(part, 512);
    else if (part !== undefined && transcriptEncodedBytes(part) <= 512) shell[key] = part;
  }
  if (record) {
    const job = objectValue(record.async);
    if (typeof job?.state === "string") shell.async = {
      state: job.state, ...(typeof job.jobId === "string" && { jobId: job.jobId }),
    };
    if (block.type === "toolResult" && !block.isError && block.toolProjection !== "mcp-summary") {
      const name = block.toolName ?? call?.toolName ?? "";
      const prior = block.omissions?.data?.state === "deferred" && objectValue(record.planSummary);
      const plan = prior ? undefined : projectToolPlan(name, record, call?.arguments);
      if (prior) shell.planSummary = prior;
      else if (plan?.proposal || (plan?.draft && (name !== "write" || record.xdev))) {
        const proposal = plan.proposal;
        shell.planSummary = {
          ...(proposal && { proposed: true }),
          ...(proposal?.title && { title: prefix(proposal.title, 512) }),
          ...(proposal?.planFilePath && transcriptEncodedBytes(proposal.planFilePath) <= 512 && { planFilePath: proposal.planFilePath }),
          ...(plan.draftPath && transcriptEncodedBytes(plan.draftPath) <= 512 && { draftPath: plan.draftPath }),
          ...(proposal?.body && { hasPlanContent: true }),
          ...(plan.draft && { hasDraft: true }),
        };
      }
      if (objectValue(record.xdev)?.mode === "help") shell.mode = "help";
    }
    mediaShell(record, shell);
  }
  return shell;
}

function structureVersion(item: ConversationMessageItem, index: number, authority: ProjectionAuthority) {
  return authority.digest(JSON.stringify([item.itemId, item.content.slice(0, index)]));
}
export function matchesContentCursor(item: ConversationItem | undefined, cursor: TranscriptContentCursor, authority: ProjectionAuthority): item is ConversationMessageItem {
  return item?.kind === "message" && item.itemId === cursor.itemId && cursor.blockIndex > 0 &&
    cursor.blockIndex < item.content.length && structureVersion(item, cursor.blockIndex, authority) === cursor.version;
}

interface Field {
  part: ContentPart;
  bytes: number;
  protectedBytes: number;
  omit(): ContentOmission;
  preview(aux: number, body: number): JsonValue;
}

function planFields(item: ConversationMessageItem, block: ConversationContentBlock, index: number, authority: ProjectionAuthority, call?: ToolCall): Field[] {
  const fields: Field[] = [];
  function plan(part: ContentPart, value: JsonValue | undefined, primary = false) {
    if (value === undefined) return;
    const bytes = transcriptEncodedBytes(part === "data" ? withoutToolPixels(value) : value);
    // Keeping a tiny field costs less than its recovery handle.
    if (bytes <= 512) return;
    const record = objectValue(value);
    const reply = part === "arguments" && primary && typeof record?.content === "string" ? record.content : undefined;
    const replies = part === "data" && Array.isArray(record?.replies) ? record.replies as JsonValue[] : undefined;
    const protectedBytes = reply !== undefined ? transcriptEncodedBytes(reply) : replies ? transcriptEncodedBytes(replies) : primary ? bytes : 0;
    let omission: ContentOmission | undefined;
    let previewShell: Record<string, JsonValue> | undefined;
    fields.push({
      part, bytes, protectedBytes,
      omit() {
        if (omission) return omission;
        if (block.omissions?.[part]) return block.omissions[part];
        const field = publicField(block, part);
        omission = field === undefined ? { state: "unavailable", reason: "binary_image" } : {
          state: "deferred", ref: {
            ...authority.reference(fieldLocation(item.itemId, block, index, part), field),
            ...("toolProjection" in block && block.toolProjection && { toolProjection: block.toolProjection }),
          },
        };
        return omission;
      },
      preview(aux, body) {
        const target = Math.floor(body * protectedBytes);
        if (typeof value === "string") return prefix(value, primary ? target : aux);
        previewShell ??= toolShell(value, block, call);
        const shell = { ...previewShell };
        if (reply !== undefined) shell.content = body === 1 ? reply : prefix(reply, target);
        if (replies) {
          if (body === 1) shell.replies = replies;
          else {
            const shown: string[] = [];
            let left = target;
            for (const text of replies) {
              if (typeof text !== "string" || left <= 0) break;
              const preview = prefix(text, left);
              shown.push(preview);
              left -= transcriptEncodedBytes(preview) + 1;
              if (preview.length !== text.length) break;
            }
            shell.replies = shown;
          }
        }
        // Ordinary tool payloads retain a bounded preview of public fields
        // as well as the stable path/command/summary fields.
        if (record && aux > 0) {
          let left = aux - transcriptEncodedBytes(previewShell);
          for (const [key, member] of Object.entries(record)) {
            if (left <= 16) break;
            if (Object.hasOwn(shell, key) || key === "__proto__" || key === "planSummary") continue;
            const size = transcriptEncodedBytes(key) + 2;
            if (size >= left) continue;
            const preview = typeof member === "string" ? prefix(member, left - size - 2) : member;
            const cost = size + transcriptEncodedBytes(preview);
            if (cost <= left) { shell[key] = preview; left -= cost; }
          }
        }
        return shell;
      },
    });
  }
  switch (block.type) {
    case "text": plan("text", block.text, item.role === "user" || item.role === "assistant" || item.role === "advisor"); break;
    case "thinking": plan("thinking", block.text); break;
    case "toolCall": plan("arguments", block.arguments, block.presentation === "reply"); break;
    case "toolResult": plan("output", block.output); plan("data", block.data); break;
  }
  return fields;
}

function compactBlock(block: ConversationContentBlock, fields: readonly Field[], aux: number, body: number): ConversationContentBlock {
  let result = block;
  for (const field of fields) {
    if (field.bytes - field.protectedBytes <= aux && (field.protectedBytes === 0 || body === 1)) continue;
    const value = field.preview(aux, body);
    if (result === block) result = { ...block, truncated: true, omissions: { ...block.omissions } };
    result.omissions![field.part] = field.omit();
    if (result.type === "text" || result.type === "thinking") result.text = value as string;
    else if (result.type === "toolCall") {
      result.arguments = value;
      delete result.argumentsVerbatim;
    } else if (field.part === "data") {
      result.data = value;
      if (result.mediaSummary) {
        const lost = result.mediaSummary.frameRefTotal - countFrames(value);
        if (lost > 0) result.mediaSummary = { ...result.mediaSummary, frameRefsOmitted: lost };
      }
    }
    else result.output = value as string;
  }
  return result;
}

function compactItem(item: ConversationItem, fields: readonly Field[][], aux: number, body: number) {
  if (item.kind === "resetBoundary") return item;
  if (item.kind === "compaction") {
    const { shortSummary, warning, ...header } = item;
    return { ...header, summary: prefix(item.summary, Math.floor(transcriptEncodedBytes(item.summary) * body)) || " ",
      ...(shortSummary && { shortSummary: prefix(shortSummary, aux) }), ...(warning && { warning: prefix(warning, aux) }) };
  }
  const { richText, atomReferences, branchNav, ...header } = item;
  const keepAtoms = atomReferences && transcriptEncodedBytes(atomReferences) <= 16 * 1024;
  return {
    ...header,
    ...(keepAtoms && { atomReferences }),
    ...(branchNav && transcriptEncodedBytes(branchNav) <= 16 * 1024 && { branchNav }),
    ...(body === 1 && richText && transcriptEncodedBytes(richText) <= 16 * 1024 && { richText }),
    content: item.content.map((block, index) => {
      const compact = compactBlock(block, fields[index]!, aux, body);
      if (compact.type !== "text" || (!compact.richText && !compact.atomReferences)) return compact;
      const { richText, atomReferences, ...text } = compact;
      return { ...text, ...(body === 1 && richText && transcriptEncodedBytes(richText) <= 16 * 1024 && { richText }),
        ...(atomReferences && transcriptEncodedBytes(atomReferences) <= 16 * 1024 && { atomReferences }) };
    }),
  };
}

type Frame<T> = (items: readonly ConversationItem[], trimmed: boolean) => T;

/** Fit the actual serialized page or event. Prefer whole turns, then protect
 * answer text, tool identity and pairing before dividing what is left among
 * auxiliary fields. Never issue a history cursor for a block continuation. */
export function fitTranscriptFrame<T>(
  input: readonly ConversationItem[], frame: Frame<T>, authority: ProjectionAuthority,
  firstBlock = 0, maxBytes: number = CONVERSATION_LIMITS.PAGE_MAX_BYTES,
): T | undefined {
  const fits = (value: T) => transcriptEncodedBytes(value) <= maxBytes;
  const original = input[0];
  let items = firstBlock && original?.kind === "message"
    ? [{ ...original, content: original.content.slice(firstBlock) }] : input;
  const initial = frame(items, false);
  if (fits(initial)) return initial;

  // Trim only whole older turns while the last turn fits on its own.
  let first = items.length - 1;
  while (first > 0 && !boundary(items[first]!)) first--;
  // A trailing compaction/reset marker alone is not a complete latest turn:
  // include the preceding message turn so large tool outputs are deferred
  // instead of returning a bare divider with zero messages.
  if (first > 0 && !items.slice(first).some(item => item.kind === "message")) {
    let messageIndex = first - 1;
    while (messageIndex >= 0 && items[messageIndex]!.kind !== "message") messageIndex--;
    if (messageIndex >= 0) {
      first = messageIndex;
      while (first > 0 && !boundary(items[first]!)) first--;
    }
  }
  if (first > 0) {
    let accepted = frame(items.slice(first), true);
    if (fits(accepted)) {
      while (first > 0) {
        first--;
        while (first > 0 && !boundary(items[first]!)) first--;
        const next = frame(items.slice(first), first > 0);
        if (!fits(next)) break;
        accepted = next;
      }
      return accepted;
    }
    items = items.slice(first);
  }
  let trimmed = first > 0;
  items = budgetMedia(items, maxBytes);
  let plans = items.map(item => {
    if (item.kind !== "message") return [];
    const calls = new Map<string, ToolCall>();
    for (const part of item.content) if (part.type === "toolCall") calls.set(part.toolCallId, part);
    return item.content.map((block, index) => planFields(item, block, index + firstBlock, authority,
      block.type === "toolResult" ? calls.get(block.toolCallId) : undefined));
  });
  const build = (aux: number, body: number) => frame(
    items.map((item, index) => compactItem(item, plans[index]!, aux, body)), trimmed,
  );

  let shell = build(0, 0);
  if (!fits(shell) && items.length > 1) {
    let low = 1, high = items.length;
    while (low < high) {
      const keep = Math.ceil((low + high) / 2);
      const tail = items.slice(-keep).map((item, i) => compactItem(item, plans[plans.length - keep + i]!, 0, 0));
      if (fits(frame(tail, true))) low = keep;
      else high = keep - 1;
    }
    items = items.slice(-low);
    plans = plans.slice(-low);
    trimmed = true;
    shell = build(0, 0);
  }
  const item = items[0];
  if (!fits(shell) && item?.kind === "message") {
    // The item itself is larger than the frame, even with all payloads stripped.
    // Keep a contiguous prefix. The next request reads the SAME item by ordinal.
    // Media summaries are a display projection. Continuation signatures must
    // always use the original item that the next request will reconstruct.
    const full = input.find((source): source is ConversationMessageItem => source.kind === "message" && source.itemId === item.itemId)!;
    const partial = (count: number) => ({
      ...item, content: item.content.slice(0, count),
      contentCursor: { itemId: item.itemId, blockIndex: firstBlock + count, version: structureVersion(full, firstBlock + count, authority) },
    });
    let low = 1, high = item.content.length - 1;
    while (low < high) {
      const count = Math.ceil((low + high) / 2);
      const candidate = compactItem(partial(count), plans[0]!, 0, 0);
      if (fits(frame([candidate], trimmed))) low = count;
      else high = count - 1;
    }
    items = [partial(low)];
    plans = [plans[0]!.slice(0, low)];
    shell = build(0, 0);
  }
  if (!fits(shell)) return;

  const bodyOnly = build(0, 1);
  if (!fits(bodyOnly)) {
    let best = shell, low = 0, high = 1;
    for (let step = 0; step < 14; step++) {
      const fraction = (low + high) / 2;
      const candidate = build(0, fraction);
      if (fits(candidate)) { best = candidate; low = fraction; }
      else high = fraction;
    }
    return best;
  }
  const costs = plans.flat(2).map(field => field.bytes - field.protectedBytes).filter(n => n > 0).sort((a, b) => a - b);
  let left = maxBytes - transcriptEncodedBytes(bodyOnly);
  let limit = 0;
  for (let i = 0; i < costs.length; i++) {
    limit = Math.floor(left / (costs.length - i));
    if (costs[i]! > limit) break;
    left -= costs[i]!;
  }
  if (costs.length === 0) limit = left;
  let candidate = build(limit, 1);
  if (fits(candidate)) return candidate;
  // JSON escaping, commas, optional metadata and content references are all
  // charged against the final frame, not just the original string lengths.
  let low = 0, high = limit;
  let best = bodyOnly;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    candidate = build(mid, 1);
    if (fits(candidate)) { low = mid; best = candidate; }
    else high = mid - 1;
  }
  return best;
}

type ToolUpdate = Omit<Extract<ConversationRuntimeEvent, { kind: "conversation.tool.updated" }>, "sessionId"> & { sessionId: string };

/** Bound each optional metadata domain only if the complete envelope cannot
 * fit. Ordinary frames retain every field, including pure Work Tape clears. */
export function fitUpdateMetadata<T extends ToolUpdate>(metadata: T, max: number): T {
  if (transcriptEncodedBytes(metadata) <= max) return metadata;
  // Escaping can inflate a 32 KiB preview beyond the remaining space in
  // replay. Drop only that preview, without labelling the output truncated.
  if (metadata.argsPreview) {
    const cleared = { ...metadata, argsPreview: null, metadataTruncated: true as const };
    if (transcriptEncodedBytes(cleared) <= max) return cleared;
  }
  const next = { ...metadata, metadataTruncated: true as const, truncated: true };
  const budget = Math.floor(max / 12);
  for (const key of ["replies", "images", "programChain", "evalHelpers", "waitingAgentIds"] as const) {
    const entries = next[key];
    if (!entries || transcriptEncodedBytes(entries) <= budget) continue;
    let left = budget;
    const kept: unknown[] = [];
    for (const entry of entries) {
      const size = transcriptEncodedBytes(entry) + 1;
      if (size > left) {
        if (typeof entry === "string" && left > 4) kept.push(prefix(entry, left - 4));
        break;
      }
      kept.push(entry);
      left -= size;
    }
    Object.assign(next, { [key]: kept });
  }
  for (const key of ["askPreview", "progress", "activeStep", "waitingPhase"] as const) {
    const value = next[key];
    if (value !== undefined && transcriptEncodedBytes(value) > budget) {
      if (key === "waitingPhase") Object.assign(next, { waitingPhase: prefix(String(value), budget - 2) });
      else Reflect.deleteProperty(next, key);
    }
  }
  if (next.argsPreview && transcriptEncodedBytes(next) > max) next.argsPreview = null;
  return next;
}

/** Split on UTF-8 scalar boundaries after accounting for JSON escaping, the
 * event identity, and all metadata. Only the first frame owns the metadata. */
export function toolUpdateFrames<T extends ToolUpdate>(
  update: T, maximum: number = CONVERSATION_LIMITS.PAGE_MAX_BYTES,
): T[] {
  const { output, ...rest } = update;
  const max = maximum - 1024;
  const limit = update.presentation === "reply" ? CONVERSATION_LIMITS.TEXT_BLOCK_MAX_BYTES
    : update.updateMode === "append" ? CONVERSATION_LIMITS.DELTA_MAX_BYTES : 64 * 1024;
  if ((output === undefined || output.length <= limit && Buffer.byteLength(output) <= limit) &&
      transcriptEncodedBytes(update) <= max) return [update];
  const metadata = fitUpdateMetadata(rest as T, max - 32);
  if (output === undefined || !output.length) return [{ ...metadata, ...(output === "" && { output }) }];
  const { kind, sessionId, turnId, messageId, toolCallId, jobId, presentation, toolProjection } = update;
  const next = { kind, sessionId, turnId, messageId, toolCallId, jobId, presentation, toolProjection, updateMode: "append" } as T;
  const frames: T[] = [];
  for (let start = 0; start < output.length;) {
    const base = start ? next : metadata;
    const budget = max - transcriptEncodedBytes({ ...base, output: "" });
    const cap = start ? CONVERSATION_LIMITS.DELTA_MAX_BYTES : limit;
    // prefix() is scalar-aware. Slicing by code units first can split an astral pair.
    const chunk = prefix(output.slice(start, start + cap + 2), Math.min(cap, budget));
    if (!chunk) break;
    frames.push({ ...base, output: chunk });
    start += chunk.length;
  }
  return frames;
}
