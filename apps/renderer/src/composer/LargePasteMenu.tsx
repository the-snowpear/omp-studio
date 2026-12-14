import { useId } from "react";
import { ComposerDialog } from "./ComposerDialog";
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
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const choices: { id: PasteChoice; icon: IconName; title: string; detail: string }[] = [
    { id: "wrapped", icon: "file-code", title: zh ? "作为包裹块" : "Attach as wrapped block", detail: zh ? "折叠显示，发送时使用 attachment 标签" : "Collapse to a chip and wrap in attachment tags when sent" },
    { id: "inline", icon: "file", title: zh ? "折叠为文本芯片" : "Attach as inline text", detail: zh ? "保持原文，输入框内折叠显示" : "Keep the original text in a compact chip" },
    { id: "editable", icon: "pencil", title: zh ? "插入可编辑文本" : "Insert editable text", detail: zh ? "展开到输入框，继续修改" : "Expand in the input for editing" },
    ...(canFile ? [{ id: "file" as const, icon: "folder" as const, title: zh ? "保存为会话文件" : "Save as session file", detail: zh ? "插入 local:// 引用，按需读取" : "Insert a local:// reference to read on demand" }] : []),
  ];

  const handleKeyDown = (event: KeyboardEvent, root: HTMLElement) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const buttons = [...root.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const current = buttons.indexOf(root.ownerDocument.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (Math.max(0, current) + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return <ComposerDialog className="large-paste-menu" aria-labelledby={titleId} onDismiss={() => onChoose("inline")} onKey={handleKeyDown}>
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
      {choices.map((choice) => (
        <button key={choice.id} type="button" onClick={() => onChoose(choice.id)}>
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
  </ComposerDialog>;
}
