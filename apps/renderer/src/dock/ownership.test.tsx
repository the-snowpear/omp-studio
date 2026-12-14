import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { WorkbenchWindows } from "./windows";
import { SpatialHitIndex } from "./interaction/SpatialHitIndex";
import { registerComposerDrop, type ComposerDropTarget } from "../composer/composerDrop";
import { createDefaultLayout } from "./model";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup() {
  render(<div data-dock-workbench>
    <div data-conversation-document="a" data-conversation-view="view-a"><div className="adaptive-workbench"><div className="dock-rail-expanded"><div data-dock-cards="rail" className="dock-card-region-rail"><div className="dock-card-list" data-dock-cards="rail"><section data-dock-card="agents">A tools</section></div></div></div></div></div>
    <div className="dock-float" data-conversation-owner="b" data-conversation-view="view-b"><div data-dock-cards="rail"><section data-dock-card="agents">B tools</section></div></div>
  </div>);
  const root = document.querySelector<HTMLElement>("[data-dock-workbench]")!;
  const a = document.querySelector<HTMLElement>('[data-conversation-document="a"] .adaptive-workbench')!;
  const aRail = a.querySelector<HTMLElement>(".dock-rail-expanded")!;
  const b = document.querySelector<HTMLElement>('[data-conversation-owner="b"]')!;
  for (const [node, rect] of [[root, new DOMRect(50, 40, 1400, 900)], [a, new DOMRect(350, 100, 650, 600)], [aRail, new DOMRect(680, 100, 320, 600)], [b, new DOMRect(680, 100, 560, 600)]] as const) vi.spyOn(node, "getBoundingClientRect").mockReturnValue(rect);
  const list = a.querySelector<HTMLElement>(".dock-card-list")!;
  vi.spyOn(list, "getBoundingClientRect").mockReturnValue(new DOMRect(680, 100, 320, 600));
  vi.spyOn(list, "getClientRects").mockReturnValue({ length: 1 } as DOMRectList);
  return { a, b };
}

describe("tool window ownership", () => {
  it("occludes other title bars and dock regions, excluding the moving frame", () => {
    const { b } = setup();
    const lower = document.createElement("div");
    lower.className = "dock-float";
    lower.dataset.dockRegion = "float";
    lower.dataset.dockFloat = "lower";
    lower.dataset.dockOrder = "1";
    b.dataset.dockOrder = "2";
    lower.getBoundingClientRect = () => new DOMRect(680, 290, 320, 300);
    document.body.prepend(lower);
    const layout = createDefaultLayout();
    const point = { x: 900, y: 300 };
    const index = new SpatialHitIndex({ surface: document, layout, owner: "a" }, () => {});
    expect(index.hit(point, false)).toBeNull();
    index.dispose();
    const moving = new SpatialHitIndex({ surface: document, layout, frame: b, owner: "a" }, () => {});
    expect(moving.hit(point, false)?.target?.groupId).toBe("lower");
    expect(moving.hit({ ...point, y: 324 }, false)).toBeNull();
    expect(moving.hit({ ...point, y: 200 }, false)?.target).toMatchObject({ region: "rail", ownerId: "a" });
    moving.dispose();
    lower.remove();
  });

  it("passes through fast edges, then splits immediately in the outermost 16px despite jitter", () => {
    render(<div data-conversation-canvas><div className="dock-card-list" data-dock-cards="rail" /></div>);
    document.querySelector("[data-conversation-canvas]")!.getBoundingClientRect = () => new DOMRect(0, 0, 1280, 800);
    document.querySelector(".dock-card-list")!.getBoundingClientRect = () => new DOMRect(960, 0, 320, 800);
    const index = new SpatialHitIndex({ surface: document, layout: createDefaultLayout(), manager: new WorkbenchWindows(), windowId: "pending" }, () => {});
    const hit = (x: number, time: number) => index.hit({ x, y: 400 }, false, time);
    expect(hit(1050, 0)?.target?.region).toBe("rail");
    expect(hit(1270, 10)?.snap).toBeUndefined();
    expect(hit(1269, 19)?.snap).toEqual({ template: "halves", cell: 1 });
    expect(hit(1270, 23)?.snap).toEqual({ template: "halves", cell: 1 });
    expect(hit(1263, 36)?.target?.region).toBe("rail");
    index.dispose();
  });

  it("requires time inside the editor and ignores toolbar and fast crossings", () => {
    const element = document.createElement("div"), editor = document.createElement("div");
    element.append(editor);
    document.body.append(element);
    editor.getBoundingClientRect = () => new DOMRect(50, 500, 600, 60);
    element.getBoundingClientRect = () => new DOMRect(50, 500, 600, 120);
    const release = registerComposerDrop({ element, editor, accepts: () => true, hideCaret: vi.fn() } as unknown as ComposerDropTarget);
    const index = new SpatialHitIndex({ surface: document, composer: {} }, () => {});
    const hit = (x: number, y: number, time: number) => index.hit({ x, y }, false, time)?.composer;
    expect(hit(100, 510, 0)).toBeUndefined();
    expect(hit(500, 550, 20)).toBeUndefined();
    expect(hit(510, 580, 30)).toBeUndefined();
    expect(hit(510, 580, 170)).toBeUndefined();
    expect(hit(510, 540, 190)).toBeUndefined();
    expect(hit(510, 540, 300)?.editor).toBe(editor);
    index.dispose(); release(); element.remove();
  });

  it("updates tab insertion after scrolling without measuring the tab again", () => {
    render(<div data-dock-group="g" data-dock-region="bottom"><div className="dock-tab-strip"><div className="dock-tabs"><span data-dock-tab="git" /></div></div></div>);
    const tab = document.querySelector<HTMLElement>("[data-dock-tab]")!;
    const scroll = tab.parentElement!;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
      return this === tab ? new DOMRect(100, 0, 100, 34) : new DOMRect(0, 0, 400, 34);
    });
    const index = new SpatialHitIndex({ surface: document, layout: createDefaultLayout() }, () => {});
    const point = { x: 130, y: 15 };
    expect(index.hit(point, false)?.target?.index).toBe(0);
    vi.mocked(tab.getBoundingClientRect).mockClear();
    scroll.scrollLeft = 40;
    scroll.dispatchEvent(new Event("scroll"));
    expect(index.hit(point, false)?.target?.index).toBe(1);
    expect(tab.getBoundingClientRect).not.toHaveBeenCalled();
    index.dispose();
  });
});
