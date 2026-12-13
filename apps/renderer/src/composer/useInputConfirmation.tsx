import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { InputConfirmationMode } from "@omp-studio/studio-protocol";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import "./pasteMenu.css";

type Action = "clear" | "interrupt" | "worktree";

export function useInputConfirmation(owner: string | undefined) {
  const document = useSurfaceDocument();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const titleId = useId();
  const bodyId = useId();
  const [pending, setPending] = useState<Action>();
  const [repeat, setRepeat] = useState<{ action: Action; nonce: number }>();
  const resolve = useRef<((allowed: boolean) => void) | undefined>(undefined);
  const tap = useRef<{ action: Action; at: number } | undefined>(undefined);
  const repeatNonce = useRef(0);
  const dialogRef = useRef<HTMLElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const finish = useCallback((allowed: boolean) => {
    const complete = resolve.current;
    resolve.current = undefined;
    setPending(undefined);
    complete?.(allowed);
    const prior = previousFocusRef.current;
    previousFocusRef.current = null;
    if (!allowed && prior && prior.isConnected) prior.focus();
  }, []);

  useEffect(() => {
    tap.current = undefined;
    setRepeat(undefined);
    finish(false);
    return () => {
      resolve.current?.(false);
      resolve.current = undefined;
      previousFocusRef.current = null;
    };
  }, [owner, finish]);

  useEffect(() => {
    if (!repeat) return;
    const timer = setTimeout(() => setRepeat(undefined), 500);
    return () => clearTimeout(timer);
  }, [repeat]);

  useEffect(() => {
    if (!pending) return;
    const cancel = dialogRef.current?.querySelector<HTMLButtonElement>("button[data-initial-focus]");
    cancel?.focus();
  }, [pending]);

  const request = (action: Action, mode: InputConfirmationMode): Promise<boolean> => {
    if (resolve.current) return Promise.resolve(false);
    if (mode === "off") return Promise.resolve(true);
    if (mode === "double") {
      const previous = tap.current;
      const at = Date.now();
      if (previous?.action === action && at - previous.at < 500) {
        tap.current = undefined;
        setRepeat(undefined);
        return Promise.resolve(true);
      }
      tap.current = { action, at };
      setRepeat({ action, nonce: ++repeatNonce.current });
      return Promise.resolve(false);
    }
    previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPending(action);
    return new Promise(complete => { resolve.current = complete; });
  };

  const handleDialogKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
      return;
    }
    if (event.key === "Tab") {
      const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
      if (buttons.length === 0) return;
      event.preventDefault();
      const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const next = current < 0 ? 0 : (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }
  };

  const title = pending === "worktree" ? (zh ? "需要先准备工作树" : "Prepare the worktree first?") : pending === "clear"
    ? (zh ? "清空当前草稿？" : "Clear the current draft?")
    : (zh ? "停止当前任务？" : "Stop the current turn?");
  const body = pending === "worktree" ? (zh ? "此输入需要绑定会话。继续将创建工作树，不会发送草稿。" : "This input needs a session. Continuing creates the worktree without sending your draft.") : pending === "clear"
    ? (zh ? "将移除输入框中的文字和附件。" : "The text and attachments in the input will be removed.")
    : (zh ? "将中断主代理正在执行的任务。" : "The main agent's current turn will be interrupted.");

  const dialog = pending ? createPortal(
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => finish(false)}
      onKeyDown={handleDialogKeyDown}
    >
      <section
        ref={dialogRef}
        className="modal input-confirmation"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        onMouseDown={event => event.stopPropagation()}
      >
        <div className="modal-head" id={titleId}>
          <Icon name={pending === "worktree" ? "branch" : pending === "clear" ? "trash" : "stop"} extra="sm" />
          <span>{title}</span>
        </div>
        <div className="modal-body" id={bodyId}>{body}</div>
        <div className="modal-foot">
          <button type="button" autoFocus data-initial-focus="" className="btn outline" onClick={() => finish(false)}>
            {zh ? "取消" : "Cancel"}
          </button>
          <button type="button" className={pending === "worktree" ? "btn primary" : "btn danger"} onClick={() => finish(true)}>
            {pending === "worktree" ? (zh ? "准备工作树" : "Prepare worktree") : pending === "clear" ? (zh ? "清空草稿" : "Clear draft") : (zh ? "停止任务" : "Stop turn")}
          </button>
        </div>
      </section>
    </div>,
    document.body,
  ) : null;

  const repeatHint = repeat
    ? repeat.action === "clear"
      ? (zh ? "再次按下快捷键以清空草稿" : "Press the shortcut again to clear the draft")
      : (zh ? "再次按下 Esc 以中断任务" : "Press Esc again to interrupt the turn")
    : undefined;

  return {
    request,
    dialog,
    repeatHint,
    dismissRepeatHint: () => setRepeat(undefined),
  };
}
