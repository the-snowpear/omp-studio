import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { startTransition, Suspense, StrictMode, useLayoutEffect, useMemo } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { afterEach, expect, it, vi } from "vitest";
import { canDeferMainSwitch, CommittedConversationResources } from "./Workspace";
import { DocumentHosts } from "./hosts";
import { useConversationLayoutLocked } from "./Context";
import { DockStore } from "../dock/store";
import { ConversationWorkspaceStore } from "./store";
import { conversationDocumentMemoryKey, type ConversationDocument } from "./model";
import { useOwnerState } from "./SessionSurface";
import { ExecutionTargetScope, ExecutionTargets, useTargetMemory } from "../workspaces/ExecutionTargets";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("adopts an unbound draft and restores each project's own text after switching away and back", () => {
  const store = new ConversationWorkspaceStore(null), client = {} as StudioClient;
  const view = store.getSnapshot().activeViewId!;
  const current = () => store.documentFor(view)!;
  function Editor() {
    const [draft, setDraft] = useTargetMemory("test-draft", () => "");
    return <input aria-label="draft" value={draft} onChange={event => setDraft(event.target.value)} />;
  }
  const tree = () => <ExecutionTargets client={client}>{() => <ExecutionTargetScope id={null} memoryKey={conversationDocumentMemoryKey(current())}><Editor /></ExecutionTargetScope>}</ExecutionTargets>;
  const rendered = render(tree());
  const input = rendered.getByRole("textbox");
  fireEvent.change(input, { target: { value: "project P draft" } });
  const move = (workspaceId: string) => {
    store.updateDocument(current().id, { ref: { ...current().ref, workspaceId } });
    rendered.rerender(tree());
  };
  move("P");
  expect(input).toHaveProperty("value", "project P draft");
  move("Q");
  expect(input).toHaveProperty("value", "");
  fireEvent.change(input, { target: { value: "project Q draft" } });
  const inQ = current().ref;
  store.open({ targetId: null, sessionId: "other" }); rendered.rerender(tree());
  expect(input).toHaveProperty("value", "");
  store.open(inQ); rendered.rerender(tree());
  expect(input).toHaveProperty("value", "project Q draft");
  move("P");
  expect(input).toHaveProperty("value", "project P draft");
  expect(rendered.getByRole("textbox")).toBe(input);
});

it("replaces session state while keeping the presentation DOM through a suspended handoff", async () => {
  let suspend = false;
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  const callbacks = new Map<string, (text: string) => void>();
  function Session({ owner }: { owner: string }) {
    const scope = useMemo(() => ({}), [owner]);
    const [draft, setDraft] = useOwnerState(scope, owner);
    callbacks.set(owner, setDraft);
    if (suspend) throw pending;
    return <input aria-label="draft" value={draft} onChange={event => setDraft(event.target.value)} />;
  }
  const tree = (owner: string) => <Suspense fallback={null}><Session owner={owner} /></Suspense>;
  const rendered = render(tree("A"));
  const editor = rendered.getByRole("textbox");
  suspend = true;
  act(() => startTransition(() => rendered.rerender(tree("B"))));
  expect(rendered.getByRole("textbox")).toBe(editor);
  suspend = false;
  await act(async () => { ready(); });
  expect(rendered.getByRole("textbox")).toBe(editor);
  act(() => callbacks.get("A")!("late result"));
  expect(editor).toHaveProperty("value", "B");
});

