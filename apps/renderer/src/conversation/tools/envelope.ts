import type { JsonValue } from "@omp-studio/client-contract";
import {
  type ContentPart, type FieldSanitizationNote, type JobActionsView, type ToolProjection, type WorkTapeDetails, workTapeUpdate,
} from "@omp-studio/studio-protocol";
import type { OmittedField } from "../../content/blockReader";
import { type ToolStatus, type ToolView, jsonRecord, jsonString, toolSummaryOnly } from "../conversationViewModel";
import { actionsViewFromData } from "../jobActionsModel";
import { resolveToolKind, type ToolKind, xdevEnvelope, xdevToolName } from "./registry";

function xdevOutput(inner: { readonly [key: string]: JsonValue }): string | undefined {
  const result = jsonString(inner.result);
  if (result !== undefined) return result;
  const raw = inner.rawContent;
  if (!Array.isArray(raw)) return undefined;
  const text = raw
    .map((entry) => jsonString(jsonRecord(entry)?.text))
    .filter((entry): entry is string => entry !== undefined)
    .join("\n");
  return text || undefined;
}

/** Empty strings are authoritative. A running background receipt is only a
 * fallback until the first actual stream snapshot arrives. */
export function resolveToolTextOutput(tool: ToolView, hydrated?: string): string | undefined {
  if (toolSummaryOnly(tool)) return undefined;
  const running = tool.status === "running" || tool.status === "queued" ||
    jsonRecord(jsonRecord(tool.result?.data)?.async)?.state === "running";
  const output = running ? tool.output ?? hydrated ?? tool.result?.output : hydrated ?? tool.result?.output ?? tool.output;
  return output ?? xdevOutput(jsonRecord(xdevEnvelope(tool)?.inner) ?? {});
}

/** Native result fields only. Submitted arguments must not shadow applied-file or watch evidence. */
export function toolResultFields(tool: ToolView): { readonly [key: string]: JsonValue } {
  if (toolSummaryOnly(tool)) return {};
  const data = jsonRecord(tool.result?.data) ?? {};
  const inner = jsonRecord(jsonRecord(data.xdev)?.inner);
  return inner === undefined ? data : { ...data, ...inner };
}

export type ToolDeclineNotice =
  | { readonly kind: "redirect"; readonly toolName: string; readonly reason: string; readonly suggestedTool?: string }
  | { readonly kind: "user-refusal" };

