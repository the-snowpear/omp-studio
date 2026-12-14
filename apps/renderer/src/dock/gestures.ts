import type { PointerEvent as ReactPointerEvent } from "react";
import { toolWindowMinimum, type DockStore } from "./store";
import type { DockRect, PanelDefinition, PanelId } from "./types";
import { WORKBENCH_PANELS } from "../panels/registry";
import { beginPointerDrag } from "./pointerDrag";
import { beginWindowDrag } from "./windowDrag";
import { workbenchBounds } from "./workbenchGeometry";
import { clampFloat } from "./model";
import type { PanelHosts } from "./hosts";
import { filePanelDrop } from "../files/fileCapsule";
import { panelWindowTint } from "./windowTint";

export function beginDockDrag(event: ReactPointerEvent<HTMLElement>, store: DockStore, panels: PanelId[], floatingId: string | undefined, hosts: PanelHosts, definitions: readonly PanelDefinition[] = WORKBENCH_PANELS, zh = false) {
  const snapshot = store.getSnapshot();
  if (event.button !== 0 || snapshot.preferences.locked) return;
  const source = event.currentTarget;
  const file = panels.length === 1 ? snapshot.layout.fileViews[panels[0]!] : undefined;
  const fileDrop = file && filePanelDrop(source.ownerDocument, file, zh);
  const manager = store.windowManager;
  const group = snapshot.layout.floats.find(group => group.id === floatingId);
  const whole = group && group.panels.length === panels.length && group.panels.every(panel => panels.includes(panel));
  const windowId = store.windowId(whole ? group.id : "pending");
  const managed = manager?.get(windowId);
  const active = [...snapshot.layout.right.groups, ...snapshot.layout.bottom.groups, ...snapshot.layout.floats]
    .find(group => panels.includes(group.active))?.active ?? panels[0]!;
  const minimum = toolWindowMinimum(active, panels.length);
  const original = whole ? source.closest<HTMLElement>("[data-dock-float]") : null;
  const frame = !group?.maximized && manager?.cell(windowId) === undefined ? original : null;
  const host = hosts.get(active);
  const definition = definitions.find(item => item.id === active);
  let bounds: DockRect;
  const valid = () => {
    const next = store.getSnapshot();
    return next.scope === snapshot.scope && next.preview === snapshot.preview && !next.preferences.locked;
  };
  return beginWindowDrag(event, {
    hosts, valid, subscribe: store.subscribe,
    zones: {
      ...(snapshot.preferences.snap && { frame: original, manager, windowId, minimum, layout: snapshot.layout, owner: store.documentId, panels }),
      ...(fileDrop && { composer: { immediate: true } }),
    },
    appearance: {
      frame, external: host.element, title: definition?.title ?? active, tint: panelWindowTint(active),
      borrow: slots => hosts.borrowToCarrier(active, slots.element),
    },
    geometry: () => {
      const area = workbenchBounds(source.ownerDocument);
      if (!area) return null;
      bounds = area;
      const box = (frame ?? source.closest("[data-dock-float], [data-dock-group], [data-dock-card]") ?? source).getBoundingClientRect();
      const width = Math.min(area.width, Math.max(minimum.width, managed?.rect.width ?? group?.rect.width ?? 480));
      const height = Math.min(area.height, Math.max(minimum.height, managed?.rect.height ?? group?.rect.height ?? 360));
      const ratio = box.width ? Math.max(0, Math.min(1, (event.clientX - box.x) / box.width)) : .5;
      const rect = frame ? { x: box.x - area.x, y: box.y - area.y, width: box.width, height: box.height }
        : { x: event.clientX - area.x - ratio * width, y: event.clientY - area.y - Math.min(28, Math.max(0, event.clientY - box.top)), width, height };
      return { rect, bounds };
    },
    onStart: () => {
      if (snapshot.modalPanel && panels.includes(snapshot.modalPanel)) store.endModalFocus(snapshot.modalPanel);
    },
    capsule: (point, zone) => !!fileDrop?.hover(point, zone?.composer ?? null),
    onCancel: () => fileDrop?.clear(),
    onDrop: (rect, point, zone) => {
      if (fileDrop?.drop(point)) return;
      const snap = zone?.snap;
      if (snap && manager) {
        manager.transaction(() => {
          const groupId = store.floatPanels(panels, floatingId);
          if (!groupId) return;
          const id = store.windowId(groupId);
          if ("maximize" in snap) manager.maximize(id);
          else manager.snap(id, snap);
        });
      } else if (zone?.target) store.dispatch({ type: "move", panels, target: zone.target });
      else store.floatPanels(panels, floatingId, clampFloat(rect, { width: bounds.width, height: bounds.height }, minimum.height));
      if (source.isConnected) source.focus({ preventScroll: true });
    },
  });
}

export function beginDockResize(event: ReactPointerEvent<HTMLElement>, update: (dx: number, dy: number) => void, commit: () => void, cancel: () => void) {
  if (event.button !== 0) return;
  event.preventDefault(); event.stopPropagation();
  beginPointerDrag(event, {
    resize: true,
    onMove: point => update(point.x - event.clientX, point.y - event.clientY),
    onDrop: commit,
    onCancel: cancel,
  });
}