it("rebinds one view host and dock while replacing the committed document", async () => {
  const hosts = new DocumentHosts(), dock = new DockStore(null);
  const fork = vi.spyOn(dock, "fork");
  const record = (id: string): ConversationDocument => ({ id, ref: { targetId: null, sessionId: id }, title: id });
  const resources: unknown[] = [];
  const commits: string[][] = [];
  function Body({ selected, bound, host }: { selected: string; bound: string; host: HTMLElement }) {
    useLayoutEffect(() => { commits.push([selected, bound, host.dataset.conversationDocument!]); });
    return <span>{bound}</span>;
  }
  const tree = (id: string) => <CommittedConversationResources record={record(id)} viewId="main" hosts={hosts} dock={dock} preview={false}>{(value, bound) => {
    resources.push(value);
    return <Body selected={id} bound={bound.id} host={value.host.element} />;
  }}</CommittedConversationResources>;
  const view = render(tree("A"));
  const first = resources.at(-1) as { host: unknown; localDock: unknown };
  view.rerender(tree("B"));
  expect(commits.find(([selected]) => selected === "B")).toEqual(["B", "B", "B"]);
  const last = resources.at(-1) as typeof first;
  expect(last.host).toBe(first.host);
  expect(last.localDock).toBe(first.localDock);
  expect(fork).toHaveBeenCalledOnce();
  expect(hosts.existing("A")).toBeUndefined();
  expect(hosts.existing("B")).toBe(last.host);
  view.unmount();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(hosts.getDiagnostics(true)).toMatchObject({ hosts: 0, detachedNodes: 0 });
  dock.dispose();
});

it("defers main-slot selection but applies draft binding and MDI moves synchronously", () => {
  const store = new ConversationWorkspaceStore(null);
  const initial = store.getSnapshot();
  const id = store.open({ targetId: null, workspaceId: "project", draftId: "draft" });
  const draft = store.getSnapshot();
  expect(canDeferMainSwitch(draft, initial)).toBe(true);
  store.updateDocument(store.documentFor(id)!.id, { ref: { targetId: null, workspaceId: "project", sessionId: "created" } });
  const created = store.getSnapshot();
  expect(canDeferMainSwitch(created, draft)).toBe(false);
  store.float(id);
  const floating = store.getSnapshot();
  expect(canDeferMainSwitch(floating, created)).toBe(false);
  store.dock(id);
  expect(canDeferMainSwitch(store.getSnapshot(), floating)).toBe(false);
  store.flush();
});

it("does not retain hosts or dock handles from an abandoned selection render", async () => {
  const workspace = new ConversationWorkspaceStore(null), hosts = workspace.hosts, dock = new DockStore(null);
  const acquire = vi.spyOn(hosts, "get"), fork = vi.spyOn(dock, "fork");
  const record: ConversationDocument = { id: "abandoned", ref: { targetId: null, sessionId: "a" }, title: "A" };
  const pending = new Promise<void>(() => {});
  function Pending(): never { useConversationLayoutLocked(workspace, record.id); throw pending; }
  const view = render(<Suspense fallback={<span>Waiting</span>}><CommittedConversationResources record={record} hosts={hosts} dock={dock} preview={false}>{() => null}</CommittedConversationResources><Pending /></Suspense>);
  view.rerender(<span>Selected another session</span>);
  await act(async () => {});
  expect(acquire).not.toHaveBeenCalled();
  expect(fork).not.toHaveBeenCalled();
  expect(hosts.getDiagnostics(true)).toMatchObject({ hosts: 0, detachedNodes: 0 });
  dock.dispose();
});

it("retains committed resources through StrictMode replay and releases them on close", async () => {
  const hosts = new DocumentHosts(), dock = new DockStore(null);
  const fork = vi.spyOn(dock, "fork");
  const record: ConversationDocument = { id: "committed", ref: { targetId: null, sessionId: "a" }, title: "A" };
  const view = render(<StrictMode><CommittedConversationResources record={record} hosts={hosts} dock={dock} preview={false}>{() => <span>Committed</span>}</CommittedConversationResources></StrictMode>);
  expect(fork).toHaveBeenCalledOnce();
  const dispose = vi.spyOn(fork.mock.results[0]!.value as DockStore, "dispose");
  view.unmount();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(dispose).toHaveBeenCalledOnce();
  expect(hosts.getDiagnostics(true)).toMatchObject({ hosts: 0, detachedNodes: 0 });
  dock.dispose();
});
