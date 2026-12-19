import type { AnnotationNote, AnnotationSource } from "@omp-studio/studio-protocol";

export type AnnotationSelection = NonNullable<AnnotationNote["selection"]>;

/** End-exclusive UTF-16 anchors stay in the original snapshot, including CRLF. */
export function annotationLines(text: string, selection: AnnotationSelection) {
  const start = text.slice(0, selection.start).split("\n").length;
  const last = Math.max(selection.start, selection.end - 1);
  const end = text.slice(0, last).split("\n").length;
  return { start, end };
}

export function annotationLocation(text: string, selection: AnnotationSelection | undefined, zh: boolean) {
  if (!selection) return zh ? "整份来源" : "Whole source";
  const { start, end } = annotationLines(text, selection);
  return zh
    ? start === end ? `第 ${start} 行` : `第 ${start}-${end} 行`
    : start === end ? `Line ${start}` : `Lines ${start}-${end}`;
}

export function annotationSourceKind(kind: AnnotationSource["kind"], zh: boolean) {
  const labels = {
    message: ["回复", "Reply"],
    quote: ["文本", "Text"],
    file: ["文件", "File"],
    diff: ["改动", "Changes"],
  };
  return labels[kind][zh ? 0 : 1]!;
}

/** Stock captions belong to the view. Keep the saved snapshot label, body and path intact. */
export const annotationCaptions = {
  answer: { kind: "message", zh: "回答", en: "Reply" },
  last: { kind: "message", zh: "最近的回答", en: "Latest reply" },
  code: { kind: "quote", zh: "代码", en: "Code" },
  cmd: { kind: "quote", zh: "命令", en: "Command" },
  link: { kind: "quote", zh: "链接", en: "Link" },
  entered: { kind: "quote", zh: "输入文本", en: "Entered text" },
  pasted: { kind: "quote", zh: "粘贴文本", en: "Pasted text" },
  diff: { kind: "diff", zh: "未提交改动", en: "Uncommitted changes" },
} as const;

export function annotationSourceTitle(source: AnnotationSource, zh: boolean) {
  if (source.path) return source.path;
  const caption = Object.values(annotationCaptions).find(entry =>
    entry.kind === source.kind && (source.label === entry.en || source.label === entry.zh));
  return caption ? caption[zh ? "zh" : "en"] : source.label;
}
