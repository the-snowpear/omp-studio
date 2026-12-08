import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import "./pasteMenu.css";

export type PasteChoice = "wrapped" | "file" | "inline" | "editable" | "cancel";

export function LargePasteMenu({
  lines,
  canFile,
  secretProtected = false,
  onChoose,
}: {
  lines: number;
  canFile: boolean;
  secretProtected?: boolean;
  onChoose: (choice: PasteChoice) => void;
}) {
  const document = useSurfaceDocument();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const sectionRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const choices: { id: PasteChoice; icon: IconName; title: string; detail: string }[] = [
    { id: "wrapped", icon: "file-code", title: zh ? "作为包裹块" : "Attach as wrapped block", detail: zh ? "折叠显示，发送时使用 attachment 标签" : "Collapse to a chip and wrap in attachment tags when sent" },
    { id: "inline", icon: "file", title: zh ? "折叠为文本芯片" : "Attach as inline text", detail: zh ? "保持原文，输入框内折叠显示" : "Keep the original text in a compact chip" },
    { id: "editable", icon: "pencil", title: zh ? "插入可编辑文本" : "Insert editable text", detail: zh ? "展开到输入框，继续修改" : "Expand in the input for editing" },
    ...(canFile ? [{ id: "file" as const, icon: "folder" as const, title: zh ? "保存为会话文件" : "Save as session file", detail: zh ? "插入 local:// 引用，按需读取" : "Insert a local:// reference to read on demand" }] : []),
  ];

  useEffect(() => {
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = sectionRef.current?.querySelector<HTMLButtonElement>("button");
    first?.focus();
    return () => {
      const prior = previousFocusRef.current;
      if (prior && prior.isConnected) prior.focus();
    };
  }, [document]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      onChoose("inline");
      return;
    }
    const buttons = [...(sectionRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "Tab") {
      event.preventDefault();
      const next = current < 0 ? 0 : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (Math.max(0, current) + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  };

  return createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => onChoose("inline")}
      onKeyDown={handleKeyDown}
    >
      <section
        ref={sectionRef}
        className="modal large-paste-menu"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={event => event.stopPropagation()}
      >
        <div className="modal-head" id={titleId}>
          <Icon name="copy" extra="sm" />
          <span>{zh ? `已粘贴 ${lines} 行` : `${lines} lines pasted`}</span>
        </div>
        {secretProtected ? (
          <div className="large-paste-notice">
            <Icon name="lock" extra="xs" />
            <span>{zh ? "已检测并保护其中的秘密内容，不会写入普通会话文件。" : "Secrets were detected and protected; saving as a plain session file is disabled."}</span>
          </div>
        ) : null}
        <div className="large-paste-options">
          {choices.map((choice, index) => (
            <button key={choice.id} type="button" autoFocus={index === 0} onClick={() => onChoose(choice.id)}>
              <Icon name={choice.icon} extra="sm" />
              <span>
                <strong>{choice.title}</strong>
                <small>{choice.detail}</small>
              </span>
              <Icon name="arrow-r" extra="xs" />
            </button>
          ))}
        </div>
        <div className="modal-foot">
          <span className="muted tiny">{zh ? "↑↓ 选择 · Esc 折叠为文本芯片" : "↑↓ navigate · Esc attaches an inline text chip"}</span>
        </div>
      </section>
    </div>,
    document.body,
  );
}
