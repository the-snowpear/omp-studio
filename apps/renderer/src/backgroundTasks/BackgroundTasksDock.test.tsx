import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { activityHub } from "../notifications/activityStore";
import { ActivityCenter } from "../notifications/ActivityCenter";
import { SERVICE_DISMISSAL_PREFIX } from "../notifications/serviceDismissals";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { WORKBENCH_PANELS } from "../panels/registry";
import { DockProvider, useDock } from "../dock/DockContext";
import { DockFloatingLayer, DockGroupRegion, DockRail } from "../dock/DockRegions";
import { WindowFocusContext, WindowFocusStore } from "../dock/windowOrder";
import { WorkbenchWindows } from "../dock/windows";
import { createDefaultLayout, locatePanel, normalizeLayout } from "../dock/model";
import { DockStore } from "../dock/store";
import { panelBaseId } from "../dock/types";
import { BackgroundTasksDock, buildBackgroundTasksMeter } from "./BackgroundTasksDock";
import type { BackgroundTasksSource } from "./BackgroundTasksPanel";
import { SurfaceProvider } from "../dock/SurfaceContext";
import { DockMeterSummary, usePanelMeter } from "../dock/panelMeters";
import * as serviceCommands from "../services/serviceCommands";

let frames: FrameRequestCallback[] = [];
function flush() { act(() => { const pending = frames; frames = []; pending.forEach(callback => callback(0)); }); }
afterEach(() => { cleanup(); activityHub.resetForTests(); localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); frames = []; });
function Surface({ client, strip }: { client: StudioClient; strip?: boolean }) {
  const { layout } = useDock();
  return <>
    <div className="adaptive-workbench" data-dock-window="main-surface"><div className="convo-wrap"><DockRail mode={layout.rail.mode} /></div><DockGroupRegion region="right" visible={layout.right.visible} /></div>
    <DockFloatingLayer />
    <BackgroundTasksDock stripHost={strip ? document.getElementById("job-strip") : null} client={client} scopeKey="preview-task-test" available={false} jobsReady={false} workbenchVisible canListServices={false} canStopServices={false} canCancelJobs={false} />
  </>;
}
function setup(collapsed = false, manager?: WorkbenchWindows, strip = false) {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("PointerEvent", class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
  });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    return new DOMRect(0, 0, this.matches(".adaptive-workbench,.convo-wrap") ? 1400 : 320, this.matches(".adaptive-workbench,.convo-wrap") ? 900 : 280);
  });
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([new DOMRect(0, 0, 320, 280)] as unknown as DOMRectList);
  const store = new DockStore(null);
  const focus = manager?.focus ?? new WindowFocusStore();
  if (manager) store.bindWindows(manager, "task-chat", "Task conversation");
  focus.register("main-surface", { ownerId: "task-chat", surface: document, floating: false });
  focus.activate("main-surface");
  store.dispatch({ type: "move", panels: ["jobs"], target: { region: "rail" } });
  store.dispatch({ type: "railMode", mode: "expanded" });
  store.dispatch({ type: "card", panel: "jobs", collapsed });
  const client = { command: vi.fn() } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><WindowFocusContext.Provider value={focus}><DockProvider definitions={WORKBENCH_PANELS} store={store}><Surface client={client} strip={strip} /></DockProvider></WindowFocusContext.Provider></PreviewModeProvider></I18nProvider>);
  flush(); flush();
  return { store, client, focus };
}
it("preserves an explicitly hidden saved background task layout", () => {
  const old = createDefaultLayout();
  old.rail.panels = old.rail.panels.filter(panel => panel !== "jobs");
  old.hidden.jobs = { region: "float" };
  old.rail.mode = "compact";
  old.rail.lastMode = "compact";
  const restored = normalizeLayout(old);
  expect(restored.rail).toEqual(old.rail);
  expect(restored.left).toEqual(old.left);
  expect(restored.right).toEqual(old.right);
  expect(restored.floats).toEqual(old.floats);
  expect(locatePanel(restored, "jobs")).toBeUndefined();
  expect(restored.hidden.jobs?.region).toBe("float");
});
it("publishes collapsed and icon summaries before the body is ever mounted", () => {
  const { store, client } = setup(true);
  expect(document.querySelector(".background-tasks")).toBeNull();
  expect(Array.from(document.querySelectorAll(".dock-status-summary")).some(node => node.getAttribute("aria-label")?.startsWith("Background tasks"))).toBe(true);
  act(() => store.dispatch({ type: "railMode", mode: "compact" }));
  flush(); flush();
  expect(document.querySelector(".background-tasks")).toBeNull();
  expect(document.querySelector(".dock-meter-badge")?.textContent).toMatch(/\d/);
  expect(client.command).not.toHaveBeenCalled();
});
function TaskSummary() {
  return <DockMeterSummary meter={usePanelMeter("jobs")} />;
}

