import { useId, useLayoutEffect, useRef, useState } from "react";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";

interface DraftWorktreeOptionsProps {
  checked: boolean;
  keepChanges: boolean;
  disabledReason?: string | undefined;
  copyDisabledReason?: string | undefined;
  inherited?: boolean;
  onCheckedChange(value: boolean): void;
  onKeepChangesChange(value: boolean): void;
}

export function DraftWorktreeOptions({ checked, keepChanges, disabledReason, copyDisabledReason, inherited, onCheckedChange, onKeepChangesChange }: DraftWorktreeOptionsProps) {
  const zh = useI18n().resolvedLanguage === "zh";
  const doc = useSurfaceDocument();
  const id = useId();
  const [open, setOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const copy = useRef<HTMLButtonElement>(null);
  const title = zh ? "工作树选项" : "Worktree options";
  const label = zh ? "复制未提交的修改" : "Copy uncommitted changes";
  const reason = !checked ? (zh ? "请先开启新建工作树" : "Turn on Start in a new worktree first") : copyDisabledReason ?? disabledReason;
  const hint = disabledReason ?? (inherited ? (zh ? "跟随启动设置" : "Follows the startup setting") : undefined);

  useLayoutEffect(() => {
    const panel = popup.current, button = more.current;
    if (!open || !panel || !button) return;
    const win = surfaceWindow(doc);
    const row = button.parentElement!;
    const menu = row.closest<HTMLElement>('[role="menu"]') ?? row;
    panel.showPopover?.();
    const place = () => {
      const pad = 8, gap = 2;
      const { left, right } = menu.getBoundingClientRect();
      const { top } = row.getBoundingClientRect();
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const fitsRight = right + gap + width <= win.innerWidth - pad;
      const fitsLeft = left - gap - width >= pad;
      const x = fitsRight ? right + gap : fitsLeft ? left - gap - width : right - width;
      const y = fitsRight || fitsLeft ? top : top - gap - height;
      panel.style.left = `${Math.max(pad, Math.min(x, win.innerWidth - width - pad))}px`;
      panel.style.top = `${Math.max(pad, Math.min(y, win.innerHeight - height - pad))}px`;
      panel.style.transformOrigin = fitsRight ? "left top" : fitsLeft ? "right top" : "right bottom";
    };
    place();
    const observer = win.ResizeObserver && new win.ResizeObserver(place);
    observer?.observe(panel);
    observer?.observe(menu);
    observer?.observe(row);
    // The trigger may move the parent without changing its measured size.
    const movement = new win.MutationObserver(place);
    movement.observe(menu, { attributes: true, attributeFilter: ["style", "data-short"] });
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.focus({ preventScroll: true });
    };
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !button.contains(target)) setOpen(false);
    };
    win.addEventListener("resize", place);
    win.addEventListener("scroll", place, true);
    menu.addEventListener("animationend", place);
    doc.addEventListener("keydown", onEscape, true);
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("click", outside, true);
    doc.addEventListener("focusin", outside);
    return () => {
      observer?.disconnect();
      movement.disconnect();
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", place, true);
      menu.removeEventListener("animationend", place);
      doc.removeEventListener("keydown", onEscape, true);
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("click", outside, true);
      doc.removeEventListener("focusin", outside);
    };
  }, [open, doc]);
  const copyDisabled = !!reason;
  useLayoutEffect(() => {
    if (open) (copyDisabled ? popup.current : copy.current)?.focus({ preventScroll: true });
  }, [open, copyDisabled, doc]);

  return <div className="ctx-worktree-row">
    <button type="button" role="menuitemcheckbox" className="menu-item" aria-checked={checked}
      disabled={!!disabledReason} data-tip={hint} aria-description={hint} onClick={() => onCheckedChange(!checked)}>
      <Icon name="branch" />
      <span>{zh ? "在新工作树中开始" : "Start in a new worktree"}</span>
      <span className="switch" aria-hidden="true" aria-checked={checked} />
    </button>
    <button ref={more} type="button" role="menuitem" className="icon-btn" aria-haspopup="dialog" aria-expanded={open}
      aria-controls={open ? id : undefined} aria-label={title} data-tip={title} onClick={() => setOpen(value => !value)}>
      <Icon name="more" />
    </button>
    {open && <div ref={popup} id={id} popover="manual" role="dialog" tabIndex={-1} aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-note`} className="menu ctx-worktree-popup">
      <strong id={`${id}-title`}>{title}</strong>
      <div className="ctx-worktree-copy" data-tip={zh ? "原生克隆可能会带入部分被忽略的文件。" : "Native cloning may include some ignored files."}>
        <label htmlFor={`${id}-copy`}>{label}</label>
        <button ref={copy} type="button" id={`${id}-copy`} className="switch" role="switch" aria-checked={checked && keepChanges}
          aria-describedby={`${id}-note`} disabled={copyDisabled} onClick={() => onKeepChangesChange(!keepChanges)} />
      </div>
      <p id={`${id}-note`}>{reason ?? (zh ? "复制到新工作树，原工作区保持不变。" : "Copy changes to the new worktree without changing the original workspace.")}</p>
    </div>}
  </div>;
}
