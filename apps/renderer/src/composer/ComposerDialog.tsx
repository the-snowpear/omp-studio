import { useLayoutEffect, useRef, type AriaAttributes, type MouseEventHandler, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";

type DialogProps = Pick<AriaAttributes, "aria-label" | "aria-labelledby" | "aria-describedby"> & {
  children: ReactNode;
  className: string;
  backdropClass?: string;
  role?: "dialog" | "alertdialog";
  onDismiss: () => void;
  onKey?: (event: KeyboardEvent, root: HTMLElement) => void;
  onMouseDown?: MouseEventHandler<HTMLDivElement>;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
};

const focusable = "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), [tabindex='0']";

/** Keep keyboard handling, focus and the portal in the window that owns the composer. */
export function ComposerDialog({ children, className, backdropClass = "", role = "dialog",
  onDismiss, onKey, onMouseDown, onContextMenu, ...aria }: DialogProps) {
  const document = useSurfaceDocument();
  const window = surfaceWindow(document);
  const dialog = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const root = dialog.current!;
    const focus = () => (root.querySelector<HTMLElement>("[data-initial-focus]:not(:disabled)")
      ?? root.querySelector<HTMLElement>(focusable) ?? root).focus({ preventScroll: true });
    const contain = (event: FocusEvent) => { if (!root.contains(event.target as Node)) focus(); };
    focus();
    document.addEventListener("focusin", contain);
    return () => {
      document.removeEventListener("focusin", contain);
      if (opener instanceof window.HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [document, window]);

  useLayoutEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      onKey?.(event, dialog.current!);
      if (event.defaultPrevented || (event.key !== "Tab" && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") { onDismiss(); return; }
      const items = Array.from(dialog.current!.querySelectorAll<HTMLElement>(focusable));
      if (!items.length) return;
      const index = items.indexOf(document.activeElement as HTMLElement);
      const next = (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      items[next]?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [document, window, onDismiss, onKey]);

  return createPortal(
    <div className={`modal-backdrop ${backdropClass}`} role="presentation"
      onKeyDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onPointerDown={event => event.stopPropagation()} onPointerMove={event => event.stopPropagation()}
      onPointerUp={event => event.stopPropagation()} onContextMenu={onContextMenu}
      onMouseDown={event => {
        event.stopPropagation();
        onMouseDown?.(event);
        if (!event.defaultPrevented && event.target === event.currentTarget) onDismiss();
      }}>
      <div ref={dialog} className={`modal ${className}`} role={role} aria-modal="true" tabIndex={-1} {...aria}>
        {children}
      </div>
    </div>, document.body,
  );
}