it("refreshes a folded native-window summary while the main document is hidden", async () => {
  vi.useFakeTimers();
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const nativeDocument = frame.contentDocument!;
  let nativeHidden = false;
  vi.spyOn(nativeDocument, "hidden", "get").mockImplementation(() => nativeHidden);
  const web = { name: "native-web", instanceId: "native-web:one", ownerId: "native-session", state: "ready" as const, startedAt: 1000, restartCount: 0, outputBytes: 0, mode: "session" as const };
  const read = vi.spyOn(serviceCommands, "invokeServiceCommand").mockResolvedValue({ enabled: true, services: [web] });
  const store = new DockStore(null);
  store.dispatch({ type: "card", panel: "jobs", collapsed: true });
  const client = { command: vi.fn() } as unknown as StudioClient;
  try {
    render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><DockProvider definitions={WORKBENCH_PANELS} store={store}><SurfaceProvider document={nativeDocument}>
      <TaskSummary />
      <BackgroundTasksDock client={client} sessionId="native-session" scopeKey="native-summary" available jobsReady={false} workbenchVisible canListServices canStopServices={false} canCancelJobs={false} />
    </SurfaceProvider></DockProvider></PreviewModeProvider></I18nProvider>);
    await act(async () => {});
    expect(document.querySelector(".background-tasks")).toBeNull();
    expect(read).toHaveBeenCalledWith(client, "services.list", {});
    expect(screen.getByLabelText(/Background tasks.*1 活动/)).toBeTruthy();

    read.mockResolvedValue({ enabled: true, services: [{ ...web, state: "exited", exitedAt: 5000, exitCode: 0 }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(4000); });
    expect(screen.getByLabelText(/Background tasks.*1 结束/)).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(2);
    act(() => { nativeHidden = true; nativeDocument.dispatchEvent(new Event("visibilitychange")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(8000); });
    expect(read).toHaveBeenCalledTimes(2);
    await act(async () => { nativeHidden = false; nativeDocument.dispatchEvent(new Event("visibilitychange")); });
    expect(read).toHaveBeenCalledTimes(3);
  } finally { cleanup(); frame.remove(); }
});

it("dismisses only the failed service launch across polls and renderer restarts", async () => {
  vi.useFakeTimers();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const syncAttention = vi.fn();
  vi.stubGlobal("ompStudioChrome", { syncAttention });
  const client = { command: vi.fn() } as unknown as StudioClient;
  const service = {
    name: "notes-preview", instanceId: "web:one", ownerId: "notes", state: "exited" as const,
    startedAt: 1000, exitedAt: 36600, exitCode: 1, restartCount: 0, outputBytes: 0, mode: "session" as const,
  };
  const read = vi.spyOn(serviceCommands, "invokeServiceCommand").mockResolvedValue({ enabled: true, services: [service] });
  const store = new DockStore(null);
  store.dispatch({ type: "card", panel: "jobs", collapsed: true });
  const ui = (scopeKey: string, lang: "zh" | "en") => (
    <I18nProvider forcedLanguage={lang}><PreviewModeProvider switchEnabled={false}>
      <ActivityCenter />
      <DockProvider definitions={WORKBENCH_PANELS} store={store}>
        <TaskSummary />
        <BackgroundTasksDock client={client} sessionId="notes" scopeKey={scopeKey} available jobsReady={false}
          workbenchVisible canListServices canStopServices={false} canCancelJobs={false} />
      </DockProvider>
    </PreviewModeProvider></I18nProvider>
  );
  try {
    const view = render(ui("epoch-1", "zh"));
    await act(async () => {});
    const trigger = screen.getByRole("button", { name: /后台活动与通知/ });
    fireEvent.click(trigger);
    expect(screen.getByText("notes-preview")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /后台活动/ }).textContent).toBe("后台活动1");
    expect(screen.getByText("35s")).toBeTruthy();
    view.rerender(ui("epoch-1", "en"));
    expect(screen.getByRole("button", { name: "Dismiss failure for notes-preview" })).toBeTruthy();
    view.rerender(ui("epoch-1", "zh"));
    fireEvent.click(screen.getByRole("button", { name: "忽略「notes-preview」的本次失败" }));
    expect(screen.getByText("当前没有进行中的后台任务")).toBeTruthy();
    expect(trigger.querySelector(".ac-trigger-badges")).toBeNull();
    expect(syncAttention).toHaveBeenLastCalledWith(expect.objectContaining({ errorCount: 0 }));
    // History stays available in the original dock, without a stop or delete.
    expect(screen.getByLabelText(/Background tasks.*1 失败/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(activityHub.getSnapshot().errorCount).toBe(0);
    view.unmount();
    activityHub.resetForTests();
    render(ui("epoch-2", "zh"));
    await act(async () => {});
    expect(read).toHaveBeenCalledTimes(3);
    expect(activityHub.getSnapshot().backgroundTasks).toHaveLength(0);
    read.mockResolvedValue({ enabled: true, services: [{ ...service, instanceId: "web:two", state: "failed" }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(16_000); });
    expect(activityHub.getSnapshot().errorCount).toBe(1);
    expect(read.mock.calls.every(([, kind]) => kind === "services.list")).toBe(true);
    expect(client.command).not.toHaveBeenCalled();
  } finally {
    for (const key of Object.keys(localStorage)) if (key.startsWith(SERVICE_DISMISSAL_PREFIX)) localStorage.removeItem(key);
  }
});

it("shows an unreadable folded summary for an unavailable session instead of loading", () => {
  const source: BackgroundTasksSource = { rows: [], jobsReady: false, servicesState: "unavailable", servicesError: "", pending: new Set(), actionErrors: new Map(), refresh: vi.fn(async () => {}), stop: vi.fn(async () => {}), canStop: () => false };
  render(<DockMeterSummary meter={buildBackgroundTasksMeter(source, { available: false, preview: false, marks: false, zh: true })} />);
  expect(screen.getByText("不可读取")).toBeTruthy();
  expect(screen.queryByText("读取中")).toBeNull();
});

it("opens selected details beside the retained card and shares service stop state", () => {
  const { store, client } = setup();
  const card = document.querySelector<HTMLElement>(".background-tasks.is-card")!;
  expect(card).toBeTruthy();
  const before = Number(card.querySelector(".bt-activity b")!.textContent);
  fireEvent.click(card.querySelector<HTMLButtonElement>(".bt-row[data-kind='service'] .bt-task-main")!);
  flush(); flush();
  expect(store.getSnapshot().layout.rail.panels).toContain("jobs");
  expect(store.getSnapshot().layout.right.groups.some(group => group.panels.some(id => panelBaseId(id) === "jobs"))).toBe(true);
  expect(store.getSnapshot().layout.floats).toHaveLength(0);
  const full = document.querySelector<HTMLElement>(".background-tasks:not(.is-card)")!;
  expect(full).toBeTruthy();
  expect(full.querySelector(".bt-detail")!.textContent).toContain("preview-web");
  fireEvent.click(card.querySelector<HTMLButtonElement>(".bt-row[data-kind='service'] .bt-stop")!);
  fireEvent.click(within(screen.getByRole("dialog", { name: "停止服务" })).getByRole("button", { name: "停止服务" }));
  expect(Number(card.querySelector(".bt-activity b")!.textContent)).toBe(before - 1);
  expect(full.querySelector(".bt-activity b")!.textContent).toBe(String(before - 1));
  expect(full.querySelector(".bt-detail-summary")!.textContent).toContain("已退出");
  expect(client.command).not.toHaveBeenCalled();
});

it("bulk stop updates every surface and leaves only the recent group in the card", async () => {
  const { client } = setup();
  const card = document.querySelector<HTMLElement>(".background-tasks.is-card")!;
  fireEvent.click(card.querySelector<HTMLButtonElement>(".bt-row[data-kind='job'] .bt-task-main")!);
  flush(); flush();
  const full = document.querySelector<HTMLElement>(".background-tasks:not(.is-card)")!;
  await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "全部停止" })); });
  expect(card.querySelector(".bt-toolbar")).toBeNull();
  expect(card.querySelector(".bt-empty")).toBeNull();
  expect(full.querySelector(".bt-activity")).toBeNull();
  expect(full.querySelector(".bt-detail-summary")!.textContent).toContain("已取消");
  fireEvent.click(within(card).getByRole("button", { name: /最近已结束/ }));
  expect(card.querySelectorAll(".bt-row").length).toBeGreaterThan(0);
  expect(card.querySelector(".bt-stop")).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
});

