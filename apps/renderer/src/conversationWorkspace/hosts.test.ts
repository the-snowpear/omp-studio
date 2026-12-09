import { expect, it } from "vitest";
import { DocumentHosts } from "./hosts";

it("releases a departed conversation's DOM and ignores late slot cleanup", () => {
  const hosts = new DocumentHosts();
  const host = hosts.get("departed");
  host.element.append(document.createElement("textarea"));
  const release = hosts.retain("departed");
  const detach = hosts.attach("departed", document.createElement("div"));
  release(); detach();
  expect(hosts.getDiagnostics(true)).toEqual({ hosts: 0, viewHosts: 0, detachedHosts: 0, detachedNodes: 0 });
  expect(host.element.parentElement).toBeNull();
});

it("captures reading state before removing a conversation portal", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const detach = hosts.attach("reading", slot), host = hosts.get("reading");
  let connected = false;
  const off = hosts.onBeforeDetach("reading", () => { connected = host.element.isConnected; });
  detach(); off(); slot.remove();
  expect(connected).toBe(true);
  expect(host.element.isConnected).toBe(false);
});

it("an old deferred cleanup does not release a reopened conversation", () => {
  const hosts = new DocumentHosts();
  const oldRelease = hosts.retain("reopened");
  const host = hosts.get("reopened");
  const newRelease = hosts.retain("reopened");
  const slot = document.createElement("div");
  hosts.attach("reopened", slot);
  oldRelease();
  expect(slot.firstChild).toBe(host.element);
  expect(hosts.getDiagnostics().hosts).toBe(1);
  newRelease();
  expect(slot.childElementCount).toBe(0);
  expect(hosts.getDiagnostics().hosts).toBe(0);
});

it("keeps one view's editor while rebinding its document and ignores departed slot cleanup", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const oldSlotCleanup = hosts.attach("first", slot);
  const host = hosts.bindView("main-view", "first"), release = hosts.retainView("main-view");
  const editor = document.createElement("textarea"); editor.value = "draft";
  host.element.append(editor);
  let captured = false;
  hosts.onBeforeDetach("first", () => { captured = editor.isConnected && editor.value === "draft"; });
  hosts.captureViewReading("main-view");
  const nextSlotCleanup = hosts.attach("next", slot);
  const next = hosts.bindView("main-view", "next");
  oldSlotCleanup();
  expect(captured).toBe(true);
  expect(next).toBe(host);
  expect(next.element.firstChild).toBe(editor);
  expect(editor.isConnected).toBe(true);
  expect(next.element.dataset.conversationDocument).toBe("next");
  expect(hosts.existing("first")).toBeUndefined();
  expect(hosts.getDiagnostics(true)).toEqual({ hosts: 1, viewHosts: 1, detachedHosts: 0, detachedNodes: 0 });
  release(); nextSlotCleanup(); slot.remove();
  expect(hosts.getDiagnostics(true)).toEqual({ hosts: 0, viewHosts: 0, detachedHosts: 0, detachedNodes: 0 });
});

it("keeps a former document's independent tools separate from the rebound view", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const first = hosts.bindView("view", "first"), release = hosts.retainView("view");
  hosts.attach("first", slot);
  const next = hosts.bindView("view", "next");
  hosts.attach("next", slot);
  const tools = hosts.get("first"), releaseTools = hosts.retain("first");
  expect(tools).not.toBe(first);
  expect(next).toBe(first);
  releaseTools();
  expect(hosts.existing("next")).toBe(next);
  expect(next.element.isConnected).toBe(true);
  release(); slot.remove();
});

it("keeps the focused editor connected throughout a main-slot document change", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const detach = hosts.attachView("main", slot);
  const host = hosts.bindView("main", "first"), release = hosts.retainView("main");
  const editor = document.createElement("textarea");
  host.element.append(editor);
  editor.focus();
  const changes = new MutationObserver(() => {});
  changes.observe(slot, { childList: true });
  hosts.bindView("main", "second");
  expect(changes.takeRecords()).toEqual([]);
  expect(document.activeElement).toBe(editor);
  changes.disconnect(); detach(); release(); slot.remove();
});

it("a replaced view or tool-owner cleanup cannot remove the successor view host", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const releaseTools = hosts.retain("document"); hosts.get("document");
  const first = hosts.bindView("view", "document"), releaseOld = hosts.retainView("view");
  const releaseNew = hosts.retainView("view");
  hosts.attach("document", slot);
  releaseTools(); releaseOld();
  expect(hosts.existing("document")).toBe(first);
  expect(first.element.isConnected).toBe(true);
  releaseNew(); slot.remove();
  expect(hosts.getDiagnostics(true)).toEqual({ hosts: 0, viewHosts: 0, detachedHosts: 0, detachedNodes: 0 });
});

it("reopening a tool-owned document fences the closed view's delayed release", () => {
  const hosts = new DocumentHosts(), slot = document.createElement("div");
  document.body.append(slot);
  const host = hosts.bindView("closed", "document"), releaseClosed = hosts.retainView("closed");
  hosts.attach("document", slot);
  expect(hosts.bindView("reopened", "document")).toBe(host);
  const releaseReopened = hosts.retainView("reopened");
  releaseClosed();
  expect(host.element.isConnected).toBe(true);
  expect(hosts.getDiagnostics().viewHosts).toBe(1);
  releaseReopened(); slot.remove();
  expect(hosts.getDiagnostics(true)).toEqual({ hosts: 0, viewHosts: 0, detachedHosts: 0, detachedNodes: 0 });
});
