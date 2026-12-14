import { useId } from "react";
import { ComposerDialog } from "./ComposerDialog";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { pastePreviewText } from "./richTextAdapter";
import "./pasteMenu.css";

type PasteAtom = Extract<RichTextAtom, { type: "paste" }>;

export function PasteChipPreview({
  label,
  atom,
  onToggleWrapped,
  onExpand,
  onClose,
}: {
  label: string;
  atom: PasteAtom;
  onToggleWrapped: () => void;
  onExpand: () => void;
  onClose: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const preview = pastePreviewText(atom.content, zh);
  const lines = preview.length === 0 ? 0 : preview.split("\n").length;
  const wrapped = atom.wrapped === true;

  return <ComposerDialog className="paste-preview-modal" aria-labelledby={titleId} onDismiss={onClose}>
    <div className="modal-head paste-preview-head" id={titleId}>
      <Icon name={wrapped ? "file-code" : "file"} extra="sm" />
      <span>{label}</span>
      <span className={`chip xs ${wrapped ? "purple" : "gray"}`}>
        {wrapped ? (zh ? "包裹块" : "Wrapped block") : (zh ? "折叠文本" : "Inline chip")}
      </span>
      <span className="muted tiny paste-preview-meta">
        {zh ? `${lines} 行 · ${preview.length} 字符` : `${lines} lines · ${preview.length} chars`}
      </span>
    </div>
    <pre className="paste-preview-body">{preview}</pre>
    <div className="modal-foot paste-preview-foot">
      <button type="button" className="btn outline" onClick={onToggleWrapped}>
        <Icon name={wrapped ? "file" : "file-code"} extra="xs" />
        {wrapped ? (zh ? "改为内联文本芯片" : "Switch to inline chip") : (zh ? "改为包裹块" : "Switch to wrapped block")}
      </button>
      <button type="button" className="btn outline" onClick={onExpand}>
        <Icon name="pencil" extra="xs" />
        {zh ? "展开为可编辑文本" : "Expand to editable"}
      </button>
      <button type="button" className="btn primary" data-initial-focus="" onClick={onClose}>
        {zh ? "关闭" : "Close"}
      </button>
    </div>
  </ComposerDialog>;
}
