import { flushSync } from "react-dom";
import type { PointerEvent as ReactPointerEvent } from "react";
import { clampFloat } from "./model";
import { beginPointerDrag, type DragPoint } from "./pointerDrag";
import { dragPreview, type DragPreview, type DragSource } from "./dragPreview";
import type { DockLayout, DockRect, DockTarget, PanelId } from "./types";
import type { PanelHosts } from "./hosts";

/** `capsule`: the pointer is over an input box; the window folds into the pill there and keeps following the pointer. */
export type WindowDragProjection = { rect: DockRect; label: string; key: string; workspace?: DragPreview["workspace"]; target?: DockTarget; layout?: DockLayout; panels?: PanelId[]; cards?: DragPreview["cards"]; capsule?: DragPreview["capsule"] };
type WindowDragGeometry = { rect: DockRect; bounds: DockRect; sourceRect: DockRect };

export function beginWindowDrag(event: ReactPointerEvent<HTMLElement>, options: (WindowDragGeometry | { geometry: () => WindowDragGeometry | null }) & {
  hosts: PanelHosts; layout: DockLayout;
  conversation?: NonNullable<DragPreview["conversation"]>;
  file?: NonNullable<DragPreview["file"]>;
  /** The drag starts on a capsule inside the input box, which the editable guard would refuse. */
  fromCapsule?: boolean;
  panel?: PanelId;
  valid: () => boolean; onStart: () => void; onCancel: () => void;
  subscribe: (listener: () => void) => () => void;
  project: (point: DragPoint, suspended: boolean) => WindowDragProjection | null;
  onDrop: (rect: DockRect, point: DragPoint, projection: WindowDragProjection | null) => void;
}) {
  if (event.button !== 0 || (!options.fromCapsule && (event.target as Element).closest("button:not([data-window-drag]):not([data-dock-drag]), input, select, textarea, a, [contenteditable], [role=menu], [data-no-dock-drag]"))) return;
  if (dragPreview.snapshot()?.settling) flushSync(() => dragPreview.show(null));
  const start = { x: event.clientX, y: event.clientY };
  let source: DragSource, geometry: WindowDragGeometry;
  let rect: DockRect, projection: WindowDragProjection | null = null;
  let synchronous = true, unsubscribe = () => {}, detach = () => {};
  const gesture = beginPointerDrag(event, {
    onStart: () => {
      const measured = "geometry" in options ? options.geometry() : options;
      if (!measured) { gesture.cancel(); return; }
      geometry = measured; rect = geometry.rect;
      source = { hosts: options.hosts, panels: options.panel ? [options.panel] : [], rect: geometry.sourceRect, snapped: !!options.conversation?.sourceElement?.closest(".cw-main-conversation, .cw-snap-surface, [data-dock-card], [data-dock-region=right], [data-dock-region=bottom]"), cards: {} };
      options.onStart();
    },
    onMove: (point, suspended) => {
      if (!options.valid()) { gesture.cancel(); return; }
      rect = clampFloat({ ...geometry.rect, width: Math.max(360, geometry.rect.width), x: geometry.rect.x + point.x - start.x, y: geometry.rect.y + point.y - start.y }, { width: geometry.bounds.width, height: geometry.bounds.height }, 280);
      projection = options.project(point, suspended);
      const free = { ...rect, x: geometry.bounds.x + rect.x, y: geometry.bounds.y + rect.y };
      const capsule = projection?.capsule;
      const snapped = !!projection && !capsule;
      const visibleRect = capsule ? free : projection?.rect ?? free;
      const title = options.conversation?.title ?? options.file?.title ?? "";
      flushSync(() => dragPreview.show({ kind: "conversation", source, hosts: options.hosts, layout: projection?.layout ?? options.layout, panels: projection?.panels ?? [], target: projection?.target ?? { region: "float", ...(snapped ? { groupId: projection!.key } : {}) }, rect: visibleRect, label: projection?.label ?? title, snapped, ...(options.conversation ? { conversation: options.conversation } : {}), ...(options.file ? { file: options.file } : {}), ...(capsule ? { capsule } : {}), ...(projection?.workspace ? { workspace: projection.workspace } : {}), ...(projection?.cards ? { cards: projection.cards } : {}) }));
    },
    onDrop: point => {
      unsubscribe(); detach();
      flushSync(() => options.onDrop(rect, point, projection));
      flushSync(() => { if (dragPreview.snapshot()?.source === source) dragPreview.settle(); });
      options.hosts.flush();
    },
    onCancel: () => {
      unsubscribe(); detach();
      const clear = () => { if (dragPreview.snapshot()?.source === source) dragPreview.show(null); };
      if (synchronous) flushSync(clear); else clear();
      options.onCancel();
      options.hosts.flush();
    },
  });
  const cancel = (flush = true) => { synchronous = flush; gesture.cancel(); };
  unsubscribe = options.subscribe(() => { if (!options.valid()) cancel(false); });
  detach = options.hosts.onDetach(() => cancel(false));
  return { cancel };
}