const rightJobs = (store: DockStore) => store.getSnapshot().layout.right.groups.flatMap(group => group.panels).filter(id => panelBaseId(id) === "jobs");
const cardJob = (index = 0) => document.querySelectorAll<HTMLButtonElement>(".background-tasks.is-card .bt-row[data-kind='job'] .bt-task-main")[index]!;
const panelBody = (id: string) => document.querySelector<HTMLElement>(`[data-panel="${id}"] .background-tasks`)!;
function clickCardJob(index = 0) {
  const button = cardJob(index);
  fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 300, clientY: 120 });
  fireEvent.click(button, { detail: 1 });
  flush(); flush();
}

it("keeps a real shell job visible when another process sorts above this session's main agent", () => {
  const strip = document.createElement("div");
  const store = new DockStore(null);
  const snapshot = {
    agents: [{ kind: "main", agentId: "11388", peer: true }, { kind: "main", agentId: "Main" }],
    jobs: [
      { jobId: "build", generation: 1, ownerAgentId: "Main", type: "bash", label: "Build", status: "running", latestLine: "module 3" },
      { jobId: "other", generation: 1, ownerAgentId: "11388", type: "bash", label: "Other session", status: "running" },
    ],
  } as unknown as OperatorStateSnapshot;
  render(<I18nProvider forcedLanguage="en"><DockProvider definitions={WORKBENCH_PANELS} store={store}>
    <BackgroundTasksDock stripHost={strip} snapshot={snapshot} sessionId="local" scopeKey="local" available jobsReady workbenchVisible
      canListServices={false} canStopServices={false} canCancelJobs={false} />
  </DockProvider></I18nProvider>);
  expect(strip.textContent).toContain("module 3");
  expect(strip.textContent).not.toContain("Other session");
});

