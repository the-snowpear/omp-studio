import type { InlineDocument } from "../../content/TranscriptContent";
import { toolLabel } from "./registry";
import { type JsonValue } from "@omp-studio/client-contract";
import { jsonRecord, jsonString } from "../conversationViewModel";
import type { NormalizedToolEnvelope, ToolRecord } from "./envelope";

export function bashCommand(args: ToolRecord) {
  return jsonString(args.command) ?? jsonString(args.cmd);
}

/** Inline images are rendered through the one media slot, never as a second
 * base64 blob in the details, copied card, or local document. */
export function publicResultData({ result, tool }: NormalizedToolEnvelope): JsonValue | undefined {
  const raw = tool.result?.data;
  if (!jsonRecord(raw)) return raw;
  const { media: _media, ...details } = result;
  return Object.keys(details).length ? details : undefined;
}

/** A receipt is often one line, even for a large diff. The document and
 * copy actions follow the body that the local row limit shortened. */
function structuredBody({ result, args, kind, isLive, hydratedParts }: NormalizedToolEnvelope): string | undefined {
  if (isLive || hydratedParts?.has("output")) return;
  if (kind === "edit" && Array.isArray(result.perFileResults)) {
    return result.perFileResults.map(file => {
      const data = jsonRecord(file);
      const body = data?.diff ?? data?.displayErrorText ?? data?.errorText;
      return [data?.move ?? data?.path, typeof body === "string" ? body : JSON.stringify(body)].filter(Boolean).join("\n");
    }).filter(Boolean).join("\n\n") || undefined;
  }
  if (kind === "write") return jsonString(args.content ?? result.preview);
  if (kind === "read") return jsonString(jsonRecord(result.displayContent)?.text ?? result.preview);
  if (kind === "propose") return jsonString(result.planContent);
  if (kind === "edit") return jsonString(result.diff);
  if (kind === "grep" || kind === "ast_grep" || kind === "ast_edit" || kind === "glob") return jsonString(result.displayContent);
}

/** Defer serialization/** Defer serialization until an explicit action. The streaming card never
 * makes another log-sized string just to populate a button. */
export function publicCardText(env: NormalizedToolEnvelope): string {
  if (env.restricted) return "";
  const body = structuredBody(env);
  if (body !== undefined) return body;
  if (env.textOutput) return env.textOutput;
  if (env.kind === "mcp" || env.projection === "mcp-v1") {
    return JSON.stringify(env.result.structuredContent ?? env.result.rawContent ?? publicResultData(env) ?? {}, null, 2);
  }
  if (env.kind === "bash") return bashCommand(env.args) ?? "";
  return JSON.stringify({ arguments: env.xdevTool ? env.args : env.tool.arguments, result: publicResultData(env) }, null, 2);
}

export function cardDocument(env: NormalizedToolEnvelope, text: string): InlineDocument {
  const { itemId, toolCallId, status } = env.tool;
  const title = toolLabel(env.tool);
  return { title, text,
    ...(title.toLowerCase() !== env.kind && { language: env.kind }),
    ...(itemId && { owner: { itemId, toolCallId, status, ...(env.projection && { projection: env.projection }) } }),
  };
}
