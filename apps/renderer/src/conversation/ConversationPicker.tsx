import { useMemo } from "react";
import { visit } from "unist-util-visit";
import type { AnnotationCapture } from "@omp-studio/studio-protocol";
import type { StudioClient } from "@omp-studio/client-contract";
import { annotationCaptions } from "../annotations/annotationText";
import { openBrowserLink } from "../browser/browserLinks";
import { R195Dialog } from "../client/R195Dialog";
import { parseMarkdown } from "../content/plugins/grammar";
import { useOwnerState, useSessionLifetime } from "../conversationWorkspace/SessionSurface";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { ensureSessionLocalRoot } from "../capabilities/sessionLocalRoot";
import { jsonRecord, jsonString, type TimelineRow } from "./conversationViewModel";
import { normalizeToolEnvelope } from "./tools/envelope";

type Kind = "answer" | "code" | "cmd" | "link";
type Target = { kind: Kind; value: string; messageId: string };

/** Only visible, complete answers and public tool inputs from this conversation. */
export function conversationTargets(rows: readonly TimelineRow[], only?: Kind): Target[] {
  const targets: Target[] = [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index]!;
    if (row.type !== "assistant") continue;
    const current: Target[] = [];
    for (const segment of row.segments) {
      if (segment.type === "text" && !segment.streaming && !segment.truncated && !segment.omittedFields?.length && segment.text.trim()) {
        if (!only || only === "answer") current.push({ messageId: row.itemId, kind: "answer", value: segment.text });
        if (only === "cmd" || only === "answer") continue;
        const tree = parseMarkdown(segment.text);
        const definitions = new Map<string, string>();
        visit(tree, "definition", node => { definitions.set(node.identifier, node.url); });
        visit(tree, node => {
          if (node.type === "blockquote" && !node.data?.hName) return "skip";
          if (node.type === "code" && node.value.trim()) current.push({ messageId: row.itemId, kind: "code", value: node.value });
          const url = node.type === "link" ? node.url : node.type === "linkReference" ? definitions.get(node.identifier) : undefined;
          if (url && /^https?:\/\//iu.test(url)) current.push({ messageId: row.itemId, kind: "link", value: url });
        });
      } else if (segment.type === "batch" && (!only || only === "cmd")) {
        for (const tool of segment.tools) {
          const { kind, args, argsComplete } = normalizeToolEnvelope(tool);
          if (!argsComplete || (kind !== "bash" && kind !== "eval")) continue;
          const value = kind === "bash" ? jsonString(args.command)
            : Array.isArray(args.cells) ? args.cells.map(cell => jsonString(jsonRecord(cell)?.code)).filter(Boolean).join("\n\n")
            : jsonString(args.code);
          if (value?.trim()) current.push({ messageId: row.itemId, kind: "cmd", value });
        }
      }
    }
    if (only) {
      const latest = current.findLast(item => item.kind === only);
      if (latest) return [latest];
    } else {
      targets.push(...current.reverse());
    }
  }
  return targets;
}

export function useConversationPicker({ client, sessionId, rows, canEnsureLocal, onStatus, onAnnotate }: {
  client: StudioClient; sessionId: string | undefined; rows: readonly TimelineRow[];
  canEnsureLocal: boolean; onStatus: (message: string) => void;
  onAnnotate: (source: AnnotationCapture) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const { scope, isCurrent } = useSessionLifetime();
  const [picker, setPicker] = useOwnerState<{ id: string | undefined; preview: boolean; action: "copy" | "annotate" }>(scope);
  const pick = (action: "copy" | "annotate") => setPicker({ id: sessionId, preview, action });
  const choices = useMemo(() => picker && picker.id === sessionId && picker.preview === preview
    ? conversationTargets(rows) : undefined, [picker, sessionId, preview, rows]);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      if (isCurrent()) { onStatus(zh ? "已复制" : "Copied"); setPicker(undefined); }
    } catch { if (isCurrent()) onStatus(zh ? "剪贴板不可用" : "Clipboard unavailable"); }
  };
  const run = async (ui: "conversation-copy" | "conversation-open", args = "") => {
    const arg = args.trim().toLowerCase();
    if (ui === "conversation-copy" && arg === "local") {
      if (!preview && (!sessionId || !canEnsureLocal)) return onStatus(zh ? "当前会话的本地目录不可用" : "The local folder is unavailable for this session");
      try {
        const path = await ensureSessionLocalRoot(client, sessionId!, preview);
        if (isCurrent()) await copy(path);
      } catch (cause) {
        if (isCurrent()) onStatus(hostErrorMessage(cause, zh ? "无法读取会话目录" : "Could not read the session folder"));
      }
      return;
    }
    const kind = ui === "conversation-open" || arg === "link" || arg === "url" ? "link" : arg === "code" ? "code" : arg ? "cmd" : undefined;
    if (!kind) return pick("copy");
    const targets = conversationTargets(rows, kind);
    const first = targets[0];
    if (!first) return onStatus(zh ? "已加载的对话中没有匹配的内容" : "No matching content in the loaded conversation");
    if (ui === "conversation-copy") return copy(first.value);
    if (!preview) openBrowserLink(first.value);
    else if (marks) onStatus(zh ? "演示模式下不会打开外部链接" : "Demo mode leaves external links closed");
  };
  const annotate = picker?.action === "annotate";
  const select = ({ kind, value, messageId }: Target) => {
    if (!annotate) return void copy(value);
    setPicker(undefined);
    const caption = annotationCaptions[kind];
    onAnnotate({ kind: caption.kind, label: caption[resolvedLanguage], text: value, messageId });
  };
  const title = annotate ? (zh ? "选择要标注的内容" : "Choose content to annotate")
    : (zh ? "从对话复制" : "Copy from conversation");
  const dialog = choices && <R195Dialog title={title} kicker={preview && marks ? (zh ? "演示" : "Demo") : annotate ? "/annotate" : "/copy"} onClose={() => setPicker(undefined)}>
    {!choices.length && <p className="muted">{zh ? "已加载的对话中没有可选内容。" : "Nothing to select in the loaded conversation."}</p>}
    <div className="conversation-picker-list">{choices.map((item, index) =>
      <button type="button" key={index} onClick={() => select(item)}>
        <span>{annotationCaptions[item.kind][resolvedLanguage]}</span><code>{item.value.slice(0, 360)}</code><Icon name={annotate ? "pencil" : "copy"} extra="sm" />
      </button>)}</div>
  </R195Dialog>;
  return { run, annotate: () => pick("annotate"), dialog };
}