it("opens the clicked strip job, reuses its details from the context menu and shares cancellation with the card", () => {
  render(<div id="job-strip" />);
  const { store, client } = setup(false, undefined, true);
  const strip = document.getElementById("job-strip")!;
  const row = (name: string) => within(strip).getByText(name).closest("button")!;
  fireEvent.click(row("tsc -b --watch")); flush(); flush();
  const id = rightJobs(store)[0]!;
  const detail = panelBody(id);
  expect(detail.querySelector(".bt-detail h3")?.textContent).toBe("tsc -b --watch");
  expect(detail.querySelector(".ji-output")?.textContent).toContain("Found 0 errors");
  fireEvent.contextMenu(row("rg | sed | sort"));
  fireEvent.click(within(strip).getAllByRole("menuitem")[0]!); flush(); flush();
  expect(rightJobs(store)).toEqual([id]);
  expect(detail.querySelector(".bt-detail h3")?.textContent).toBe("rg | sed | sort");
  fireEvent.contextMenu(row("rg | sed | sort"));
  fireEvent.click(within(strip).getAllByRole("menuitem")[1]!); flush(); flush();
  expect(strip.textContent).not.toContain("rg | sed | sort");
  expect(detail.querySelector(".bt-detail-summary")?.textContent).toContain("已取消");
  expect(client.command).not.toHaveBeenCalled();
});

