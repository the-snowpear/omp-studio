import type { PointerEvent as ReactPointerEvent } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DockStore } from "../dock/store";
import { PanelHosts } from "../dock/hosts";
import { ConversationWorkspaceStore } from "./store";
import { dragConversation } from "./drag";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); document.body.replaceChildren(); });

it.each(["cancel", "close"])("measures only after drag intent and releases the gesture on %s", finish => {
  vi.useFakeTimers();
  const store = new ConversationWorkspaceStore(null), dock = new DockStore(null);
  const viewId = store.open({ targetId: null, workspaceId: "workspace", sessionId: "session" });
  const record = store.documentFor(viewId)!;
  const releaseTools = store.hosts.registerTools(record.id, new PanelHosts(), dock);
  const canvas = document.createElement("div"), row = document.createElement("div");
  canvas.dataset.conversationCanvas = "";
  row.dataset.conversationView = viewId;
  canvas.append(row); document.body.append(canvas);
  const measure = vi.spyOn(canvas, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1200, 800));
  const setGeometry = vi.spyOn(store, "setGeometry");
  const add = vi.spyOn(window, "addEventListener"), remove = vi.spyOn(window, "removeEventListener");
  const move = (x: number) => window.dispatchEvent(Object.assign(new MouseEvent("pointermove", { clientX: x, clientY: 10 }), { pointerId: 1 }));
  const gesture = dragConversation({ currentTarget: row, target: row, button: 0, pointerId: 1, clientX: 10, clientY: 10 } as unknown as ReactPointerEvent<HTMLElement>, store, { viewId }, false);
  try {
    expect(gesture).toBeDefined();
    expect(measure).not.toHaveBeenCalled(); expect(setGeometry).not.toHaveBeenCalled();
    move(15);
    expect(measure).not.toHaveBeenCalled(); expect(setGeometry).not.toHaveBeenCalled();
    move(16);
    expect(measure).toHaveBeenCalledOnce(); expect(setGeometry).toHaveBeenCalledOnce();
    if (finish === "close") store.close(viewId); else gesture!.cancel();
    const listener = add.mock.calls.find(([event]) => event === "pointermove")?.[1];
    expect(remove).toHaveBeenCalledWith("pointermove", listener);
    expect(document.body.classList.contains("dock-dragging")).toBe(false);
    move(50);
    expect(measure).toHaveBeenCalledOnce();
  } finally { gesture?.cancel(); releaseTools(); dock.dispose(); }
});
