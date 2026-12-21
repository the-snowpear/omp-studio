import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useWorkbenchLayout } from "./useWorkbenchLayout";
import { CONVERSATION_MIN_WIDTH, SIDE_PANEL_LIMITS, type WorkbenchPreferences } from "./workbenchLayout";

/**
 * Focus priority is the "show this panel even if it has to float" gesture. The
 * narrow-window contract: taking a priority displaces the other panel, and
 * releasing one panel must never release a different panel's priority.
 */
const prefs: WorkbenchPreferences = {
  collapsed: false,
  sidebarWidth: 272,
  sideOpen: true,
  panelWidth: 480,
  bottomVisible: true,
  bottomOpen: true,
  bottomHeight: 240,
};
const NARROW = CONVERSATION_MIN_WIDTH + SIDE_PANEL_LIMITS.min - 40;

type Layout = ReturnType<typeof useWorkbenchLayout>;

function Probe({ prefs: preferences, onLayout, mounted }: { prefs: WorkbenchPreferences; onLayout: (layout: Layout) => void; mounted: boolean }) {
  const layout = useWorkbenchLayout(preferences, true);
  onLayout(layout);
  return mounted ? (
    <div ref={layout.rootRef} className="app-body">
      <aside id="sidebar" />
      <div id="workbench" />
      <div className="composer-region" />
      <button aria-controls="bottomPanel">Bottom</button>
      <div id="bottomPanel">
        <button>Collapse</button>
        <div className="dock-group-body"><button>Panel action</button></div>
        <div className="dock-group-body"><div data-dock-slot="terminal" /></div>
      </div>
      <div className="dock-panel-content" data-panel="terminal" data-dock-region="bottom"><textarea /></div>
    </div>
  ) : null;
}

function harness(width: number, lateMount = false) {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return this.matches(".app-body") ? new DOMRect(0, 0, width, 800) : new DOMRect(0, 0, 0, 0);
  });
  const captured: { layout: Layout } = { layout: undefined as unknown as Layout };
  const capture = (layout: Layout) => { captured.layout = layout; };
  const view = render(<Probe mounted={!lateMount} prefs={prefs} onLayout={capture} />);
  if (lateMount) view.rerender(<Probe mounted prefs={prefs} onLayout={capture} />);
  act(() => { for (const callback of frames.splice(0)) callback(0); });
  return {
    view,
    update(next: WorkbenchPreferences) { view.rerender(<Probe mounted prefs={next} onLayout={capture} />); },
    get layout() { return captured.layout; },
    call(action: (layout: Layout) => void) { act(() => { action(captured.layout); }); },
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("workbench focus priority", () => {
  it("returns focus from hidden bottom Dock content without stealing it from the collapse button", () => {
    const f = harness(1600);
    const toggle = f.view.getByText("Bottom");
    const collapse = f.view.getByText("Collapse");
    collapse.focus();
    f.update({ ...prefs, bottomOpen: false });
    expect(document.activeElement).toBe(collapse);
    f.update(prefs);
    f.view.getByText("Panel action").focus();
    f.update({ ...prefs, bottomOpen: false });
    expect(document.activeElement).toBe(toggle);
    f.update(prefs);
    f.view.getByRole("textbox").focus();
    f.update({ ...prefs, bottomVisible: false });
    expect(document.activeElement).toBe(toggle);
  });

  it("measures the workbench when its root mounts after the controller", () => {
    const f = harness(NARROW, true);
    expect(f.layout.sideShown).toBe(false);
    f.call(layout => layout.focusPanel("side"));
    expect(f.layout.overlay).toBe("side");
    expect(f.view.container.querySelector<HTMLElement>(".app-body")?.style.getPropertyValue("--panel-w")).not.toBe("");
  });
  it("floats the focused panel in a window too narrow to dock it", () => {
    const f = harness(NARROW);
    expect(f.layout.overlay).toBeNull();
    expect(f.layout.sideShown).toBe(false);
    f.call((layout) => layout.focusPanel("side"));
    expect(f.layout.overlay).toBe("side");
    expect(f.layout.sideShown).toBe(true);
    f.view.unmount();
  });

  it("releases only the panel that was asked to release", () => {
    const f = harness(NARROW);
    f.call((layout) => layout.focusPanel("side"));
    expect(f.layout.overlay).toBe("side");
    // Closing the bottom bar must not take the side drawer's priority with it.
    f.call((layout) => layout.releaseFocus("bottom"));
    expect(f.layout.overlay).toBe("side");
    expect(f.layout.sideShown).toBe(true);
    // Releasing the panel that actually holds the priority does drop the drawer.
    f.call((layout) => layout.releaseFocus("side"));
    expect(f.layout.overlay).toBeNull();
    expect(f.layout.sideShown).toBe(false);
    f.view.unmount();
  });

  it("leaves Escape to an active dock drag without dismissing the sidebar", () => {
    const f = harness(640);
    f.call(layout => layout.focusPanel("sidebar"));
    expect(f.layout.overlay).toBe("sidebar");
    document.body.classList.add("dock-dragging");
    try {
      fireEvent.keyDown(window, { key: "Escape" });
      expect(f.layout.overlay).toBe("sidebar");
    } finally {
      document.body.classList.remove("dock-dragging");
    }
    fireEvent.keyDown(window, { key: "Escape" });
    expect(f.layout.overlay).toBeNull();
  });

  it("ignores a release for a panel that holds nothing", () => {
    const f = harness(1440);
    expect(f.layout.sideShown).toBe(true);
    f.call((layout) => layout.releaseFocus("side"));
    f.call((layout) => layout.releaseFocus(null));
    expect(f.layout.overlay).toBeNull();
    expect(f.layout.sideShown).toBe(true);
    f.view.unmount();
  });

  it("treats a repeated focus on the same panel as no gesture at all", () => {
    // One gesture can reach the same panel twice: the topbar button acts, and the
    // dock region event it dispatches reaches this hook again.
    const before = vi.fn();
    window.addEventListener("omp-conversation-layout-before-change", before);
    const f = harness(1440);
    f.call((layout) => layout.focusPanel("side"));
    const settled = before.mock.calls.length;
    f.call((layout) => layout.focusPanel("side"));
    expect(before.mock.calls.length).toBe(settled);
    window.removeEventListener("omp-conversation-layout-before-change", before);
    f.view.unmount();
  });
});
