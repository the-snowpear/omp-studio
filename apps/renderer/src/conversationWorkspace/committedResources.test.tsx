import { act, cleanup, render } from "@testing-library/react";
import { Suspense, StrictMode, useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { canDeferMainSwitch, CommittedConversationResources } from "./Workspace";
import { DocumentHosts } from "./hosts";
import { DockStore } from "../dock/store";
import { ConversationWorkspaceStore } from "./store";
import type { ConversationDocument } from "./model";
import { nextConversationOwner, SessionPresentation, SessionSurface } from "./SessionSurface";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("keeps first-send state for a resolved draft and resets it when a known project changes", () => {
  const initial: ReturnType<typeof nextConversationOwner> = { documentId: "draft", targetId: null, workspaceId: undefined, revision: 0 };
  function Session({ owner }: { owner: string }) {
    const [firstOwner] = useState(owner);
    return <SessionPresentation><input aria-label="first-send owner" value={firstOwner} readOnly /></SessionPresentation>;
  }
  function View({ workspaceId }: { workspaceId?: string }) {
    const [previous, setOwner] = useState(initial);
    const owner = nextConversationOwner(previous, "draft", null, workspaceId);
    if (owner !== previous) setOwner(owner);
    return <SessionSurface><Session key={owner.revision} owner={workspaceId ?? "unbound"} /></SessionSurface>;
  }
  const rendered = render(<View />);
  const input = rendered.getByRole("textbox");
  rendered.rerender(<View workspaceId="project-a" />);
  expect(input).toHaveProperty("value", "unbound");
  rendered.rerender(<View workspaceId="project-b" />);
  expect(rendered.getByRole("textbox")).toBe(input);
  expect(input).toHaveProperty("value", "project-b");
});

it("replaces session state while keeping the presentation DOM through a suspended handoff", async () => {
  let suspend = false;
  let ready!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  function Session({ owner }: { owner: string }) {
    const [draft, setDraft] = useState(owner);
    if (suspend) throw pending;
    return <SessionPresentation><input aria-label="draft" value={draft} onChange={event => setDraft(event.target.value)} /></SessionPresentation>;
  }
  const tree = (owner: string) => <SessionSurface><Suspense fallback={null}><Session key={owner} owner={owner} /></Suspense></SessionSurface>;
  const rendered = render(tree("A"));
  const editor = rendered.getByRole("textbox");
  suspend = true;
  rendered.rerender(tree("B"));
  expect(rendered.getByRole("textbox")).toBe(editor);
  suspend = false;
  await act(async () => { ready(); });
  expect(rendered.getByRole("textbox")).toBe(editor);
  expect(editor).toHaveProperty("value", "B");
});

it("rebinds one view host and dock while replacing the committed document", async () => {
  const hosts = new DocumentHosts(), dock = new DockStore(null);
  const fork = vi.spyOn(dock, "fork");
  const record = (id: string): ConversationDocument => ({ id, ref: { targetId: null, sessionId: id }, title: id });
  const resources: unknown[] = [];
  const tree = (id: string) => <CommittedConversationResources record={record(id)} viewId="main" hosts={hosts} dock={dock} preview={false}>{value => { resources.push(value); return <span>{id}</span>; }}</CommittedConversationResources>;
  const view = render(tree("A"));
  const first = resources.at(-1) as { host: unknown; localDock: unknown };
  view.rerender(tree("B"));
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
  const hosts = new DocumentHosts(), dock = new DockStore(null);
  const acquire = vi.spyOn(hosts, "get"), fork = vi.spyOn(dock, "fork");
  const record: ConversationDocument = { id: "abandoned", ref: { targetId: null, sessionId: "a" }, title: "A" };
  const pending = new Promise<void>(() => {});
  function Pending(): never { throw pending; }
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
