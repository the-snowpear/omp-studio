/**
 * Custom Windows 11 caption buttons (minimize, maximize/restore, close) drawn
 * directly inside the renderer so they share one paint system with the app
 * theme, 480ms View Transition reveal, wallpapers, and floating window tints.
 *
 * When Main's Win32 N-API subclass (`win32-snap-layout.node`) is active on the
 * owning BrowserWindow, this component reports the maximize button's physical
 * client-space bounding rectangle so Windows 11 DWM returns `HTMAXBUTTON` on
 * hover and displays the native Snap Layouts flyout. Hover/active feedback and
 * clicks for the maximize button then flow back through `onWindowControlsState`.
 *
 * If the native addon is absent (e.g. an older installer receiving a hot
 * payload), `snapLayoutActive` stays `false` and the maximize button falls back
 * transparently to normal DOM hover and `onClick`.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { surfaceWindow, useSurfaceChrome, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";

interface WindowControlsSnapshot {
  readonly maximized: boolean;
  readonly focused: boolean;
  readonly snapLayoutActive: boolean;
  readonly snapButtonState: "idle" | "hover" | "active";
}

interface PhysicalRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const INITIAL_STATE: WindowControlsSnapshot = {
  maximized: false,
  focused: true,
  snapLayoutActive: false,
  snapButtonState: "idle",
};

function sameRect(a: PhysicalRect | null, b: PhysicalRect | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.left === b.left && a.top === b.top && a.right === b.right && a.bottom === b.bottom;
}

function isOccluded(doc: Document, button: HTMLElement, box: DOMRect): boolean {
  if (typeof doc.elementFromPoint !== "function") return false;
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const hit = doc.elementFromPoint(cx, cy);
  return hit !== null && hit !== button && !button.contains(hit);
}

function measurePhysicalRect(doc: Document, view: Window, button: HTMLElement): PhysicalRect | null {
  if (!button.isConnected) return null;
  const box = button.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;
  if (isOccluded(doc, button, box)) return null;
  const dpr = typeof view.devicePixelRatio === "number" && view.devicePixelRatio > 0 ? view.devicePixelRatio : 1;
  const left = Math.round(box.left * dpr);
  const top = Math.round(box.top * dpr);
  const right = Math.round(box.right * dpr);
  const bottom = Math.round(box.bottom * dpr);
  if (right <= left || bottom <= top) return null;
  return { left, top, right, bottom };
}

export function WindowCaptionButtons({
  closeLabel,
  className,
}: {
  readonly closeLabel?: string | undefined;
  readonly className?: string | undefined;
}) {
  const doc = useSurfaceDocument();
  const chrome = useSurfaceChrome();
  const { t } = useI18n();
  const enabled = chrome?.usesCustomWindowControls === true;
  const [state, setState] = useState<WindowControlsSnapshot>(INITIAL_STATE);
  const maxButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!enabled || !chrome) return undefined;
    let active = true;
    const off = chrome.onWindowControlsState?.((next) => {
      if (active) setState(next);
    });
    void chrome.getWindowControlsState?.().then((initial) => {
      if (active && initial) setState(initial);
    }).catch(() => undefined);
    return () => {
      active = false;
      off?.();
    };
  }, [enabled, chrome]);

  useLayoutEffect(() => {
    if (!enabled || !chrome?.setWindowMaximizeRect || !state.snapLayoutActive) return undefined;
    const button = maxButtonRef.current;
    if (button === null) return undefined;
    const view = surfaceWindow(doc);
    let lastSent: PhysicalRect | null | undefined = undefined;
    let frame = 0;

    const push = (): void => {
      frame = 0;
      const next = measurePhysicalRect(doc, view, button);
      if (lastSent !== undefined && sameRect(lastSent, next)) return;
      lastSent = next;
      void chrome.setWindowMaximizeRect?.(next).catch(() => undefined);
    };

    const schedule = (): void => {
      if (frame !== 0) return;
      frame = view.requestAnimationFrame(push);
    };

    push();

    const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    resizeObserver?.observe(button);
    resizeObserver?.observe(doc.documentElement);

    // Avoid `subtree: true` on doc.body so streaming text never triggers layout probes.
    // Portals (modals/menus/dialogs) attach directly to doc.body, boot splash toggles
    // `data-boot-splash` on <html>, and user clicks/keys open in-tree menus or overlays.
    const mutationObserver = typeof MutationObserver === "function" ? new MutationObserver(schedule) : null;
    if (doc.body) {
      mutationObserver?.observe(doc.body, { childList: true });
    }
    mutationObserver?.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-boot-splash"] });

    let mediaCleanup: (() => void) | undefined;
    const watchDpr = (): void => {
      mediaCleanup?.();
      mediaCleanup = undefined;
      if (typeof view.matchMedia !== "function") return;
      const query = view.matchMedia(`(resolution: ${view.devicePixelRatio || 1}dppx)`);
      const onChange = (): void => {
        schedule();
        watchDpr();
      };
      query.addEventListener?.("change", onChange);
      mediaCleanup = () => query.removeEventListener?.("change", onChange);
    };
    watchDpr();

    const titlebar = button.closest("header");
    view.addEventListener("resize", schedule);
    doc.addEventListener("pointerdown", schedule, { capture: true, passive: true });
    doc.addEventListener("click", schedule, { capture: true, passive: true });
    doc.addEventListener("keydown", schedule, { capture: true, passive: true });
    titlebar?.addEventListener("pointerenter", schedule, { passive: true });
    doc.documentElement.addEventListener("pointerenter", schedule, { passive: true });

    return () => {
      if (frame !== 0) view.cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      mediaCleanup?.();
      view.removeEventListener("resize", schedule);
      doc.removeEventListener("pointerdown", schedule, true);
      doc.removeEventListener("click", schedule, true);
      doc.removeEventListener("keydown", schedule, true);
      titlebar?.removeEventListener("pointerenter", schedule);
      doc.documentElement.removeEventListener("pointerenter", schedule);
      void chrome.setWindowMaximizeRect?.(null).catch(() => undefined);
    };
  }, [enabled, chrome, doc, state.snapLayoutActive, state.maximized]);

  if (!enabled || !chrome) return null;

  const groupLabel = t("shell.windowControls");
  const minimizeLabel = t("shell.minimize");
  const maximizeLabel = state.maximized ? t("shell.restore") : t("shell.maximize");
  const effectiveCloseLabel = closeLabel ?? t("shell.closeWindow");

  return (
    <div
      className={className ? `win-caption-controls ${className}` : "win-caption-controls"}
      data-window-focused={state.focused ? "true" : "false"}
      role="group"
      aria-label={groupLabel}
    >
      <button
        type="button"
        className="win-caption-btn win-caption-min"
        aria-label={minimizeLabel}
        onClick={() => void chrome.windowControl?.("minimize")}
      >
        <svg className="win-caption-glyph" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <line x1="0" y1="5.5" x2="10" y2="5.5" stroke="currentColor" strokeWidth="1" shapeRendering="crispEdges" />
        </svg>
      </button>
      <button
        ref={maxButtonRef}
        type="button"
        className="win-caption-btn win-caption-max"
        aria-label={maximizeLabel}
        data-snap-layout={state.snapLayoutActive ? "on" : undefined}
        data-nc-state={state.snapLayoutActive ? state.snapButtonState : undefined}
        onClick={() => void chrome.windowControl?.("toggleMaximize")}
      >
        {state.maximized ? (
          <svg className="win-caption-glyph" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect x="0.5" y="2.5" width="7" height="7" rx="0.75" stroke="currentColor" strokeWidth="1" />
            <path d="M2.5 2.5V1.25C2.5 0.84 2.84 0.5 3.25 0.5H8.75C9.16 0.5 9.5 0.84 9.5 1.25V6.75C9.5 7.16 9.16 7.5 8.75 7.5H7.5" stroke="currentColor" strokeWidth="1" />
          </svg>
        ) : (
          <svg className="win-caption-glyph" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
            <rect x="0.5" y="0.5" width="9" height="9" rx="0.75" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>
      <button
        type="button"
        className="win-caption-btn win-caption-close"
        aria-label={effectiveCloseLabel}
        onClick={() => void chrome.windowControl?.("close")}
      >
        <svg className="win-caption-glyph" width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden="true">
          <path d="M0.75 0.75L9.25 9.25M9.25 0.75L0.75 9.25" stroke="currentColor" strokeWidth="1" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
