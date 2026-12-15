import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./icons";
import { useSurfaceDocument } from "./dock/SurfaceContext";
import { useI18n, type I18nContextValue } from "./i18n";
import { MOTION_MS, MOTION_SLACK_MS, motionReduced } from "./motion";

/** 提示停留时长（ms）。 */
const SHOW_MS = 2800;
/** 浮出动画（--motion-toast-out，--dur-slow）播完后再清空宿主状态。 */
const OUT_MS = MOTION_MS.slow + MOTION_SLACK_MS;
const MAX_VISIBLE_TOASTS = 3;
const DEFAULT_PLACEMENT = "top";

export interface ToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

type ToastText = string | ((t: I18nContextValue["t"], language: I18nContextValue["resolvedLanguage"]) => string);
type GlobalToastAction = { readonly label: ToastText; readonly onClick: () => void };

interface QueuedToast {
  readonly id: string;
  readonly message: ToastText;
  readonly icon: IconName;
  readonly placement: "top" | "bottom";
  readonly sticky: boolean;
  readonly variant: "default" | "capsule";
  readonly leaving: boolean;
  readonly action?: GlobalToastAction;
  readonly onDismiss?: () => void;
  readonly order: number;
}

class DocumentToastQueue {
  readonly #doc: Document;
  readonly #items = new Map<string, QueuedToast>();
  readonly #timers = new Map<string, number>();
  readonly #listeners = new Set<() => void>();
  #stackMounted = 0;
  #seq = 0;
  #snapshot: readonly QueuedToast[] = [];

  constructor(doc: Document) {
    this.#doc = doc;
  }

  #win(): Pick<Window, "setTimeout" | "clearTimeout"> {
    return this.#doc.defaultView ?? window;
  }

  #clearTimer(id: string): void {
    const timer = this.#timers.get(id);
    if (timer !== undefined) {
      this.#win().clearTimeout(timer);
      this.#timers.delete(id);
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  getSnapshot = (): readonly QueuedToast[] => this.#snapshot;

  hasGlobalStack(): boolean {
    return this.#stackMounted > 0;
  }

  mountStack(): () => void {
    this.#stackMounted += 1;
    this.#emit();
    return () => {
      this.#stackMounted = Math.max(0, this.#stackMounted - 1);
      this.#emit();
    };
  }

  upsert(item: Omit<QueuedToast, "order">): void {
    const existing = this.#items.get(item.id);
    const order = existing && existing.message === item.message ? existing.order : ++this.#seq;
    this.#items.set(item.id, { ...item, order });
    this.#emit();
  }

  remove(id: string): void {
    this.#clearTimer(id);
    if (this.#items.delete(id)) this.#emit();
  }

  pushTransient(input: {
    readonly message: ToastText;
    readonly icon?: IconName;
    readonly placement?: "top" | "bottom";
    readonly variant?: "default" | "capsule";
    readonly action?: GlobalToastAction;
    readonly durationMs?: number;
  }): void {
    const id = `global-toast:${++this.#seq}`;
    const duration = input.durationMs ?? (input.action ? 10000 : SHOW_MS);
    const entry: Omit<QueuedToast, "order"> = {
      id,
      message: input.message,
      icon: input.icon ?? "info",
      placement: input.placement ?? DEFAULT_PLACEMENT,
      sticky: false,
      variant: input.variant ?? "default",
      leaving: false,
      ...(input.action === undefined ? {} : { action: input.action }),
    };
    this.upsert(entry);
    const showTimer = this.#win().setTimeout(() => {
      this.#timers.delete(id);
      const current = this.#items.get(id);
      if (!current) return;
      const exitMs = motionReduced() ? 0 : OUT_MS;
      if (exitMs === 0) {
        this.remove(id);
        return;
      }
      this.upsert({ ...current, leaving: true });
      const exitTimer = this.#win().setTimeout(() => this.remove(id), exitMs);
      this.#timers.set(id, exitTimer);
    }, duration);
    this.#timers.set(id, showTimer);
  }

  #emit(): void {
    // Deduplicate identical messages while preserving newest order, capped at MAX_VISIBLE_TOASTS per placement.
    const ordered = [...this.#items.values()].sort((a, b) => a.order - b.order);
    const byKey = new Map<string, QueuedToast>();
    for (const item of ordered) {
      const key = typeof item.message === "string" ? `${item.placement}:${item.message}` : item.id;
      byKey.delete(key);
      byKey.set(key, item);
    }
    this.#snapshot = [...byKey.values()];
    for (const listener of this.#listeners) listener();
  }
}

const documentQueues = new WeakMap<Document, DocumentToastQueue>();

function queueFor(doc: Document): DocumentToastQueue {
  let queue = documentQueues.get(doc);
  if (!queue) {
    queue = new DocumentToastQueue(doc);
    documentQueues.set(doc, queue);
  }
  return queue;
}

/** Imperatively push a transient toast into the active document's global queue. */
export function pushGlobalToast(
  input: {
    readonly message: ToastText;
    readonly icon?: IconName;
    readonly placement?: "top" | "bottom";
    readonly variant?: "default" | "capsule";
    readonly action?: GlobalToastAction;
    readonly durationMs?: number;
  },
  doc: Document = globalThis.document,
): void {
  if (!doc) return;
  queueFor(doc).pushTransient(input);
}

