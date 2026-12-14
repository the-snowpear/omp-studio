import type { PointerEvent as ReactPointerEvent } from "react";
import { PLATFORM } from "../platform";

export type DragPoint = { x: number; y: number };
let activeDrag: (() => void) | null = null;

export function beginPointerDrag(event: ReactPointerEvent<HTMLElement>, options: {
  resize?: boolean;
  onStart?: () => void;
  onMove: (point: DragPoint, suspended: boolean) => boolean | void;
  onDrop: (point: DragPoint) => void;
  onCancel: () => void;
}) {
  activeDrag?.();
  const source = event.currentTarget;
  const originControl = (event.target as Element).closest("button, a, input, select, textarea");
  const surface = source.ownerDocument, view = surface.defaultView!;
  const start = { x: event.clientX, y: event.clientY };
  let point = start, moved = false, finished = false, frame = 0;
  let suspended = PLATFORM === "darwin" ? event.metaKey : event.ctrlKey;
  const paint = () => {
    frame = 0;
    if (finished || !moved) return;
    if (options.onMove(point, suspended) && !finished) schedule();
  };
  const schedule = () => { if (!frame && !finished) frame = view.requestAnimationFrame(paint); };
  const begin = () => {
    moved = true;
    surface.body.classList.add(options.resize ? "dock-resizing" : "dock-dragging");
    surface.body.dataset.windowInteracting = options.resize ? "resize" : "drag";
    try { source.setPointerCapture(event.pointerId); } catch { /* Synthetic pointers have no capture. */ }
    source.addEventListener("lostpointercapture", interrupted);
    view.getSelection()?.removeAllRanges();
    options.onStart?.();
  };
  const move = (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId || finished) return;
    point = { x: next.clientX, y: next.clientY };
    suspended = PLATFORM === "darwin" ? next.metaKey : next.ctrlKey;
    if (!moved && Math.hypot(point.x - start.x, point.y - start.y) >= 6) {
      begin();
    }
    if (moved) { next.preventDefault(); schedule(); }
  };
  const cleanup = () => {
    finished = true;
    view.cancelAnimationFrame(frame); frame = 0;
    if (activeDrag === cancel) activeDrag = null;
    source.removeEventListener("lostpointercapture", interrupted);
    if (source.hasPointerCapture?.(event.pointerId)) source.releasePointerCapture(event.pointerId);
    surface.body.classList.remove("dock-dragging", "dock-resizing");
    delete surface.body.dataset.windowInteracting;
    view.removeEventListener("pointermove", move); view.removeEventListener("pointerup", up);
    view.removeEventListener("pointercancel", interrupted); surface.removeEventListener("visibilitychange", hidden);
    view.removeEventListener("keydown", key, true); view.removeEventListener("keyup", key, true);
    if (moved && !options.resize) {
      const suppress = (click: MouseEvent) => {
        const target = click.target as Node;
        const control = (target as Element).closest?.("button, a, input, select, textarea");
        if (control && control !== originControl) return;
        if (source.contains(target) || target.contains(source)) { click.preventDefault(); click.stopImmediatePropagation(); }
      };
      view.addEventListener("click", suppress, { capture: true, once: true });
      view.setTimeout(() => view.removeEventListener("click", suppress, true), 0);
    }
  };
  const cancel = () => {
    if (finished) return;
    cleanup();
    options.onCancel();
  };
  const up = (next: PointerEvent) => {
    if (next.pointerId !== event.pointerId || finished) return;
    point = { x: next.clientX, y: next.clientY };
    suspended = PLATFORM === "darwin" ? next.metaKey : next.ctrlKey;
    if (moved) { view.cancelAnimationFrame(frame); paint(); }
    if (finished) return;
    cleanup();
    if (moved) options.onDrop(point);
    else options.onCancel();
  };
  const key = (next: KeyboardEvent) => {
    if (next.key === "Escape") { next.preventDefault(); next.stopImmediatePropagation(); cancel(); return; }
    suspended = PLATFORM === "darwin" ? next.metaKey : next.ctrlKey;
    schedule();
  };
  const interrupted = (next: PointerEvent) => { if (next.pointerId === event.pointerId) cancel(); };
  const hidden = () => { if (surface.hidden) cancel(); };
  activeDrag = cancel;
  view.addEventListener("pointermove", move); view.addEventListener("pointerup", up);
  view.addEventListener("pointercancel", interrupted); surface.addEventListener("visibilitychange", hidden);
  view.addEventListener("keydown", key, true); view.addEventListener("keyup", key, true);
  if (options.resize) begin();
  return { cancel, schedule };
}
