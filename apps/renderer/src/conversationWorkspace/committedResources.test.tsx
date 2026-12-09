import { act, cleanup, render } from "@testing-library/react";
import { Suspense, StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { canDeferMainSwitch, CommittedConversationResources } from "./Workspace";
import { DocumentHosts } from "./hosts";
import { DockStore } from "../dock/store";
import { ConversationWorkspaceStore } from "./store";
import type { ConversationDocument } from "./model";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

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
