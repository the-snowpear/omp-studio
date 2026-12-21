import { describe, it, expect, vi } from "vitest";
import type { StudioClient, WorkspaceFileInfo, WorkspaceFileText } from "@omp-studio/client-contract";
import { fileConnection } from "./fileConnection";
import { ChangeSet } from "@codemirror/state";
import { initialDocument, reduceDocument, validConfirmation, type DocumentEvent } from "./documentReducer";
import { dirtyFileDocuments, getFileDocument, releaseFileDocument } from "./documentStore";
import { replaceDraft } from "../test/fileDraft";
import { FileDocument } from "./fileDocuments";

const file: WorkspaceFileInfo = { workspaceId: "workspace" as WorkspaceFileInfo["workspaceId"], id: "file", name: "README.md", path: "README.md", mime: "text/markdown", size: 4, version: "v1", writable: true };
const read = (text = "base", version = "v1"): WorkspaceFileText => ({ file: { ...file, version }, text, encoding: "utf8", bom: false, lineEnding: "lf" });
function backend() {
  let disk = read(), receipt: unknown;
  const query = vi.fn(async (name: string) => name.endsWith(".inspect") ? disk.file : disk);
  const command = vi.fn(async (_name: string, input: { text: string; expectedVersion: string }) => {
    const result = input.expectedVersion === disk.file.version ? { saved: true, file: { ...disk.file, version: "saved" } } : { saved: false, conflict: true, file: disk.file };
    if (result.saved) disk = read(input.text, "saved");
    receipt = { status: "completed", result };
    return { requestId: "write" };
  });
  const client = { query, command, getState: () => ({ commands: { write: receipt } }) } as unknown as StudioClient;
  return { client, query, command, disk: (value: WorkspaceFileText) => { disk = value; } };
}
describe("file editing", () => {
  it("replays every ordering of a new observation, edit/undo and overwrite before submission", () => {
    const orders = (items: string[]): string[][] => items.length
      ? items.flatMap(item => orders(items.filter(other => item !== other)).map(tail => [item, ...tail]))
      : [[]];
    const sequences = orders(["observe", "edit", "undo", "confirm"]).filter(o => o.indexOf("edit") < o.indexOf("undo"));
    for (const sequence of sequences) {
      let state = initialDocument(file), id = 0;
      const send = (event: DocumentEvent) => { state = reduceDocument(state, event).state; };
      const edit = (insert: string) => send({ type: "edit", revision: state.revision,
        changes: ChangeSet.of({ from: 0, to: state.draft.length, insert }, state.draft.length) });
      send({ type: "load", id: ++id, discard: false });
      send({ type: "received", read: state.reads.get("load")!, disk: read() });
      edit("mine");
      send({ type: "compare", view: "a", id: ++id });
      send({ type: "received", read: state.reads.get("comparison:a")!, disk: read("two", "v2") });
      const confirmation = { snapshot: state.comparisons.get("a")!, revision: state.revision, view: "a" };
      expect(validConfirmation(state, confirmation)).toBe(true);
      for (const step of sequence) {
        if (step === "observe") send({ type: "identity", id: ++id, file: read("three", "v3").file });
        if (step === "edit") edit("mine+");
        if (step === "undo") edit("mine");
        if (step === "confirm") send({ type: "save", id: ++id, confirmation });
      }
      if (state.write) send({ type: "sending", id: state.write.id });
      expect(state.write, sequence.join(" ")).toBeUndefined();
      expect(state.base.toString()).toBe("base");
      expect(state.draft.toString()).toBe("mine");
    }
  });
  it("uses the system backend throughout load, conflict detection and save", async () => {
    const source = backend(), system = { ...file, workspaceId: "" as WorkspaceFileInfo["workspaceId"], path: "/tmp/README.md", source: "system" as const };
    const document = new FileDocument(system, async () => source.client);
    source.disk({ ...read(), file: { ...file, path: system.path } });
    await document.load(); replaceDraft(document, "outside draft"); source.disk({ ...read("external edit", "external"), file: { ...file, path: system.path, version: "external" } });
    await document.refresh();
    expect(document.getSnapshot().file.source).toBe("system");
    expect(document.getSnapshot().text).toBe("outside draft");
    expect(await document.save()).toBe(false);
    await document.compare("one");
    expect(await document.save(document.confirmation("one")!)).toBe(true);
    expect(document.getSnapshot().file.source).toBe("system");
    expect(source.query.mock.calls.every(([name]) => name.startsWith("fs.file."))).toBe(true);
    expect(source.command).toHaveBeenLastCalledWith("fs.file.writeText", expect.objectContaining({ text: "outside draft", expectedVersion: "external" }));
    expect(source.command.mock.calls[0]![1]).not.toHaveProperty("workspaceId");
    document.dispose();
  });
  it("retains a draft when the Agent edits the file and only overwrites after an explicit choice", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "my draft"); source.disk(read("agent edit", "agent"));
    await document.refresh();
    expect(document.getSnapshot().text).toBe("my draft"); expect(document.getSnapshot().external?.version).toBe("agent");
    expect(await document.save()).toBe(false); expect(document.getSnapshot().dirty).toBe(true);
    await document.compare("one");
    expect(await document.save(document.confirmation("one")!)).toBe(true); expect(document.getSnapshot().dirty).toBe(false);
    expect(source.command).toHaveBeenLastCalledWith("workspace.file.writeText", expect.objectContaining({ text: "my draft", expectedVersion: "agent" }));
    document.dispose();
  });
  it.each(["inspect", "syncIdentity", "other view"])("never overwrites or adopts a stale comparison after %s", async observation => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "mine");
    source.disk(read("agent 1", "v2"));
    await document.compare("left");
    const confirmation = document.confirmation("left")!;
    expect(confirmation.snapshot.text).toBe("agent 1");
    source.disk(read("agent 2", "v3"));
    if (observation === "inspect") await document.refresh();
    if (observation === "syncIdentity") document.syncIdentity(read("", "v3").file);
    if (observation === "other view") await document.compare("right");
    expect(document.getSnapshot().comparisons.get("left")?.text).toBe("agent 1");
    expect(document.confirmation("left")).toBeUndefined();
    expect(await document.save(confirmation)).toBe(false);
    await document.adopt(confirmation);
    expect(document.getSnapshot().text).toBe("mine");
    expect(source.command).not.toHaveBeenCalled();
    await document.compare("left");
    expect(await document.save(document.confirmation("left")!)).toBe(true);
    expect(source.command).toHaveBeenCalledWith("workspace.file.writeText", expect.objectContaining({ expectedVersion: "v3", text: "mine" }));
    document.dispose();
  });
  it("lets the Host reject an unseen change and rechecks an explicit adoption", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "mine"); source.disk(read("agent", "v2"));
    await document.compare("a");
    const confirmation = document.confirmation("a")!;
    source.disk(read("unseen", "v3"));
    expect(await document.save(confirmation)).toBe(false);
    expect(source.command).toHaveBeenCalledWith("workspace.file.writeText", expect.objectContaining({ expectedVersion: "v2" }));
    await document.compare("a");
    source.disk(read("newer", "v4"));
    await document.adopt(document.confirmation("a")!);
    expect(document.getSnapshot().text).toBe("mine");
    expect(document.getSnapshot().external?.version).toBe("v4");
    await document.compare("a"); await document.adopt(document.confirmation("a")!);
    expect(document.getSnapshot().text).toBe("newer");
    expect(source.command).toHaveBeenCalledTimes(1);
    document.dispose();
  });
  it("invalidates overwrite while waiting for the client even when typing is undone", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "mine"); source.disk(read("agent", "v2"));
    await document.compare("a");
    const pending = document.save(document.confirmation("a")!);
    replaceDraft(document, "transient"); replaceDraft(document, "mine");
    expect(await pending).toBe(false);
    expect(source.command).not.toHaveBeenCalled();
    document.dispose();
  });
  it("ignores out-of-order reads and edits undone during a reload", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "mine"); source.disk(read("agent 1", "v2"));
    let finish!: (value: WorkspaceFileText) => void;
    source.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const loading = document.load(true); await Promise.resolve(); await Promise.resolve();
    replaceDraft(document, "new"); replaceDraft(document, "mine"); finish(read("agent 1", "v2")); await loading;
    expect(document.getSnapshot().text).toBe("mine");
    source.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const first = document.compare("a"); await Promise.resolve(); await Promise.resolve();
    source.disk(read("agent 2", "v3"));
    await document.compare("a"); finish(read("agent 1", "v2")); await first;
    expect(document.confirmation("a")?.snapshot.file.version).toBe("v3");
    document.discard(); document.dispose();
  });
  it("keeps a pending write in the close list even after undo to the old baseline", async () => {
    const source = backend(), document = getFileDocument("remote", file, async () => source.client, false);
    await document.load(); replaceDraft(document, "sent");
    const saving = document.save();
    replaceDraft(document, "base");
    expect(document.getSnapshot().dirty).toBe(false);
    expect(dirtyFileDocuments()).toContain(document);
    releaseFileDocument(document);
    expect(dirtyFileDocuments()).toContain(document);
    expect(await saving).toBe(false);
    expect(document.getSnapshot().base.toString()).toBe("sent");
    expect(document.getSnapshot().text).toBe("base");
    document.discard(); releaseFileDocument(document);
  });
  it("does not treat different encoding as an acknowledged save or retry an uncertain write", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "mine");
    source.command.mockImplementationOnce(async () => { throw new Error("lost"); });
    source.query.mockRejectedValueOnce(new Error("offline"));
    expect(await document.save()).toBe(false);
    expect(document.getSnapshot().verifying).toBe(true);
    document.discard();
    expect(document.getSnapshot().text).toBe("mine");
    source.disk({ ...read("mine", "v2"), encoding: "utf16le", bom: true });
    expect(await document.save()).toBe(false);
    expect(document.getSnapshot()).toMatchObject({ verifying: false, dirty: true, external: { version: "v2" } });
    expect(source.command).toHaveBeenCalledTimes(1);
    document.discard(); document.dispose();
  });
  it("coalesces a reentrant save and writes only an explicitly queued revision", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "first");
    let reentrant: Promise<boolean> | undefined;
    const stop = document.subscribeStatus(() => { if (document.getSnapshot().saving) reentrant = document.save(); });
    const first = document.save();
    stop(); replaceDraft(document, "second"); const second = document.save();
    replaceDraft(document, "later");
    expect(await Promise.all([first, reentrant, second])).toEqual([false, false, false]);
    expect(source.command.mock.calls.map(([, input]) => [input.expectedVersion, input.text])).toEqual([["v1", "first"], ["saved", "second"]]);
    expect(document.getSnapshot().base.toString()).toBe("second");
    expect(document.getSnapshot()).toMatchObject({ text: "later", dirty: true });
    document.dispose();
  });
  it("resolves a lost acknowledgement by reading back without replaying the write", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "already saved");
    source.command.mockImplementationOnce(async () => { source.disk(read("already saved", "saved")); throw new Error("connection lost"); });
    expect(await document.save()).toBe(true); expect(source.command).toHaveBeenCalledTimes(1); expect(document.getSnapshot().dirty).toBe(false);
    document.dispose();
  });
  it.each(["one line", ""])("verifies a CRLF save without any remaining line break (%j)", async text => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    source.disk({ ...read("first\nsecond"), lineEnding: "crlf" });
    await document.load();
    replaceDraft(document, text);
    source.command.mockImplementationOnce(async () => {
      source.disk(read(text, "v2")); // With no line break the Host reports its LF default.
      throw new Error("response lost");
    });
    expect(await document.save()).toBe(true);
    expect(document.getSnapshot()).toMatchObject({
      dirty: false, verifying: false, error: undefined, file: { version: "v2" }, format: { lineEnding: "crlf" },
    });
    expect(source.command).toHaveBeenCalledOnce();
    document.dispose();
  });
  it.each(["lf", "mixed"])("keeps a CRLF draft when readback has %s line endings", async format => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    source.disk({ ...read("first\nsecond"), lineEnding: "crlf" });
    await document.load();
    const text = "one\ntwo\nthree";
    replaceDraft(document, text);
    source.command.mockImplementationOnce(async () => {
      const disk = read(text, "v2");
      source.disk(format === "lf" ? disk : { ...disk, lineEnding: "crlf", mixedLineEndings: true });
      throw new Error("response lost");
    });
    expect(await document.save()).toBe(false);
    expect(document.getSnapshot()).toMatchObject({ dirty: true, verifying: false, text, external: { version: "v2" } });
    expect(source.command).toHaveBeenCalledOnce();
    document.dispose();
  });
  it("keeps typing that started while a background reload was in flight", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load();
    let finish!: (value: WorkspaceFileText) => void;
    source.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const loading = document.load(); await Promise.resolve(); await Promise.resolve();
    replaceDraft(document, "new typing"); finish(read("disk change", "new")); await loading;
    expect(document.getSnapshot().text).toBe("new typing"); expect(document.getSnapshot().external?.version).toBe("new");
    document.discard(); document.dispose();
  });
  it("keeps typing that began after an explicit discard and reload", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "old draft");
    let finish!: (value: WorkspaceFileText) => void;
    source.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const loading = document.load(true); await Promise.resolve(); await Promise.resolve();
    replaceDraft(document, "typing after reload"); finish({ ...read("disk change", "new"), encoding: "utf16le", bom: true }); await loading;
    expect(document.getSnapshot().text).toBe("typing after reload"); expect(document.getSnapshot().dirty).toBe(true);
    expect(document.getSnapshot().format.encoding).toBe("utf8");
    document.discard(); document.dispose();
  });
  it("requires another save before closing if the draft changes during a write", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "first change");
    let finish!: () => void;
    const written = source.command.getMockImplementation()!;
    source.command.mockImplementationOnce(async (...args) => { await new Promise<void>(resolve => { finish = resolve; }); return written(...args); });
    const saving = document.save(); await Promise.resolve(); await Promise.resolve();
    replaceDraft(document, "second change"); finish();
    expect(await saving).toBe(false); expect(document.getSnapshot().text).toBe("second change"); expect(document.getSnapshot().dirty).toBe(true);
    expect(await document.save()).toBe(true); expect(document.getSnapshot().dirty).toBe(false);
    document.dispose();
  });
  it("reconciles an uncertain save after the SSH connection returns", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "saved remotely");
    source.command.mockImplementationOnce(async () => { source.disk(read("saved remotely", "saved")); throw new Error("connection lost"); });
    source.query.mockRejectedValueOnce(new Error("still offline"));
    expect(await document.save()).toBe(false); expect(document.getSnapshot().dirty).toBe(true);
    await document.refresh();
    expect(document.getSnapshot().dirty).toBe(false); expect(document.getSnapshot().error).toBeUndefined(); expect(source.command).toHaveBeenCalledTimes(1);
    document.dispose();
  });
  it("upgrades an offline placeholder after the first authenticated connection", async () => {
    const source = backend();
    const listeners = new Set<() => void>();
    let ready = false;
    const client = Object.assign(source.client, {
      currentBootstrap: () => ready ? { fileInstallationId: "real", authority: { authorityEpoch: 7, authorityId: "host" } } : undefined,
      getState: () => ({ connection: { phase: ready ? "bootstrapped" : "initial", resyncRequired: !ready } }),
      onState: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    });
    const document = new FileDocument(file, async () => client, false, "ssh");
    expect(fileConnection(client as StudioClient, "ssh").available).toBe(false);
    document.setVisible("a", true); await document.load();
    expect(document.getSnapshot().blocked).toBe(true);
    expect(source.query).not.toHaveBeenCalled();
    ready = true;
    for (const fn of listeners) fn();
    await vi.waitFor(() => expect(document.getSnapshot().loaded).toBe(true));
    expect(document.getSnapshot()).toMatchObject({ installation: "target:real", text: "base", blocked: false });
    document.dispose();
  });
  it("freezes a changed canonical identity even if its version appears unchanged", async () => {
    const source = backend(), document = new FileDocument(file, async () => source.client);
    await document.load(); replaceDraft(document, "original draft");
    source.disk({ ...read(), file: { ...file, id: "different" } });
    await document.refresh();
    expect(document.getSnapshot().blocked).toBe(true);
    expect(await document.save()).toBe(false);
    expect(source.command).not.toHaveBeenCalled();
    expect(document.getSnapshot().text).toBe("original draft");
    document.dispose();
  });
  it.each(["same", "new", "legacy"])("rechecks file identity across a %s installation reconnect", async scenario => {
    const source = backend();
    let installation = scenario === "legacy" ? undefined : "one", online = true, epoch = 1;
    const observers = new Set<() => void>();
    const client = Object.assign(source.client, {
      currentBootstrap: () => online ? { fileInstallationId: installation, authority: { authorityEpoch: epoch, authorityId: "auth" + epoch } } : undefined,
      getState: () => ({ connection: { phase: "bootstrapped", resyncRequired: !online, authorityId: "auth" + epoch, authorityEpoch: epoch } }),
      onState: (listener: () => void) => { observers.add(listener); return () => observers.delete(listener); },
    });
    const doc = new FileDocument(file, async () => client, false, "ssh");
    await doc.load(); replaceDraft(doc, "stay on this host");
    expect(doc.getSnapshot().installation).toBe(scenario === "legacy" ? undefined : "target:one");
    online = false; for (const listener of observers) listener();
    expect(doc.getSnapshot().blocked).toBe(true);
    if (scenario === "new") installation = "two";
    epoch++; online = true;
    source.disk(read("elsewhere", "v2"));
    for (const listener of observers) listener();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    if (scenario === "same") {
      await vi.waitFor(() => expect(doc.getSnapshot().blocked).toBe(false));
      expect(doc.getSnapshot().external?.version).toBe("v2");
    } else {
      expect(doc.getSnapshot().blocked).toBe(true);
      expect(source.query).toHaveBeenCalledTimes(1);
    }
    expect(await doc.save()).toBe(false);
    expect(source.command).not.toHaveBeenCalled();
    expect(doc.getSnapshot().text).toBe("stay on this host");
    doc.discard(); doc.dispose();
    expect(observers.size).toBe(0);
  });
  it("separates installations sharing a target profile, and different file IDs at the same path", () => {
    const source = backend();
    const open = (id: string, binding: string) => getFileDocument("ssh", { ...file, id }, async () => source.client, false, binding);
    const old = open("first", "target:one"), replacement = open("first", "target:two"), samePath = open("second", "target:one");
    expect(new Set([old, replacement, samePath]).size).toBe(3);
    for (const item of [old, replacement, samePath]) releaseFileDocument(item);
  });
  it("does not attach a stale client when an abandoned read acquires its connection last", async () => {
    const old = backend(), current = backend();
    let acquire!: (client: StudioClient) => void;
    const stale = new Promise<StudioClient>(resolve => { acquire = resolve; });
    const doc = new FileDocument(file, () => stale);
    const abandoned = doc.refresh();
    doc.client = async () => current.client;
    await doc.load();
    replaceDraft(doc, "keep this edit");
    acquire(old.client); await abandoned;
    expect(old.query).not.toHaveBeenCalled();
    expect(doc.getSnapshot()).toMatchObject({ blocked: false, bound: true, text: "keep this edit" });
    expect(current.query).toHaveBeenCalledTimes(1);
    expect(await doc.save()).toBe(true);
    expect(current.command).toHaveBeenCalledOnce();
    doc.dispose();
  });
  it("only cancels a shared text read once the last consumer leaves and ignores late legacy results", async () => {
    const source = backend(), doc = new FileDocument(file, async () => source.client);
    let finish!: (value: WorkspaceFileText) => void;
    source.query.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    doc.setVisible("a", true); doc.setVisible("b", true);
    const pending = doc.load(); await Promise.resolve(); await Promise.resolve();
    const signal = (source.query.mock.calls[0] as unknown[])[2] as AbortSignal;
    doc.setVisible("a", false);
    expect(signal.aborted).toBe(false);
    doc.setVisible("b", false);
    expect(signal.aborted).toBe(true);
    finish(read("late")); await pending;
    expect(doc.getSnapshot().loaded).toBe(false);
    doc.dispose();
  });
  it("retains the entire draft on a known unsent transport overflow without implicit readback", async () => {
    const source = backend(), doc = new FileDocument(file, async () => source.client);
    await doc.load(); replaceDraft(doc, "draft");
    source.command.mockRejectedValueOnce({ reason: "fileFrameTooLarge", message: "too large" });
    expect(await doc.save()).toBe(false);
    expect(source.query).toHaveBeenCalledTimes(1);
    expect(doc.getSnapshot()).toMatchObject({ error: { kind: "writeFrame" }, dirty: true, verifying: false, text: "draft" });
    doc.dispose();
  });
  it("shares a buffer across conversation views but separates different SSH targets", () => {
    const source = backend(), first = getFileDocument(null, file, async () => source.client, false);
    const same = getFileDocument(null, { ...file, path: "./README.md" }, async () => source.client, false);
    const remote = getFileDocument("ssh", file, async () => source.client, false);
    expect(same).toBe(first); expect(remote).not.toBe(first);
    replaceDraft(first, "shared"); expect(same.getSnapshot().text).toBe("shared"); expect(remote.getSnapshot().text).toBe("");
    first.discard(); releaseFileDocument(first); releaseFileDocument(remote);
  });
  it("keeps system and workspace identities separate when restoring file windows", () => {
    const source = backend();
    const workspace = getFileDocument(null, file, async () => source.client, false);
    const system = getFileDocument(null, { ...file, source: "system" }, async () => source.client, false);
    expect(system).not.toBe(workspace);
    releaseFileDocument(system); releaseFileDocument(workspace);
  });
});
