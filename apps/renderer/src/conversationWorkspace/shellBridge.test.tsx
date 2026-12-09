import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect, useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useShellProps, WorkbenchShellBridge, type WorkbenchShellBinding } from "./shellBridge";

afterEach(cleanup);

function binding(): WorkbenchShellBinding {
  return {
    documentId: "first", viewContext: { header: {} }, dockEngine: {}, dockMeters: {},
    executionTargetId: null, onSelectTarget: async () => {}, theme: "dark", route: "workbench",
    titlebar: { canBack: false }, nav: { collapsed: false }, sidebar: { railCollapsed: false }, sessionReferences: {},
  } as unknown as WorkbenchShellBinding;
}

it("keeps the sidebar render untouched by title and background-only publications", () => {
  const bridge = new WorkbenchShellBridge();
  const initial = binding();
  bridge.publish(initial);
  const rendered = vi.fn();
  function Sidebar() {
    const current = useSyncExternalStore(bridge.subscribe, () => bridge.getRegionSnapshot("sidebar"));
    rendered();
    return <span>{current?.documentId}</span>;
  }
  render(<Sidebar />);
  act(() => bridge.publish({ ...initial, titlebar: { ...initial.titlebar, canBack: true } }));
  act(() => bridge.publish({ ...initial, route: "home", theme: "light" }));
  expect(rendered).toHaveBeenCalledOnce();
  expect(screen.getByText("first")).toBeTruthy();
  act(() => bridge.publish({ ...initial, documentId: "second" }));
  expect(screen.getByText("second")).toBeTruthy();
  expect(rendered).toHaveBeenCalledTimes(2);
});

it("retains event identity while invoking the latest committed target", () => {
  const select = vi.fn();
  const publish = vi.fn();
  function Harness({ target }: { target: string }) {
    const props = useShellProps({ onClick: () => select(target), title: "select" });
    useLayoutEffect(() => publish(props), [props]);
    return <button {...props}>Select</button>;
  }
  const view = render(<Harness target="first" />);
  view.rerender(<Harness target="second" />);
  fireEvent.click(screen.getByRole("button"));
  expect(select).toHaveBeenCalledExactlyOnceWith("second");
  expect(publish).toHaveBeenCalledOnce();
});

it("updates chrome ownership without republishing equal navigation or background props", () => {
  const bridge = new WorkbenchShellBridge();
  const initial = binding();
  bridge.publish(initial);
  const nav = bridge.getNavigation(), background = bridge.getBackground();
  bridge.publish({ ...initial, documentId: "second", nav: { ...initial.nav } });
  expect(bridge.getOwner()).toBe("second");
  expect(bridge.getNavigation()).toBe(nav);
  expect(bridge.getBackground()).toBe(background);
  bridge.publish({ ...initial, nav: { ...initial.nav, collapsed: true } });
  expect(bridge.getNavigation()?.collapsed).toBe(true);
});

it("does not clear a successor published before the previous document releases", async () => {
  const bridge = new WorkbenchShellBridge();
  const initial = binding();
  bridge.publish(initial);
  bridge.release("first");
  bridge.publish({ ...initial, documentId: "second" });
  await Promise.resolve();
  expect(bridge.getRegionSnapshot("sidebar")?.documentId).toBe("second");
  bridge.release("second");
  await Promise.resolve();
  expect(bridge.getRegionSnapshot("sidebar")).toBeNull();
});
