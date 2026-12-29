import { useId } from "react";
import { ComposerDialog } from "./ComposerDialog";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import type { PasteChoice, PastePrompt } from "./largePaste";
import "./pasteMenu.css";

export function LargePasteMenu({
  lines,
  canFile,
  secretProtected,
  needsProtection,
  imagePaths,
  remote,
  automatic,
  onChoose,
}: PastePrompt & {
  onChoose: (choice: PasteChoice) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const noticeId = useId();
  type Option = { id: PasteChoice; icon: IconName; title: string; detail: string };
  const inline: Option = { id: "inline", icon: "file", title: zh ? "折叠为文本芯片" : "Attach as inline text", detail: remote
    ? (zh ? "仅插入当前草稿，现在不上传" : "Keep it in the draft without uploading now")
    : (zh ? "保持原文，输入框内折叠显示" : "Keep the original text in a compact chip") };
  const file: Option = { id: "file", icon: "folder", title: remote
    ? (zh ? "上传并保存为会话文件" : "Upload and save as session file")
    : (zh ? "保存为会话文件" : "Save as session file"), detail: zh ? "插入 local:// 引用，按需读取" : "Insert a local:// reference to read on demand" };
  const editable: Option = { id: "editable", icon: "pencil", title: zh ? "插入可编辑文本" : "Insert editable text", detail: zh ? "展开到输入框，继续修改" : "Expand in the input for editing" };
  const choices: Option[] = imagePaths ? [
    editable,
    { id: "images", icon: "file", title: zh ? "发送并解析图片路径" : "Send and resolve image paths", detail: zh ? "从目标主机读取图片并插入草稿" : "Read images on the destination and attach them to the draft" },
  ] : needsProtection ? [
    { id: "inline", icon: "lock", title: zh ? "发送以保护敏感内容" : "Send for secret protection", detail: zh ? "仅在草稿中插入受保护的内容，不保存为文件" : "Insert protected content in the draft without saving a file" },
  ] : automatic ? [inline, file] : [
    { id: "wrapped", icon: "file-code", title: zh ? "作为包裹块" : "Attach as wrapped block", detail: zh ? "折叠显示，发送时使用 attachment 标签" : "Collapse to a chip and wrap in attachment tags when sent" },
    inline,
    editable,
    ...(canFile ? [file] : []),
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

  return <ComposerDialog className="large-paste-menu" aria-labelledby={titleId} aria-describedby={remote ? noticeId : undefined}
    onDismiss={() => onChoose(remote ? "cancel" : "inline")} onKey={handleKeyDown}>
    <div className="modal-head" id={titleId}>
      <Icon name="copy" extra="sm" />
      <span>{zh ? `已粘贴 ${lines} 行` : lines === 1 ? "1 line pasted" : `${lines} lines pasted`}</span>
    </div>
    {remote ? (
      <div className="large-paste-notice" id={noticeId}>
        <Icon name={needsProtection ? "lock" : "alert"} extra="xs" />
        <span>{zh ? "目标：" : "Destination: "}<bdi>{remote}</bdi><br />
          {imagePaths ? (zh ? "解析图片路径会将全部粘贴原文发送到此目标。" : "Resolving image paths sends all the pasted text to this destination.")
            : needsProtection ? (zh ? "本机检测到可能的秘密。继续会将原文发给此目标以保护敏感内容。" : "Possible secrets detected locally. Continuing sends the original text to this destination for protection.")
            : canFile ? (zh ? "保存文件会将粘贴原文发送到此目标。" : "Saving a file sends the original text to this destination.")
            : (zh ? "此会话不能保存文件。可先将文本插入草稿。" : "File saving is unavailable for this session. You can still insert text in the draft.")}
        </span>
      </div>
    ) : null}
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
      {remote ? <>
        <span className="muted tiny">{zh ? "↑↓ 选择 · Esc 取消" : "↑↓ navigate · Esc cancels"}</span>
        <button type="button" className="btn outline" data-initial-focus="" onClick={() => onChoose("cancel")}>{zh ? "取消" : "Cancel"}</button>
      </> : <span className="muted tiny">{zh ? "↑↓ 选择 · Esc 折叠为文本芯片" : "↑↓ navigate · Esc attaches an inline text chip"}</span>}
    </div>
  </ComposerDialog>;
}