it("switches different tasks inside one right-side page without opening a float", () => {
  const { store } = setup();
  clickCardJob();
  const id = rightJobs(store)[0]!;
  const body = panelBody(id);
  expect(body.querySelector(".bt-detail h3")!.textContent).toBe("bunx tsc --noEmit");
  clickCardJob(1);
  expect(rightJobs(store)).toEqual([id]);
  expect(panelBody(id)).toBe(body);
  expect(body.querySelector(".bt-detail h3")!.textContent).toBe("npm run check -- --only renderer");
  expect(store.getSnapshot().layout.floats).toHaveLength(0);
});

it("keeps using the focused other window even though the card click focuses the conversation", () => {
  const manager = new WorkbenchWindows();
  const { store, focus } = setup(false, manager);
  act(() => store.openIn("jobs", { region: "float" })); flush(); flush();
  const group = store.getSnapshot().layout.floats.find(group => panelBaseId(group.active) === "jobs")!;
  const body = panelBody(group.active);
  act(() => manager.activate(store.windowId(group.id)));
  expect(focus.getSnapshot().activeId).toBe(store.windowId(group.id));
  const button = cardJob(1);
  fireEvent.pointerDown(button, { button: 0, pointerId: 1, clientX: 300, clientY: 120 });
  // Fixed portal hosts omit the conversation wrapper; model its normal focus activation.
  act(() => focus.activate("main-surface"));
  expect(focus.getSnapshot().activeId).toBe("main-surface");
  fireEvent.click(button, { detail: 1 }); flush(); flush();
  expect(rightJobs(store)).toHaveLength(0);
  expect(store.getSnapshot().layout.floats).toHaveLength(1);
  expect(panelBody(group.active)).toBe(body);
  expect(body.querySelector(".bt-detail h3")!.textContent).toBe("npm run check -- --only renderer");
});

it("creates a right-side twin instead of moving an unfocused background task window", () => {
  const { store, focus } = setup();
  act(() => store.openIn("jobs", { region: "float" })); flush(); flush();
  const group = store.getSnapshot().layout.floats.find(group => panelBaseId(group.active) === "jobs")!;
  const before = { id: group.id, active: group.active, rect: { ...group.rect } };
  act(() => focus.activate("main-surface"));
  clickCardJob();
  expect(rightJobs(store)).toHaveLength(1);
  expect(rightJobs(store)[0]).not.toBe(before.active);
  const retained = store.getSnapshot().layout.floats.find(value => value.id === before.id)!;
  expect(retained.active).toBe(before.active);
  expect(retained.rect).toEqual(before.rect);
  expect(panelBody(rightJobs(store)[0]!).querySelector(".bt-detail h3")!.textContent).toBe("bunx tsc --noEmit");
});

