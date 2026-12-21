import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ClientEvent, StudioClient, WorkspaceFileInfo } from "@omp-studio/client-contract";
import { replaceDraft } from "../test/fileDraft";
import { FileDocument } from "./fileDocuments";
import { notifyFileEvent } from "./fileChangeCoordinator";

const documents: FileDocument[] = [];
const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  documents.splice(0).forEach(doc => doc.dispose());
  vi.useRealTimers();
});
const tool = (path: string) => ({
  kind: "conversation.changed", update: { kind: "conversation.tool.completed", result: { toolName: "edit",
    changesSummary: { state: "confirmed", files: [{ op: "update", path }] } } },
}) as unknown as ClientEvent;
const git = { kind: "git.repository.changed", repository: { workspaceId: "w", reason: "external" } } as ClientEvent;
function fixture() {
  const listeners = new Set<(event: ClientEvent) => void>();
  const files = new Map<string, WorkspaceFileInfo>();
  const inspect = vi.fn(async (path: string): Promise<WorkspaceFileInfo> => files.get(path)!);
  const client = {
    query: async (name: string, { path }: { path: string }) => name.endsWith(".inspect") ? inspect(path)
      : { text: files.get(path)!.version, file: files.get(path), encoding: "utf8", bom: false, lineEnding: "lf" },
    subscribe: (_: unknown, listener: (event: ClientEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as StudioClient;
  const open = async (path: string, workspace = "w") => {
    const file = { workspaceId: workspace as WorkspaceFileInfo["workspaceId"], id: path, path, name: path, size: 2,
      writable: true, version: "v1", mime: "text/plain" };
    files.set(path, file);
    const doc = new FileDocument(file, async () => client, false, "ssh");
    documents.push(doc);
    await doc.load();
    doc.setVisible("first", true);
    return doc;
  };
  const change = (path: string, version: string) => files.set(path, { ...files.get(path)!, version });
  const emit = (event: ClientEvent) => { for (const listener of listeners) listener(event); };
  return { open, change, emit, inspect, listeners, files };
}

it("uses one subscription and merges repeated precise events without prior path classification", async () => {
  const host = fixture(), one = await host.open("a"), two = await host.open("b");
  one.setVisible("second", true);
  await advance(1); host.inspect.mockClear();
  expect(host.listeners.size).toBe(1);
  replaceDraft(one, "mine"); host.change("a", "v2");
  for (let i = 0; i < 100; i++) host.emit(tool("a"));
  await advance(5);
  expect(host.inspect.mock.calls).toEqual([["a"]]);
  expect(one.getSnapshot()).toMatchObject({ text: "mine", external: { version: "v2" } });
  one.setVisible("first", false);
  host.emit(git); await advance(170);
  expect(one.gitRevision()).toBe(1);
  expect(two.gitRevision()).toBe(1);
  one.setVisible("second", false); two.setVisible("first", false);
  expect(host.listeners.size).toBe(0);
  host.inspect.mockClear(); await advance(60000);
  expect(host.inspect).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("rechecks a signal that arrived during an older inspection", async () => {
  const host = fixture(), doc = await host.open("a");
  await advance(1); host.inspect.mockClear();
  let finish!: (file: WorkspaceFileInfo) => void;
  const old = host.files.get("a")!;
  host.inspect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  host.emit(tool("a")); await advance(1);
  host.change("a", "v2"); host.emit(tool("a")); await advance(200);
  expect(host.inspect).toHaveBeenCalledTimes(1);
  finish(old); await advance(200);
  expect(host.inspect).toHaveBeenCalledTimes(2);
  expect(doc.getSnapshot().text).toBe("v2");
});

it("discovers external edits without events and avoids hot polling ten quiet files", async () => {
  const host = fixture();
  for (let i = 0; i < 10; i++) await host.open(String(i));
  await advance(50); host.inspect.mockClear();
  host.change("0", "other");
  await advance(60000);
  expect(host.inspect.mock.calls.length).toBeLessThanOrEqual(40);
  expect(host.inspect.mock.calls.length).toBeGreaterThanOrEqual(30);
  expect(documents[0]!.getSnapshot().text).toBe("other");
  replaceDraft(documents[0]!, "draft");
  host.change("0", "another");
  await advance(4010);
  expect(documents[0]!.getSnapshot().external?.version).toBe("another");
});

it("limits scoped tool events to their original target and workspace, including focus after hiding", async () => {
  const host = fixture(), doc = await host.open("a");
  await host.open("b", "another");
  await advance(10); host.inspect.mockClear();
  const client = {} as StudioClient;
  notifyFileEvent("other", "w", tool("a"), client);
  notifyFileEvent("ssh", "another", tool("b"), client);
  await advance(200);
  expect(host.inspect.mock.calls).toEqual([["b"]]);
  doc.setVisible("first", false); host.change("a", "v2");
  doc.setVisible("first", true); await advance(1);
  expect(doc.getSnapshot().text).toBe("v2");
  host.change("a", "v3"); doc.focus(); await advance(1);
  expect(doc.getSnapshot().text).toBe("v3");
});