function ToastItemView({ item, onActionDone }: { item: QueuedToast; onActionDone?: () => void }) {
  const { t, resolvedLanguage } = useI18n();
  const text = (value: ToastText) => typeof value === "string" ? value : value(t, resolvedLanguage);
  return (
    <div
      key={item.id}
      className={`toast${item.sticky ? " is-busy" : ""}${item.leaving ? " leaving" : ""}${item.variant === "capsule" ? " is-capsule" : ""}${item.action ? " has-action" : ""}`}
    >
      {item.sticky ? <span className="spinner" aria-hidden="true" /> : <Icon name={item.icon} extra="sm" />}
      <span>{text(item.message)}</span>
      {item.action ? (
        <button
          type="button"
          className="toast-action"
          onClick={() => {
            item.action?.onClick();
            onActionDone?.();
          }}
        >
          {text(item.action.label)}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Root stacked toast renderer — mounted once per surface document (App.tsx).
 * Collects every `<ToastHost>` and `pushGlobalToast()` on this document into
 * one non-overlapping vertical stack (max 3 per edge).
 */
export function GlobalToastStack() {
  const doc = useSurfaceDocument();
  const queue = queueFor(doc);
  useEffect(() => queue.mountStack(), [queue]);
  const items = useSyncExternalStore(queue.subscribe, queue.getSnapshot, queue.getSnapshot);

  const bottom = items.filter((item) => item.placement === "bottom").slice(-MAX_VISIBLE_TOASTS);
  const top = items.filter((item) => item.placement === "top").slice(-MAX_VISIBLE_TOASTS);

  const dismissToast = (item: QueuedToast) => {
    item.onDismiss?.();
    queue.remove(item.id);
  };

  if (bottom.length === 0 && top.length === 0) return null;
  return createPortal(
    <>
      {top.length > 0 ? (
        <div className="toast-wrap is-top" role="status" aria-live="polite">
          {top.map((item) => (
            <ToastItemView key={item.id} item={item} onActionDone={() => dismissToast(item)} />
          ))}
        </div>
      ) : null}
      {bottom.length > 0 ? (
        <div className="toast-wrap" role="status" aria-live="polite">
          {bottom.map((item) => (
            <ToastItemView key={item.id} item={item} onActionDone={() => dismissToast(item)} />
          ))}
        </div>
      ) : null}
    </>,
    doc.body,
  );
}

/**
 * 页面浮窗提示：浮入 → 停留 → 浮出，不占用页面布局空间。
 * 当应用根部挂载了 `GlobalToastStack` 时自动合入全局有序队列（避免多处 Toast 重叠）；
 * 在独立组件单测未挂载 `GlobalToastStack` 时保留自渲染降级。
 */
export function ToastHost({
  message,
  icon = "info",
  placement = DEFAULT_PLACEMENT,
  sticky = false,
  variant = "default",
  action,
  onDismiss,
}: {
  message: string | null;
  icon?: IconName;
  placement?: "top" | "bottom";
  sticky?: boolean;
  variant?: "default" | "capsule";
  action?: ToastAction | undefined;
  onDismiss: () => void;
}) {
  const id = useId();
  const [leaving, setLeaving] = useState(false);
  const doc = useSurfaceDocument();
  const queue = queueFor(doc);
  const dismissRef = useRef(onDismiss);
  dismissRef.current = onDismiss;
  const dismiss = useCallback(() => dismissRef.current(), []);
  const hasGlobalStack = useSyncExternalStore(
    queue.subscribe,
    () => queue.hasGlobalStack(),
    () => queue.hasGlobalStack(),
  );

  const hasAction = action !== undefined;
  useEffect(() => {
    if (!message) return;
    setLeaving(false);
    if (sticky) return;
    const win = doc.defaultView ?? window;
    let outTimer: number | undefined;
    const showTimer = win.setTimeout(() => {
      const exitMs = motionReduced() ? 0 : OUT_MS;
      if (exitMs === 0) {
        dismissRef.current();
        return;
      }
      setLeaving(true);
      outTimer = win.setTimeout(() => dismissRef.current(), exitMs);
    }, hasAction ? 10000 : SHOW_MS);
    return () => {
      win.clearTimeout(showTimer);
      if (outTimer !== undefined) win.clearTimeout(outTimer);
    };
  }, [doc, message, sticky, icon, hasAction]);

  useEffect(() => {
    if (!message) {
      queue.remove(id);
      return;
    }
    queue.upsert({
      id,
      message,
      icon,
      placement,
      sticky,
      variant,
      leaving,
      onDismiss: dismiss,
      ...(action === undefined ? {} : { action }),
    });
  }, [queue, id, message, icon, placement, sticky, variant, leaving, dismiss, action]);

  useEffect(() => () => queue.remove(id), [queue, id]);

  if (!message || hasGlobalStack) return null;
  return createPortal(
    <div className={`toast-wrap${placement === "top" ? " is-top" : ""}`} role="status" aria-live="polite">
      <div key={message} className={`toast${sticky ? " is-busy" : ""}${leaving ? " leaving" : ""}${variant === "capsule" ? " is-capsule" : ""}${action ? " has-action" : ""}`}>
        {sticky ? <span className="spinner" aria-hidden="true" /> : <Icon name={icon} extra="sm" />}
        <span>{message}</span>
        {action ? (
          <button type="button" className="toast-action" onClick={() => { action.onClick(); dismissRef.current(); }}>
            {action.label}
          </button>
        ) : null}
      </div>
    </div>,
    doc.body,
  );
}
