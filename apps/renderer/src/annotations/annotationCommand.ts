import type { AnnotationCapture } from "@omp-studio/studio-protocol";
import { snapshotFromDoc } from "../composer/serialize";
import type { ComposerSnapshot } from "../composer/types";
import { annotationCaptions } from "./annotationText";

/** The annotation editor inserts its prepared prompt into this same draft, including the user's attachments. */
export function annotationCommand(prompt: ComposerSnapshot, lastReply: () => string | undefined, zh: boolean) {
  const language = zh ? "zh" : "en";
  const [first, ...rest] = prompt.doc.nodes;
  const arg = first?.type === "text" ? first.value.trim() : "";
  let source: AnnotationCapture | undefined;
  let focus = "";
  if (/^code-review(?:\s|$)/u.test(arg)) {
    source = { kind: "diff" };
    if (first?.type === "text") focus = first.value.trimStart().slice("code-review".length).trimStart();
  } else if (arg === "last") {
    const text = lastReply();
    if (!text) return { error: zh ? "当前对话还没有可标注的回答。" : "There is no reply to annotate in this conversation." } as const;
    source = { kind: "message", text, label: annotationCaptions.last[language] };
  } else if (arg && arg !== "session") {
    const quoted = arg.length >= 2 && (arg[0] === '"' || arg[0] === "'") && arg.at(-1) === arg[0];
    source = quoted
      ? { kind: "quote", text: arg.slice(1, -1), label: annotationCaptions.entered[language] }
      : { kind: "file", path: arg };
  }
  const draft = first?.type !== "text" ? prompt : snapshotFromDoc({
    nodes: focus ? [{ type: "text", value: focus }, ...rest] : rest,
  });
  return { source, draft, pickSession: arg === "session" };
}
