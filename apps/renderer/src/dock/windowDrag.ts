import type { PointerEvent as ReactPointerEvent } from "react";
import { beginPointerDrag, type DragPoint } from "./pointerDrag";
import { LiveDragCarrier, DropGhostOverlay, type DragAppearance } from "./interaction/LiveDragCarrier";
import { SpatialHitIndex, type DropZone } from "./interaction/SpatialHitIndex";
import type { DockRect } from "./types";
import type { PanelHosts } from "./hosts";

type Geometry = { rect: DockRect; bounds: DockRect; canvas?: DOMRect };
type Zones = Omit<ConstructorParameters<typeof SpatialHitIndex>[0], "surface">;

/** One pointer controller for tools, conversations and files. Store writes happen at drop. */
export function beginWindowDrag(event: ReactPointerEvent<HTMLElement>, options: {
  geometry: () => Geometry | null;
  appearance: DragAppearance;
  hosts: PanelHosts;
  zones: Zones;
  fromCapsule?: boolean;
  valid: () => boolean;
  onStart: () => void;
  onCancel: () => void;
  subscribe: (listener: () => void) => () => void;
  capsule?: (point: DragPoint, zone: DropZone | null) => boolean;
  onDrop: (rect: DockRect, point: DragPoint, zone: DropZone | null) => void;
}) {
  if (event.button !== 0 || (!options.fromCapsule && (event.target as Element).closest("button:not([data-window-drag]):not([data-dock-drag]), input, select, textarea, a, [contenteditable], [role=menu], [data-no-dock-drag]"))) return;
  const surface = event.currentTarget.ownerDocument;
  const popup = event.currentTarget.closest(".dock-rail-overlay");
  const start = { x: event.clientX, y: event.clientY };
  let index: SpatialHitIndex, carrier: LiveDragCarrier, overlay: DropGhostOverlay;
  let rect: DockRect, origin: DockRect, zone: DropZone | null = null;
  let finished = false;
  let unsubscribe = () => {}, detach = () => {};
  const finish = () => {
    finished = true;
    unsubscribe(); detach();
    popup?.classList.remove("dock-drag-source");
    index?.dispose(); overlay?.show(null); carrier?.dispose();
  };
  const gesture = beginPointerDrag(event, {
    onStart: () => {
      const geometry = options.geometry();
      if (!geometry) { gesture.cancel(); return; }
      const { bounds } = geometry;
      origin = geometry.rect;
      if (options.zones.manager) options.zones.manager.geometry.workbench = bounds;
      const { composer } = options.zones;
      index = new SpatialHitIndex({
        ...options.zones, surface, initialCanvas: geometry.canvas, frame: options.zones.frame ?? options.appearance.frame,
        ...(composer && options.fromCapsule ? { composer: { ...composer, immediate: true } } : {}),
      }, gesture.schedule);
      options.onStart();
      if (finished) return;
      popup?.classList.add("dock-drag-source");
      carrier = new LiveDragCarrier(surface, { ...origin, x: bounds.x + origin.x, y: bounds.y + origin.y }, options.appearance);
      overlay = new DropGhostOverlay(surface);
    },
    onMove: (point, suspended) => {
      if (!options.valid()) { gesture.cancel(); return; }
      const dx = point.x - start.x, dy = point.y - start.y;
      rect = { ...origin, x: origin.x + dx, y: origin.y + dy };
      zone = index.hit(point, suspended);
      const capsule = options.capsule?.(point, zone) ?? false;
      carrier.move(dx, dy, capsule);
      overlay.show(capsule ? null : zone);
      return index.pending;
    },
    onDrop: point => {
      finish();
      if (zone?.commit) { options.onCancel(); zone.commit(); }
      else options.onDrop(rect, point, zone);
    },
    onCancel: () => { finish(); options.onCancel(); },
  });
  unsubscribe = options.subscribe(() => { if (!options.valid()) gesture.cancel(); });
  detach = options.hosts.onDetach(gesture.cancel);
  return { cancel: gesture.cancel };
}