it("always prefers the existing right-side page over a focused float", () => {
  const { store, focus } = setup();
  act(() => store.openIn("jobs", { region: "float" })); flush(); flush();
  const floating = store.getSnapshot().layout.floats.find(group => panelBaseId(group.active) === "jobs")!;
  act(() => store.openIn("jobs", { region: "right" })); flush(); flush();
  const id = rightJobs(store)[0]!;
  const body = panelBody(id);
  act(() => focus.activate(store.windowId(floating.id), null));
  clickCardJob(1);
  expect(rightJobs(store)).toEqual([id]);
  expect(panelBody(id)).toBe(body);
  expect(body.querySelector(".bt-detail h3")!.textContent).toBe("npm run check -- --only renderer");
  expect(store.getSnapshot().layout.floats).toHaveLength(1);
});

it("reveals and switches the same right-side page when its region is hidden", () => {
  const { store } = setup();
  act(() => store.openIn("jobs", { region: "right" })); flush(); flush();
  const id = rightJobs(store)[0]!;
  act(() => store.dispatch({ type: "region", region: "right", visible: false })); flush();
  clickCardJob(1);
  expect(store.getSnapshot().layout.right.visible).toBe(true);
  expect(rightJobs(store)).toEqual([id]);
  expect(panelBody(id).querySelector(".bt-detail h3")!.textContent).toBe("npm run check -- --only renderer");
  expect(store.getSnapshot().layout.floats).toHaveLength(0);
});

it("does not restore a minimized other window instead of opening the right sidebar", () => {
  const { store } = setup();
  act(() => store.openIn("jobs", { region: "float" })); flush(); flush();
  const floating = store.getSnapshot().layout.floats.find(group => panelBaseId(group.active) === "jobs")!;
  act(() => store.dispatch({ type: "float", groupId: floating.id, minimized: true })); flush();
  clickCardJob();
  expect(rightJobs(store)).toHaveLength(1);
  expect(store.getSnapshot().layout.floats.find(group => group.id === floating.id)?.minimized).toBe(true);
});

it("routes session-scoped focusRequest only to the matching real dock, ignoring preview and draft docks", () => {
  const root = new DockStore(null);
  const previewStore = root.fork({ target: "local", project: "ws-1", session: "s-target" }, true);
  const draftStore = root.fork({ target: "local", project: "ws-1", session: "draft:1", draft: true }, false);
  const targetStore = root.fork({ target: "local", project: "ws-1", session: "s-target" }, false);
  const focus = new WindowFocusStore();
  const client = { command: vi.fn() } as unknown as StudioClient;

  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <WindowFocusContext.Provider value={focus}>
          <PreviewSurface preview>
            <DockProvider definitions={WORKBENCH_PANELS} store={previewStore}>
              <BackgroundTasksDock client={client} sessionId="s-target" scopeKey="preview:ws-1:s-target" available={false} jobsReady={false} workbenchVisible={false} canListServices={false} canStopServices={false} canCancelJobs={false} />
            </DockProvider>
          </PreviewSurface>
          <PreviewSurface preview={false}>
            <DockProvider definitions={WORKBENCH_PANELS} store={draftStore}>
              <BackgroundTasksDock client={client} scopeKey="real:ws-1:draft" available={false} jobsReady={false} workbenchVisible={false} canListServices={false} canStopServices={false} canCancelJobs={false} />
            </DockProvider>
            <DockProvider definitions={WORKBENCH_PANELS} store={targetStore}>
              <BackgroundTasksDock client={client} sessionId="s-target" scopeKey="real:ws-1:s-target" available={false} jobsReady={false} workbenchVisible={false} canListServices={false} canStopServices={false} canCancelJobs={false} />
            </DockProvider>
          </PreviewSurface>
        </WindowFocusContext.Provider>
      </PreviewModeProvider>
    </I18nProvider>,
  );

  act(() => {
    activityHub.requestFocus({
      kind: "background-task",
      itemKey: "job:build:1",
      targetId: null,
      sessionId: "s-target",
      workspaceId: "ws-1",
    });
  });

  expect(activityHub.getFocusRequest()).toBeNull();
  expect(rightJobs(previewStore)).toHaveLength(0);
  expect(rightJobs(draftStore)).toHaveLength(0);
  expect(rightJobs(targetStore)).toHaveLength(1);
});
