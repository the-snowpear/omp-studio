import { useContext, useEffect, useRef, type PointerEvent, type RefObject } from "react";
import type { CanvasNode } from "@omp-studio/studio-protocol";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { NODE_BOUNDS, computeResize, estimatedHeight, handleAxes, type ResizeHandle, type ResizeResult } from "../sizing";
import { ActionsContext } from "./NodeFields";

const EDGES: readonly ResizeHandle[] = ["n", "s", "e", "w"];
const CORNERS: readonly ResizeHandle[] = ["nw", "ne", "sw", "se"];

export type LiveResize = {
  readonly width: number;
  readonly height: number;
  readonly setsH: boolean;
  readonly locked: boolean;
};

type Session = {
  pointerId: number;
  target: HTMLDivElement;
  handle: ResizeHandle;
  startClientX: number;
  startClientY: number;
  lastClientX: number;
  lastClientY: number;
  zoom: number;
  startX: number;
  startY: number;
  startW: number;
  startH: number;
  fixedHeight: boolean;
  aspectRatio: number | undefined;
  last: ResizeResult | null;
  shiftKey: boolean;
  cancelled: boolean;
};

export function CardResizer({
  item,
  cardRef,
  disabled,
  aspectRatio,
  live,
  onLive,
}: {
  item: CanvasNode;
  cardRef: RefObject<HTMLElement | null>;
  disabled?: boolean;
  aspectRatio?: number | undefined;
  live: LiveResize | null;
  onLive(next: LiveResize | null): void;
}) {
  const { t } = useI18n();
  const actions = useContext(ActionsContext);
  const sessionRef = useRef<Session | null>(null);
  const itemRef = useRef(item);
  itemRef.current = item;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const onLiveRef = useRef(onLive);
  onLiveRef.current = onLive;

  const applyFrame = (session: Session, clientX: number, clientY: number, shiftKey: boolean) => {
    const acts = actionsRef.current;
    if (!acts) return;
    session.lastClientX = clientX;
    session.lastClientY = clientY;
    session.shiftKey = shiftKey;
    const dx = (clientX - session.startClientX) / session.zoom;
    const dy = (clientY - session.startClientY) / session.zoom;
    const bounds = NODE_BOUNDS[itemRef.current.kind];
    const corner = handleAxes(session.handle).corner;
    const result = computeResize(
      {
        x: session.startX,
        y: session.startY,
        width: session.startW,
        height: session.startH,
        fixedHeight: session.fixedHeight,
      },
      session.handle,
      dx,
      dy,
      bounds,
      {
        keepAspectRatio: corner && shiftKey,
        ...(session.aspectRatio ? { aspectRatio: session.aspectRatio } : {}),
      },
    );
    session.last = result;
    acts.previewResize(itemRef.current.id, {
      x: result.x,
      y: result.y,
      w: result.setsW ? (result.w ?? session.startW) : session.startW,
      h: result.setsH ? result.h : session.fixedHeight ? session.startH : undefined,
      setsH: result.setsH,
    });
    onLiveRef.current({
      width: result.displayW,
      height: result.displayH,
      setsH: result.setsH,
      locked: corner && shiftKey,
    });
  };

  useEffect(() => {
    return () => {
      detachKeysRef.current?.();
      detachKeysRef.current = null;
      if (sessionRef.current) {
        sessionRef.current = null;
        actionsRef.current?.cancelResize(itemRef.current.id);
      }
    };
  }, []);

  const attachKeyListeners = () => {
    const onKey = (event: KeyboardEvent) => {
      const session = sessionRef.current;
      if (!session) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        session.cancelled = true;
        sessionRef.current = null;
        detach();
        try {
          if (session.target.hasPointerCapture?.(session.pointerId)) {
            session.target.releasePointerCapture(session.pointerId);
          }
        } catch { /* ignore */ }
        actionsRef.current?.cancelResize(itemRef.current.id);
        onLiveRef.current(null);
      } else if (event.key === "Shift") {
        applyFrame(session, session.lastClientX, session.lastClientY, event.type === "keydown");
      }
    };
    const detach = () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("keyup", onKey, true);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("keyup", onKey, true);
    return detach;
  };

  const detachKeysRef = useRef<(() => void) | null>(null);

  const finish = (session: Session, commit: boolean) => {
    if (sessionRef.current !== session) return;
    sessionRef.current = null;
    detachKeysRef.current?.();
    detachKeysRef.current = null;
    try {
      if (session.target.hasPointerCapture?.(session.pointerId)) {
        session.target.releasePointerCapture(session.pointerId);
      }
    } catch { /* ignore */ }
    onLiveRef.current(null);
    const acts = actionsRef.current;
    if (!acts) return;
    if (!commit || session.cancelled || !session.last) {
      acts.cancelResize(itemRef.current.id);
      return;
    }
    const r = session.last;
    acts.commitResize(itemRef.current.id, {
      x: r.x,
      y: r.y,
      ...(r.setsW && r.w !== undefined ? { w: r.w } : {}),
      ...(r.setsH && r.h !== undefined ? { h: r.h } : {}),
      setsW: r.setsW,
      setsH: r.setsH,
    });
  };

  const onPointerDown = (handle: ResizeHandle) => (e: PointerEvent<HTMLDivElement>) => {
    if (disabled || e.button !== 0 || !actions) return;
    e.stopPropagation();
    e.preventDefault();
    const target = e.currentTarget;
    try {
      target.setPointerCapture?.(e.pointerId);
    } catch { /* JSDOM fallback */ }
    const el = cardRef.current;
    const zoom = Math.max(0.05, actions.getZoom() || 1);
    const bounds = NODE_BOUNDS[item.kind];
    const startW = item.w ?? (el && el.offsetWidth > 0 ? el.offsetWidth : bounds.defaultWidth);
    const startH = item.h ?? (el && el.offsetHeight > 0 ? el.offsetHeight : estimatedHeight(item));
    const session: Session = {
      pointerId: e.pointerId,
      target,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      lastClientX: e.clientX,
      lastClientY: e.clientY,
      zoom,
      startX: item.x,
      startY: item.y,
      startW,
      startH,
      fixedHeight: item.h !== undefined,
      aspectRatio,
      last: null,
      shiftKey: e.shiftKey,
      cancelled: false,
    };
    sessionRef.current = session;
    detachKeysRef.current?.();
    detachKeysRef.current = attachKeyListeners();
    onLive({
      width: Math.round(startW),
      height: Math.round(startH),
      setsH: handleAxes(handle).vert,
      locked: handleAxes(handle).corner && e.shiftKey,
    });
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.stopPropagation();
    applyFrame(session, e.clientX, e.clientY, e.shiftKey);
  };

  const onPointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.stopPropagation();
    finish(session, true);
  };

  const onPointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== e.pointerId) return;
    e.stopPropagation();
    finish(session, false);
  };

  const onDoubleClick = (handle: ResizeHandle) => (e: React.MouseEvent<HTMLDivElement>) => {
    if (disabled || !actions) return;
    e.stopPropagation();
    e.preventDefault();
    const { horiz, vert } = handleAxes(handle);
    actions.resetSize(item.id, horiz && vert ? "both" : horiz ? "w" : "h");
  };

  if (!actions) return null;

  return (
    <>
      {EDGES.map((handle) => (
        <div
          key={handle}
          className={`cnv-resize-edge cnv-resize-${handle} nodrag nopan`}
          data-resize={handle}
          data-disabled={disabled || undefined}
          aria-hidden="true"
          onPointerDown={onPointerDown(handle)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onDoubleClick={onDoubleClick(handle)}
        />
      ))}
      {CORNERS.map((handle) => (
        <div
          key={handle}
          className={`cnv-resize-corner cnv-resize-${handle} nodrag nopan`}
          data-resize={handle}
          data-disabled={disabled || undefined}
          role="separator"
          aria-label={t("canvas.resizeCard")}
          onPointerDown={onPointerDown(handle)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onDoubleClick={onDoubleClick(handle)}
        />
      ))}
      {live && (
        <div className="cnv-size-badge" aria-live="polite">
          <span>
            {live.width} × {live.height}
          </span>
          {live.locked && (
            <span className="cnv-size-lock" aria-label={t("canvas.resizeKeepRatio")}>
              <Icon name="lock" extra="xs" />
            </span>
          )}
        </div>
      )}
    </>
  );
}
