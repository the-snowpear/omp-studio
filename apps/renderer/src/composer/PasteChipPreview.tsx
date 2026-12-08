import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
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
  const document = useSurfaceDocument();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const preview = pastePreviewText(atom.content, zh);
  const lines = preview.length === 0 ? 0 : preview.split("\n").length;
  const wrapped = atom.wrapped === true;

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const primary = sectionRef.current?.querySelector<HTMLButtonElement>("button[data-initial-focus]");
    primary?.focus();
    return () => {
      const prior = previousFocusRef.current;
      if (prior && prior.isConnected) prior.focus();
    };
  }, [document]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const buttons = [...(sectionRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (buttons.length === 0) return;
      event.preventDefault();
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = current < 0 ? 0 : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  };

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={onClose}
      onKeyDown={handleKeyDown}
    >
      <section
        ref={sectionRef}
        className="modal paste-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
      >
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
      </section>
    </div>,
    document.body,
  );
}