/** Split native tool-policy guidance from a direct user refusal. */
export function toolDeclineNotice(tool: ToolView): ToolDeclineNotice | undefined {
  if (toolSummaryOnly(tool)) return undefined;
  const fields = toolResultFields(tool);
  const output = resolveToolTextOutput(tool) ?? jsonString(fields.error) ?? jsonString(fields.message) ?? "";
  const text = output.trim();
  const redirect = /^Tool "([^"]+)" is blocked by tool policy\.\s*\r?\nReason: ([\s\S]*)$/u.exec(text);
  if (redirect) {
    let reason = redirect[2]!.trim();
    const suggestion = /\r?\n(?:\(Suggested tool: `([^`]+)`\)|Use the `([^`]+)` tool instead\.)\s*$/u.exec(reason);
    const suggestedTool = suggestion?.[1] ?? suggestion?.[2];
    if (suggestion) reason = reason.slice(0, suggestion.index).trim();
    return { kind: "redirect", toolName: redirect[1]!, reason, ...(suggestedTool ? { suggestedTool } : {}) };
  }
  if (/^(?:Tool call rejected by user|Tool "[^"]+" is blocked by user policy\.|Denied by user)$/iu.test(text)) return { kind: "user-refusal" };
  return undefined;
}

export function toolActionsView(tool: ToolView): JobActionsView | undefined {
  const data = toolResultFields(tool);
  return actionsViewFromData(data.watch ?? data.actions);
}

/** Both the live Bridge and archive reader strip the raw trace after projecting it. */
export function toolWorkTape(data: JsonValue | undefined): WorkTapeDetails {
  const { workTapeCleared: _cleared, ...fields } = workTapeUpdate(data);
  return fields;
}

export interface NormalizedOutputMeta {
  readonly truncation?: {
    readonly direction?: "head" | "tail" | "middle";
    readonly truncatedBy?: "lines" | "bytes" | "middle";
    readonly totalLines?: number;
    readonly totalBytes?: number;
    readonly outputLines?: number;
    readonly outputBytes?: number;
    readonly maxBytes?: number;
    readonly elidedLines?: number;
    readonly elidedBytes?: number;
    readonly shownRange?: { readonly start: number; readonly end: number };
    readonly headRange?: { readonly start: number; readonly end: number };
    readonly tailRange?: { readonly start: number; readonly end: number };
    readonly artifactId?: string;
    readonly artifactElidedBytes?: number;
    readonly nextOffset?: number;
    readonly partialLine?: boolean;
  };
  readonly pagedSource?: true;
  readonly source?: { readonly type: "path" | "url" | "internal" | "report"; readonly value: string };
  readonly columnTruncated?: {
    readonly maxColumn: number;
    readonly unit?: "bytes" | "chars";
    readonly artifactId?: string;
    readonly artifactElidedBytes?: number;
    readonly lines?: { readonly first: number; readonly last: number };
    readonly selectorBase?: string;
    readonly rawByteCap?: number;
  };
  readonly outputIncomplete?: boolean;
  readonly minimized?: {
    readonly filter: string;
    readonly inputBytes?: number;
    readonly outputBytes?: number;
    readonly artifactId?: string;
  };
  readonly limits?: {
    readonly matchLimit?: { readonly reached: number; readonly suggestion?: number };
    readonly resultLimit?: { readonly reached: number; readonly suggestion?: number; readonly requested?: number };
    readonly headLimit?: { readonly reached: number; readonly suggestion?: number };
  };
  readonly diagnostics?: {
    readonly summary: string;
    readonly messages: readonly string[];
    readonly errored?: boolean;
    readonly server?: string;
    readonly unreported?: readonly string[];
  };
  readonly artifactError?: string;
}

export interface NormalizedToolEnvelope {
  readonly tool: ToolView;
  readonly kind: ToolKind;
  readonly restricted: boolean;
  readonly projection?: ToolProjection;
  readonly status: ToolStatus;
  readonly isLive: boolean;
  readonly isError: boolean;
  readonly xdevTool?: string;
  readonly args: Readonly<Record<string, JsonValue>>;
  readonly argsPreview?: ToolView["argsPreview"];
  readonly argsComplete: boolean;
  readonly result: Readonly<Record<string, JsonValue>>;
  readonly textOutput: string | undefined;
  readonly outputMeta?: NormalizedOutputMeta;
  readonly workTape?: WorkTapeDetails;
  readonly decline?: ToolDeclineNotice;
  readonly omittedFields?: readonly OmittedField[];
  readonly sanitizations?: Partial<Record<ContentPart, FieldSanitizationNote>>;
  readonly hydratedParts?: ReadonlySet<ContentPart>;
}

export type ToolRecord = Readonly<Record<string, JsonValue>>;
export interface HydratedToolOverlay {
  readonly arguments?: JsonValue;
  readonly argumentsVerbatim?: true;
  readonly output?: string;
  readonly data?: JsonValue;
}

export interface ToolBodyProps {
  readonly env: NormalizedToolEnvelope;
}

function diagnostics(value: JsonValue | undefined): NormalizedOutputMeta["diagnostics"] {
  const data = jsonRecord(value);
  const entries = Array.isArray(value) ? value : data?.messages ?? data?.diagnostics;
  const messages = Array.isArray(entries) ? entries.flatMap(entry => {
    const raw = jsonString(entry) ?? jsonString(jsonRecord(entry)?.message);
    return raw ? [raw] : [];
  }) : [];
  const summary = jsonString(data?.summary) ?? jsonString(value);
  const unreported = Array.isArray(data?.unreported) ? data.unreported.map(String) : [];
  if (!messages.length && !summary && !data?.errored && !unreported.length) return;
  const server = jsonString(data?.server);
  return { summary: summary ?? "", messages, ...(server && { server }), ...(data?.errored === true && { errored: true }),
    ...(unreported.length && { unreported }) };
}

export function parseOutputMeta(result: ToolRecord): NormalizedOutputMeta | undefined {
  const meta = jsonRecord(result.meta);
  const column = jsonRecord(jsonRecord(meta?.limits)?.columnTruncated ?? meta?.columnTruncated);
  const notes = diagnostics(result.diagnostics) ?? diagnostics(meta?.diagnostics);
  if (!meta && !notes && result.outputIncomplete !== true) return;
  const { diagnostics: _notes, ...rest } = meta ?? {};
  return {
    ...(rest as NormalizedOutputMeta),
    ...(column && { columnTruncated: column as unknown as NonNullable<NormalizedOutputMeta["columnTruncated"]> }),
    ...(notes && { diagnostics: notes }),
    ...(result.outputIncomplete === true && { outputIncomplete: true }),
  };
}

export function toolArguments(tool: ToolView): ToolRecord {
  return toolSummaryOnly(tool) ? {} : jsonRecord(xdevEnvelope(tool)?.args) ?? jsonRecord(tool.arguments) ?? {};
}

/** The base projection is shared by rows, the shell, and the adapter. A
 * restored object lives only as long as its expanded card. */
const baseEnvelopes = new WeakMap<ToolView, NormalizedToolEnvelope>();

function createEnvelope(tool: ToolView, parts?: ReadonlySet<ContentPart>): NormalizedToolEnvelope {
  const restricted = toolSummaryOnly(tool);
  const args = toolArguments(tool), result = toolResultFields(tool);
  const projection = tool.result?.toolProjection ?? tool.toolProjection;
  const kind = resolveToolKind(tool);
  const status = tool.status;
  const isLive = status === "running" || status === "queued";
  const xdevTool = xdevToolName(tool);
  const textOutput = resolveToolTextOutput(tool);
  const decline = toolDeclineNotice(tool);
  const outputMeta = parseOutputMeta(result);
  const workTape = isLive ? tool.workTape : toolWorkTape(result);
  const sanitizations = { ...tool.result?.sanitizations, ...(tool.argumentSanitization && { arguments: tool.argumentSanitization }) };
  return {
    tool, kind, status, isLive, restricted, args, result, textOutput,
    ...(status === "running" && !restricted && projection !== "mcp-v1" && tool.presentation !== "reply" &&
      !tool.result && textOutput === undefined && tool.argsPreview && { argsPreview: tool.argsPreview }),
    isError: status === "failed" || tool.result?.isError === true || result.isError === true ||
      (!isLive && kind === "bash" && typeof result.exitCode === "number" && result.exitCode !== 0),
    argsComplete: !restricted && !xdevTool && !tool.argsPreview && tool.argumentsVerbatim === true && !tool.argumentSanitization &&
      (!tool.truncated || parts?.has("arguments") === true) &&
      !tool.omittedFields?.some(field => field.location.part === "arguments"),
    ...(projection && { projection }), ...(xdevTool && { xdevTool }),
    ...(outputMeta && { outputMeta }), ...(decline && { decline }),
    ...(workTape && Object.keys(workTape).length && { workTape }),
    ...(tool.omittedFields?.length && { omittedFields: tool.omittedFields }),
    ...(Object.keys(sanitizations).length && { sanitizations }),
    ...(parts && { hydratedParts: parts }),
  };
}

export function normalizeToolEnvelope(tool: ToolView): NormalizedToolEnvelope {
  const prior = baseEnvelopes.get(tool);
  if (prior) return prior;
  const env = createEnvelope(tool);
  baseEnvelopes.set(tool, env);
  return env;
}

function mediaKey(value: JsonValue) {
  const image = jsonRecord(value);
  const ref = jsonRecord(image?.computerFrame);
  return ref ? JSON.stringify([ref.sessionId, ref.agentId, ref.frameId])
    : image?.digest ? JSON.stringify(["digest", image.digest])
    : image?.originalIndex !== undefined ? JSON.stringify(["index", image.originalIndex])
    : JSON.stringify([image?.type, image?.mimeType, image?.width, image?.height]);
}

/** Match by native frame identity, or relative ordinal within equal raster
 * metadata. Compaction can have removed references ahead of the pixels. */
export function mergeToolMedia(original: JsonValue | undefined, incoming: JsonValue): JsonValue {
  const before = jsonRecord(original), next = jsonRecord(incoming);
  if (!next || !Array.isArray(before?.media)) return incoming;
  if (!Array.isArray(next.media)) return { ...next, media: before.media };
  const groups = new Map<string, JsonValue[]>();
  for (const value of before.media) {
    const key = mediaKey(value);
    const list = groups.get(key) ?? [];
    list.push(value);
    groups.set(key, list);
  }
  const media = next.media.map(value => {
    const kept = groups.get(mediaKey(value))?.shift();
    const data = jsonRecord(kept)?.data;
    return data && jsonRecord(value) ? { ...jsonRecord(value), data } : value;
  });
  return { ...next, media };
}

export function applyHydratedOverlay(base: NormalizedToolEnvelope, overlay: HydratedToolOverlay): NormalizedToolEnvelope {
  const parts = new Set<ContentPart>();
  for (const key of ["arguments", "output", "data"] as const) if (overlay[key] !== undefined) parts.add(key);
  if (!parts.size || base.restricted) return base;
  const { omittedFields, ...tool } = base.tool;
  const remaining = omittedFields?.filter(field => !parts.has(field.location.part));
  const result = tool.result && {
    ...tool.result,
    ...(overlay.output !== undefined && { output: overlay.output }),
    ...(overlay.data !== undefined && { data: mergeToolMedia(tool.result.data, overlay.data) }),
  };
  if (result?.omissions) {
    const omissions = { ...result.omissions };
    for (const part of parts) delete omissions[part];
    if (Object.keys(omissions).length) result.omissions = omissions;
    else {
      delete result.omissions;
      delete result.truncated;
    }
  }
  return createEnvelope({
    ...tool,
    ...(result && { result }),
    ...(remaining?.length && { omittedFields: remaining }),
    ...(overlay.arguments !== undefined && { arguments: overlay.arguments, argumentsVerbatim: overlay.argumentsVerbatim }),
  }, parts);
}

const escapeSequences = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*\u0007)/gu;
export function extractErrorSummary(
  env: NormalizedToolEnvelope,
  exitLabel = (code: number) => `exit ${code}`,
): string | undefined {
  if (!env.isError || env.restricted || env.decline) return;
  const { result, textOutput, kind } = env;
  const failed = Array.isArray(result.perFileResults) ? result.perFileResults.map(jsonRecord)
    .find(file => file?.isError || file?.displayErrorText || file?.errorText) : undefined;
  const editError = jsonString(result.errorKind) ?? jsonString(failed?.displayErrorText) ?? jsonString(failed?.errorText);
  if (editError) return editError;
  const lines = (textOutput ?? "").replace(escapeSequences, "").split("\n").map(line => line.trim()).filter(Boolean);
  if (kind === "bash" && typeof result.exitCode === "number" && result.exitCode !== 0) {
    const cause = lines.findLast(line => /\b(?:error:|fail(?:ed)?\b|traceback\b)/iu.test(line)) ?? lines.at(-1);
    return [exitLabel(result.exitCode), cause].filter(Boolean).join(" · ");
  }
  return jsonString(result.error) ?? jsonString(result.message) ?? lines[0];
}
