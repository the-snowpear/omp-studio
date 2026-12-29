import { useId, useState } from "react";
import { ComposerDialog } from "./ComposerDialog";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { flattenRichText, pastePreviewText } from "./richText";
import "./pasteMenu.css";

type PasteAtom = Extract<RichTextAtom, { type: "paste" }>;

export function PasteChipPreview({
  label,
  atom,
  onToggleWrapped,
  onExpand,
  onSave,
  remote,
  onClose,
}: {
  label: string;
  atom: PasteAtom;
  onToggleWrapped?: () => void;
  onExpand?: () => void;
  onSave?: (text: string) => Promise<boolean>;
  remote?: string | undefined;
  onClose: () => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const preview = draft ?? pastePreviewText(atom.content, zh);
  // Never flatten embedded media or protected references into an editable string.
  const editable = onSave && flattenRichText(atom.content).every(part => typeof part === "string" || part.type === "md");
  function dismiss() {
    if (saving) return;
    if (draft === undefined) onClose();
    else { setDraft(undefined); setFailed(false); }
  }
  async function save() {
    if (draft === undefined || !onSave || saving) return;
    setSaving(true);
    let ok = false;
    try { ok = await onSave(draft); } catch { ok = false; }
    if (ok) onClose();
    else { setSaving(false); setFailed(true); }
  }
  const lines = preview.length === 0 ? 0 : preview.split("\n").length;
  const wrapped = atom.wrapped === true;

  return <ComposerDialog className="paste-preview-modal" aria-labelledby={titleId} onDismiss={dismiss}>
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
    {draft !== undefined ? <>
      <textarea autoFocus className="paste-preview-body paste-preview-editor" aria-label={zh ? "粘贴内容" : "Pasted text"}
        value={draft} readOnly={saving} spellCheck={false} onChange={event => { setDraft(event.target.value); setFailed(false); }} />
      {remote && <div className="large-paste-notice">
        <Icon name="lock" extra="xs" />
        <span>{zh ? "若本机检测到可能的秘密，保存会将修改后的原文发送至 " : "If a possible secret is detected locally, saving sends the edited text for protection to "}<bdi>{remote}</bdi>{zh ? " 进行保护。" : "."}</span>
      </div>}
      {failed && <div role="alert" className="large-paste-notice">{zh ? "无法安全保存修改，原内容已保留。" : "Could not save safely. The original text was kept."}</div>}
      <div className="modal-foot paste-preview-foot">
        <button type="button" className="btn outline" onClick={dismiss} disabled={saving}>{zh ? "取消" : "Cancel"}</button>
        <button type="button" className="btn primary" onClick={() => void save()} disabled={saving || !draft.trim()}>
          {saving ? (zh ? "保存中…" : "Saving…") : (zh ? "保存修改" : "Save changes")}
        </button>
      </div>
    </> : <>
      <pre className="paste-preview-body">{preview}</pre>
      <div className="modal-foot paste-preview-foot">
        {editable && <button type="button" className="btn outline" onClick={() => setDraft(preview)}>
          <Icon name="pencil" extra="xs" />{zh ? "编辑内容" : "Edit text"}
        </button>}
        {onToggleWrapped && <button type="button" className="btn outline" onClick={onToggleWrapped}>
          <Icon name={wrapped ? "file" : "file-code"} extra="xs" />
          {wrapped ? (zh ? "改为内联文本芯片" : "Switch to inline chip") : (zh ? "改为包裹块" : "Switch to wrapped block")}
        </button>}
        {onExpand && <button type="button" className="btn outline" onClick={onExpand}>
          {zh ? "展开为可编辑文本" : "Expand to editable"}
        </button>}
        <button type="button" className="btn primary" data-initial-focus="" onClick={onClose}>
          {zh ? "关闭" : "Close"}
        </button>
      </div>
    </>}
  </ComposerDialog>;
}
