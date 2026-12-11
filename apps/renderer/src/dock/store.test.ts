import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { describe, expect, it, vi } from "vitest";
import { builtInPresets, createDefaultLayout, locatePanel } from "./model";
import { DockStore, dockProjectKey } from "./store";
import type { DockScope } from "./types";
import { WorkbenchWindows } from "./windows";

class MemoryStorage implements Storage {
  readonly data = new Map<string, string>();
  writes: string[] = [];
  attempts = 0;
  failAll = false;
  /** Simulates a quota: return true to reject one specific payload. */
  reject: ((key: string, value: string) => boolean) | undefined;
  get length() { return this.data.size; }
  clear() { this.data.clear(); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  setItem(key: string, value: string) {
    this.attempts++;
    if (this.failAll || this.reject?.(key, value)) throw Object.assign(new Error("The quota has been exceeded."), { name: "QuotaExceededError" });
    this.writes.push(key);
    this.data.set(key, value);
  }
}

const a: DockScope = { target: "local", project: "project-a", session: "session-a" };
const b: DockScope = { ...a, session: "session-b" };
const c: DockScope = { target: "ssh:work", project: "project-a", session: "session-a" };
const d: DockScope = { ...a, session: "session-d" };
const draft: DockScope = { ...a, session: "draft-1", draft: true };
const layout = (store: DockStore) => store.getSnapshot().layout;
const openGit = (store: DockStore) => store.dispatch({ type: "open", panel: "git" });
/** The degraded payload is the only one without the derived `recent` cache. */
const rejectsRecent = (key: string, value: string) => key === "omp.dock.v1" && !value.includes('"recent":{}');

function setup(): { store: DockStore; storage: MemoryStorage } {
  const storage = new MemoryStorage();
  const store = new DockStore(storage);
  store.switchScope(a, false);
  storage.writes = [];
  return { store, storage };
}

describe("dock persistence and session scope", () => {
  it("defaults to inheritance while preserving a saved opt-out", () => {
    const { store, storage } = setup();
    expect(store.getSnapshot().preferences.inherit).toBe(true);
    store.updatePreferences({ inherit: false });
    const reload = new DockStore(storage);
    expect(reload.getSnapshot().preferences.inherit).toBe(false);
  });

  it("new draft forks inherit the project's saved layout before mounting", () => {
    const { store } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "right" } });
    const source = layout(store);
    const next = store.fork(draft);
    expect(layout(next)).toEqual(source);
    next.dispatch({ type: "card", panel: "terminal", collapsed: true });
    expect(layout(store).cards.terminal.collapsed).toBe(false);
    next.adoptDraft(b);
    expect(layout(next).cards.terminal.collapsed).toBe(true);
    next.dispose();
  });

  it("unscoped drafts use only their connection's latest committed layout", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const recent = layout(store);
    store.flush();
    const reload = new DockStore(storage);
    reload.beginDraft({ target: "local", project: null, session: "without-project" });
    expect(layout(reload)).toEqual(recent);
    reload.beginDraft({ target: "other-connection", project: null, session: "remote-draft" });
    expect(layout(reload)).toEqual(createDefaultLayout());
  });
  it.each(["context-viewer", "annotations"] as const)("centers and dims %s again after closing, including after a restart", panel => {
    const { store, storage } = setup();
    store.dispatch({ type: "open", panel });
    const first = layout(store).floats.find(group => group.panels.includes(panel))!;
    const centered = { ...first.rect };
    expect(first.rect.width).toBeGreaterThan(0);
    expect(store.getSnapshot().modalPanel).toBe(panel);
    const rect = { x: 30, y: 40, width: 500, height: 400 };
    store.dispatch({ type: "float", groupId: first.id, rect });
    expect(store.getSnapshot().modalPanel).toBe(panel);
    store.endModalFocus(panel);
    store.dispatch({ type: "open", panel });
    expect(layout(store).floats.find(group => group.panels.includes(panel))?.rect).toEqual(rect);
    expect(store.getSnapshot().modalPanel).toBeNull();
    store.dispatch({ type: "hide", panels: [panel] });
    expect(store.getSnapshot().modalPanel).toBeNull();
    store.dispatch({ type: "open", panel });
    expect(layout(store).floats.find(group => group.panels.includes(panel))?.rect).toEqual(centered);
    expect(store.getSnapshot().modalPanel).toBe(panel);
    store.flush();
    const restored = new DockStore(storage);
    restored.switchScope(a, false);
    expect(restored.getSnapshot().modalPanel).toBeNull();
    restored.dispatch({ type: "hide", panels: [panel] });
    restored.dispatch({ type: "open", panel });
    expect(layout(restored).floats.find(group => group.panels.includes(panel))?.rect).toEqual(centered);
    expect(restored.getSnapshot().modalPanel).toBe(panel);
  });

  it.each(["context-viewer", "annotations", "local-files", "spill-output"] as const)("removes the %s mask on docking, minimizing or pinning", panel => {
    for (const action of ["dock", "minimize", "pin"] as const) {
      const { store } = setup();
      store.dispatch({ type: "open", panel });
      const id = layout(store).floats.find(group => group.panels.includes(panel))!.id;
      if (action === "dock") store.dispatch({ type: "move", panels: [panel], target: { region: "right" } });
      if (action === "minimize") store.dispatch({ type: "float", groupId: id, minimized: true });
      if (action === "pin") store.setPin(id, "application");
      expect(store.getSnapshot().modalPanel).toBeNull();
    }
  });
  it("adopts a real draft completed while preview is displayed without switching namespaces", () => {
    const { store, storage } = setup();
    store.beginDraft(draft);
    store.dispatch({ type: "move", panels: ["git"], target: { region: "left" } });
    const expected = layout(store);
    store.switchScope({ target: "preview", project: "demo", session: "demo" }, true);
    const demo = store.getSnapshot();
    const writes = storage.writes.length;
    store.adoptDraft(b, { scope: draft, preview: false });
    expect(store.getSnapshot().preview).toBe(true);
    expect(store.getSnapshot().scope).toEqual(demo.scope);
    expect(layout(store)).toEqual(demo.layout);
    expect(storage.writes).toHaveLength(writes);
    store.switchScope(b, false);
    expect(layout(store)).toEqual(expected);
    const restart = new DockStore(storage);
    restart.switchScope(b, false);
    expect(layout(restart)).toEqual(expected);
  });
  it("saves committed actions under target/project/session identity", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    expect(storage.writes).toEqual([]); // batched, not lost
    store.flush();
    expect(storage.writes).toHaveLength(1);
    const moved = layout(store);
    store.switchScope(b, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    openGit(store);
    const bLayout = layout(store);
    store.switchScope(c, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    store.switchScope({ ...a, project: "other-project" }, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    store.switchScope(a, false);
    expect(layout(store)).toEqual(moved);
    const reloaded = new DockStore(storage);
    reloaded.switchScope(b, false);
    expect(layout(reloaded)).toEqual(bLayout);
    reloaded.switchScope(a, false);
    expect(locatePanel(layout(reloaded), "terminal")?.region).toBe("left");
    expect(reloaded.getSnapshot().canUndo).toBe(false);
  });

  it("does not write or notify for cancelled, unchanged or forbidden edits", () => {
    const { store, storage } = setup();
    let notifications = 0;
    const unsubscribe = store.subscribe(() => notifications++);
    const snapshot = store.getSnapshot();
    // Drag previews/cancellation do not dispatch a model action. Even an empty
    // move and no-change final resize are true no-ops at the store boundary.
    store.dispatch({ type: "move", panels: [], target: { region: "float" } });
    store.dispatch({ type: "resize", region: "left", size: 272 });
    store.dispatch({ type: "hide", panels: ["btw"] });
    store.dispatch({ type: "activate", groupId: "right-main", panel: "changes" });
    store.switchScope(a, false);
    expect(storage.writes).toEqual([]);
    expect(notifications).toBe(0);
    expect(store.getSnapshot()).toBe(snapshot);
    store.updatePreferences({ locked: true });
    const before = storage.writes.length;
    store.dispatch({ type: "move", panels: ["files"], target: { region: "right" } });
    store.dispatch({ type: "resize", region: "left", size: 350 });
    expect(storage.writes).toHaveLength(before);
    unsubscribe();
    const count = notifications;
    openGit(store);
    expect(notifications).toBe(count);
  });

  it("has 20 undo entries per scope, excludes browsing/focus, and persists undo without saving history", () => {
    const { store, storage } = setup();
    openGit(store);
    for (let index = 1; index <= 25; index++) store.dispatch({ type: "resize", region: "left", size: 272 + index });
    store.dispatch({ type: "activate", groupId: "right-main", panel: "git" });
    store.dispatch({ type: "raise", groupId: "not-a-float" });
    store.switchScope(b, false);
    expect(store.getSnapshot().canUndo).toBe(false);
    openGit(store);
    store.undo();
    expect(layout(store)).toEqual(createDefaultLayout());
    store.switchScope(a, false);
    for (let index = 0; index < 20; index++) store.undo();
    expect(layout(store).left.width).toBe(277);
    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true });
    store.undo();
    expect(layout(store).left.width).toBe(277);
    for (let index = 0; index < 20; index++) store.redo();
    expect(layout(store).left.width).toBe(297);
    expect(layout(store).right.groups[0]!.active).toBe("git");
    expect(store.getSnapshot().canRedo).toBe(false);
    store.undo();
    store.dispatch({ type: "hide", panels: ["files"] });
    expect(store.getSnapshot().canRedo).toBe(false);
    store.flush();
    const restored = new DockStore(storage);
    restored.switchScope(a, false);
    expect(layout(restored)).toEqual(layout(store));
    expect(restored.getSnapshot()).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("preserves tab selection and float raising without offering an undo step", () => {
    const { store, storage } = setup();
    store.updatePreferences({ appDefault: "debug" });
    store.switchScope(b, false);
    storage.writes = [];
    store.dispatch({ type: "activate", groupId: "right-changes", panel: "browser" });
    expect(store.getSnapshot().canUndo).toBe(false);
    store.flush();
    expect(storage.writes).toHaveLength(1);
    store.dispatch({ type: "open", panel: "btw" });
    store.dispatch({ type: "move", panels: ["files"], target: { region: "float" } });
    const id = layout(store).floats[0]!.id;
    store.dispatch({ type: "raise", groupId: id });
    store.undo();
    expect(layout(store).floats).toHaveLength(1);
    expect(layout(store).left.panels).toContain("files");
  });

  it("uses project then app defaults, never inheritance, for existing sessions without records", () => {
    const { store } = setup();
    openGit(store);
    store.updatePreferences({ appDefault: "focus", projectDefaults: { [dockProjectKey(a)]: "debug" }, inherit: true });
    store.switchScope(b, false);
    expect(layout(store)).toEqual(builtInPresets()[2]!.layout);
    store.switchScope(c, false);
    expect(layout(store).presetId).toBe("focus");
    expect(layout(store).right.visible).toBe(false);
    store.switchScope({ ...a, project: null, session: "unscoped" }, false);
    expect(layout(store).presetId).toBe("focus");
    // Browsing alone is not a commit: an unsaved session picks up a subsequently
    // changed project default when revisited, not a stale cache-only layout.
    store.updatePreferences({ projectDefaults: { [dockProjectKey(a)]: "focus" } });
    store.switchScope(b, false);
    expect(layout(store).presetId).toBe("focus");
  });

  it("drafts inherit only committed layouts from their project and transfer independent copies on creation", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const original = layout(store);
    store.updatePreferences({ inherit: true });
    store.beginDraft(draft);
    const saved = [...storage.data.entries()];
    expect(layout(store)).toEqual(original);
    expect(layout(store)).not.toBe(original);
    expect(store.getSnapshot().scope.draft).toBe(true);
    store.dispatch({ type: "card", panel: "terminal", height: 360, collapsed: true });
    expect([...storage.data.entries()]).toEqual(saved);
    const draftLayout = layout(store);
    store.adoptDraft(b);
    expect(store.getSnapshot().scope).toMatchObject({ ...b, draft: false });
    expect(layout(store)).toEqual(draftLayout);
    expect(store.getSnapshot().canUndo).toBe(true);
    store.switchScope(a, false);
    expect(layout(store)).toEqual(original);
    const reload = new DockStore(storage);
    reload.switchScope(b, false);
    expect(layout(reload)).toEqual(draftLayout);
    reload.updatePreferences({ inherit: false, appDefault: "focus" });
    reload.beginDraft({ ...draft, session: "branch-draft" });
    expect(layout(reload).presetId).toBe("focus");
  });

  it("draft edits and merely browsing sessions do not replace the project inheritance source", () => {
    const { store } = setup();
    openGit(store);
    const recent = layout(store);
    store.updatePreferences({ inherit: true });
    store.beginDraft(draft);
    store.dispatch({ type: "hide", panels: ["files"] });
    store.switchScope(b, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    store.beginDraft({ ...draft, session: "draft-2" });
    expect(layout(store)).toEqual(recent);
    store.beginDraft({ ...draft, target: "remote", session: "remote-draft" });
    expect(layout(store)).toEqual(createDefaultLayout());
  });

  it("late draft adoption cannot overwrite whichever session the user switched to", () => {
    const { store } = setup();
    store.beginDraft(draft);
    openGit(store);
    const fromDraft = layout(store);
    store.switchScope(a, false);
    store.dispatch({ type: "hide", panels: ["files"] });
    const viewed = layout(store);
    store.adoptDraft(b);
    expect(store.getSnapshot().scope).toEqual(a);
    expect(layout(store)).toBe(viewed);
    store.switchScope(b, false);
    expect(layout(store)).toEqual(fromDraft);
    store.adoptDraft({ ...b, session: "unrelated" });
    expect(store.getSnapshot().scope).toEqual(b);
  });

  it("ignores adoptDraft when origin is a formal scope and preserves existing saved layouts on cold start", () => {
    const { store, storage } = setup();
    openGit(store);
    const aLayout = layout(store);
    expect(store.getSnapshot().canUndo).toBe(true);
    store.switchScope(b, false);
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const bLayout = layout(store);
    store.switchScope(a, false);
    store.adoptDraft(b, { scope: a, preview: false });
    expect(store.getSnapshot().scope).toEqual(a);
    expect(layout(store)).toEqual(aLayout);
    expect(store.getSnapshot().canUndo).toBe(true);
    store.switchScope(b, false);
    expect(layout(store)).toEqual(bLayout);

    // Cold-start recovery from an empty initial draft into a session with a persisted saved layout.
    store.flush();
    const cold = new DockStore(storage);
    const initialDraft = { target: "local", project: "p1", session: "draft:initial", draft: true } as const;
    cold.beginDraft(initialDraft);
    cold.adoptDraft(b, { scope: initialDraft, preview: false });
    expect(cold.getSnapshot().scope).toMatchObject({ ...b, draft: false });
    expect(layout(cold)).toEqual(bLayout);
    cold.dispose();
  });

  it("deleting a session removes disk state and undo without recreating it on scope switch", () => {
    const { store, storage } = setup();
    openGit(store);
    store.updatePreferences({ inherit: true });
    store.deleteSession(a);
    expect(layout(store)).toEqual(createDefaultLayout());
    expect(store.getSnapshot().canUndo).toBe(false);
    store.switchScope(b, false);
    store.switchScope(a, false);
    const reload = new DockStore(storage);
    reload.switchScope(a, false);
    expect(layout(reload)).toEqual(createDefaultLayout());
    reload.beginDraft(draft);
    expect(layout(reload)).toEqual(createDefaultLayout());
  });

  it("retains in-memory state if storage throws on reads/writes", () => {
    const blocked: Storage = { length: 0, key: () => null, getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("blocked"); }, clear: () => {} };
    const store = new DockStore(blocked);
    store.switchScope(a, false);
    openGit(store);
    store.switchScope(b, false);
    store.switchScope(a, false);
    expect(layout(store).right.groups[0]!.active).toBe("git");
    store.undo();
    expect(layout(store)).toEqual(createDefaultLayout());
    expect(new DockStore(null).getSnapshot().layout).toEqual(createDefaultLayout());
  });
});

describe("dock presets and preview", () => {
  it("rebinds a view's document and scope without publishing the previous conversation's tool layout", () => {
    const store = new DockStore(null), windows = new WorkbenchWindows();
    store.updatePreferences({ inherit: false });
    const releaseFirst = store.bindWindows(windows, "document-a", "A", { scope: a, preview: false });
    store.dispatch({ type: "move", panels: ["git"], target: { region: "float" } });
    const original = windows.getSnapshot().records.find(record => record.content.kind === "tools")!;
    expect(original.content.documentId).toBe("document-a");
    releaseFirst();
    const published: string[][] = [];
    const stop = windows.subscribe(() => published.push(windows.getSnapshot().records.filter(record => record.content.kind === "tools").map(record => record.content.documentId)));
    const releaseNext = store.bindWindows(windows, "document-b", "B", { scope: b, preview: false });
    expect(store.getSnapshot().scope).toEqual(b);
    expect(store.getSnapshot().layout.floats).toHaveLength(0);
    expect(windows.get(original.id)?.content.documentId).toBe("document-a");
    expect(published.flat()).not.toContain("document-b");
    releaseNext(); stop(); store.dispose();
  });

  it("saves, renames and updates custom templates without implicitly modifying them", () => {
    const { store, storage } = setup();
    openGit(store);
    const id = store.savePreset("  Review  ");
    expect(id).not.toBe("");
    expect(store.getSnapshot().modified).toBe(false);
    expect(store.getSnapshot().presets.find(preset => preset.id === id)?.name).toBe("Review");
    store.dispatch({ type: "hide", panels: ["files"] });
    expect(store.getSnapshot().modified).toBe(true);
    expect(store.getSnapshot().presets.find(preset => preset.id === id)?.layout.left.panels).toContain("files");
    store.renamePreset(id, "Ship review");
    store.updatePreset(id);
    expect(store.getSnapshot().modified).toBe(false);
    const template = store.getSnapshot().presets.find(preset => preset.id === id)!;
    store.resetFactory();
    expect(layout(store)).toEqual(createDefaultLayout());
    store.applyPreset(id);
    expect(layout(store)).toEqual(template.layout);
    store.dispatch({ type: "open", panel: "files" });
    store.resetPreset();
    expect(layout(store)).toEqual(template.layout);
    const reloaded = new DockStore(storage);
    reloaded.switchScope(a, false);
    expect(reloaded.getSnapshot().presets.find(preset => preset.id === id)?.name).toBe("Ship review");
    expect(layout(reloaded)).toEqual(template.layout);
  });

  it("keeps builtins immutable and makes preset application and factory reset undoable even locked", () => {
    const { store } = setup();
    store.updatePreset("default");
    store.renamePreset("debug", "Overwritten");
    store.deletePreset("focus");
    expect(store.getSnapshot().presets).toEqual(builtInPresets());
    expect(store.savePreset(" ")).toBe("");
    store.updatePreferences({ locked: true });
    store.applyPreset("debug");
    expect(layout(store).presetId).toBe("debug");
    store.resetFactory();
    expect(layout(store).presetId).toBe("default");
    store.undo();
    expect(layout(store).presetId).toBe("debug");
    store.undo();
    expect(layout(store).presetId).toBe("default");
    expect(store.getSnapshot().preferences.locked).toBe(true);
  });

  it("deleting presets preserves existing sessions while falling default references back to builtin", () => {
    const { store, storage } = setup();
    openGit(store);
    const id = store.savePreset("Review");
    const saved = layout(store);
    store.updatePreferences({ appDefault: id, projectDefaults: { [dockProjectKey(a)]: id } });
    store.deletePreset(id);
    expect(layout(store)).toBe(saved);
    expect(store.getSnapshot().preferences).toMatchObject({ appDefault: "default", projectDefaults: { [dockProjectKey(a)]: "default" } });
    expect(store.getSnapshot().modified).toBe(true);
    store.switchScope(b, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    const reload = new DockStore(storage);
    reload.switchScope(a, false);
    expect(layout(reload)).toEqual(saved);
    reload.resetPreset();
    expect(layout(reload)).toEqual(createDefaultLayout());
  });

  it("isolates preview layout, history, drafts, defaults and custom presets with zero real writes", () => {
    const { store, storage } = setup();
    openGit(store);
    const id = store.savePreset("Real preset");
    store.updatePreferences({ inherit: true });
    const real = store.getSnapshot();
    const disk = [...storage.data.entries()];
    storage.writes = [];
    store.switchScope(a, true);
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "rail" } });
    store.updatePreferences({ appDefault: "debug", projectDefaults: { [dockProjectKey(a)]: "focus" }, locked: true, snap: false });
    const demoId = store.savePreset("Demo only");
    store.renamePreset(demoId, "Still demo");
    store.deletePreset(demoId);
    store.deleteSession(a);
    store.applyPreset("debug");
    store.beginDraft(draft);
    store.adoptDraft(b);
    store.undo();
    store.redo();
    store.resetFactory();
    expect(storage.writes).toEqual([]);
    expect([...storage.data.entries()]).toEqual(disk);
    store.switchScope(a, false);
    expect(layout(store)).toEqual(real.layout);
    expect(store.getSnapshot().preferences).toEqual(real.preferences);
    expect(store.getSnapshot().presets).toEqual(real.presets);
    expect(store.getSnapshot().presets.find(preset => preset.id === id)).toBeDefined();
    expect(store.getSnapshot().canUndo).toBe(real.canUndo);
    expect(storage.writes).toEqual([]);
    store.beginDraft({ ...draft, session: "real-draft" });
    expect(layout(store)).toEqual(real.layout);
  });

  it("a preview-only mount never writes even the migration marker", () => {
    const storage = new MemoryStorage();
    storage.data.set("omp.layoutMemory.global", JSON.stringify({ sidebarWidth: 300 }));
    const store = new DockStore(storage);
    store.switchScope(a, true);
    store.applyPreset("focus");
    store.savePreset("Demo");
    store.updatePreferences({ inherit: true });
    store.switchScope(b, true);
    expect(storage.writes).toEqual([]);
    expect(storage.length).toBe(1);
  });
});

describe("shared dock preferences", () => {
  it("drops released conversation handles without deleting their saved layout", () => {
    const owner = new DockStore(null), first = owner.fork(a);
    first.dispatch({ type: "hide", panels: ["files"] });
    const saved = layout(first);
    const previousSnapshot = first.getSnapshot();
    first.dispose(); first.dispose();
    owner.updatePreferences({ locked: true });
    expect(first.getSnapshot()).toBe(previousSnapshot);
    const reopened = owner.fork(a);
    expect(layout(reopened)).toEqual(saved);
    expect(reopened.getSnapshot().preferences.locked).toBe(true);
    reopened.dispose();
  });
  it("updates snapping and locking across conversation handles while keeping demo preferences separate", () => {
    const owner = new DockStore(null), first = owner.fork(a), second = owner.fork(b), demo = owner.fork(a, true);
    const changed = vi.fn();
    second.subscribe(changed);
    const before = layout(second);
    first.updatePreferences({ locked: true, snap: false });
    expect(second.getSnapshot().preferences).toMatchObject({ locked: true, snap: false });
    expect(changed).toHaveBeenCalledOnce();
    expect(layout(second)).toEqual(before);
    expect(demo.getSnapshot().preferences).toMatchObject({ locked: false, snap: true });
  });
});

describe("legacy layout migration", () => {
  it("migrates global/project layouts once into named presets, preserving old values and BTW geometry", () => {
    const storage = new MemoryStorage();
    const oldGlobal = JSON.stringify({ collapsed: true, sidebarWidth: 310, splitRatio: 0.63, sideOpen: true, sideTab: "git", panelWidth: 610, bottomVisible: true, bottomOpen: true, bottomHeight: 330, bottomTab: "terminal", explorerOpen: false, btwOpen: true, btwPlacement: "float", btwMinimized: true, btwX: 222, btwY: 165, btwW: 680, btwH: 450, btwCapX: 99, btwCapY: 60 });
    storage.data.set("omp.layoutMemory.global", oldGlobal);
    storage.data.set("omp.layoutMemory.project:sample", JSON.stringify({ sidebarWidth: 290, sideOpen: false, btwOpen: false, btwPlacement: "float", btwX: 100, btwY: 140, btwW: 570, btwH: 350 }));
    storage.data.set("omp.layoutMemory.broken", "{invalid");
    storage.data.set("omp.layoutMemory.empty", "{}");
    const store = new DockStore(storage);
    expect(storage.writes).toEqual([]);
    store.switchScope(a, false);
    expect(layout(store)).toEqual(createDefaultLayout());
    const presets = store.getSnapshot().presets.filter(preset => !preset.builtin);
    expect(presets).toHaveLength(2);
    const global = presets.find(preset => preset.name.includes("全局"))!;
    expect(global.layout).toMatchObject({ left: { visible: false, width: 310, ratio: 0.63, panels: ["agents", "files"] }, right: { visible: true, size: 610, groups: [{ active: "git" }] }, bottom: { visible: true, expanded: true, size: 330, groups: [{ active: "terminal" }] }, cards: { files: { collapsed: true } }, floats: [{ rect: { x: 222, y: 165, width: 680, height: 450 }, minimized: true, panels: ["btw"] }] });
    const project = presets.find(preset => preset.name.includes("project:sample"))!;
    expect(project.layout.hidden.btw).toMatchObject({ region: "float", rect: { x: 100, y: 140, width: 570, height: 350 } });
    expect(JSON.stringify(project.layout)).not.toContain("project:sample");
    expect(storage.getItem("omp.layoutMemory.global")).toBe(oldGlobal);
    expect(storage.writes.every(key => !key.startsWith("omp.layoutMemory."))).toBe(true);
    store.deletePreset(global.id);
    const reload = new DockStore(storage);
    reload.switchScope(b, false);
    expect(reload.getSnapshot().presets.filter(preset => !preset.builtin)).toHaveLength(1);
    expect(reload.getSnapshot().presets.some(preset => preset.id === global.id)).toBe(false);
    expect(layout(reload)).toEqual(createDefaultLayout());
  });

  it("restores old docked BTW to the right group without automatically opening the region", () => {
    const storage = new MemoryStorage();
    storage.data.set("omp.layoutMemory.global", JSON.stringify({ btwPlacement: "docked", sideTab: "btw", sideOpen: false }));
    const store = new DockStore(storage);
    const preset = store.getSnapshot().presets.find(preset => !preset.builtin)!;
    expect(preset.layout.floats).toEqual([]);
    expect(preset.layout.right).toMatchObject({ visible: false, groups: [{ active: "btw" }] });
    expect(locatePanel(preset.layout, "btw")?.region).toBe("right");
  });
});

describe("dock persistence batching", () => {
  it("keeps a twenty-dispatch burst to a single payload write", () => {
    const { store, storage } = setup();
    for (let index = 0; index < 20; index++) store.dispatch({ type: "resize", region: "left", size: 240 + index });
    expect(storage.writes).toEqual([]);
    store.flush();
    expect(storage.writes).toEqual(["omp.dock.v1"]);
    expect(storage.data.get("omp.dock.v1")).toContain('"width":259');
  });

  it("writes once for a burst of dispatches and reads back after a flush", () => {
    const { store, storage } = setup();
    for (let index = 0; index < 40; index++) store.dispatch({ type: "resize", region: "left", size: 240 + index });
    expect(storage.writes).toEqual([]);
    const resized = layout(store);
    store.flush();
    expect(storage.writes).toHaveLength(1);
    expect(storage.writes[0]).toBe("omp.dock.v1");
    const reload = new DockStore(storage);
    reload.switchScope(a, false);
    expect(layout(reload)).toEqual(resized);
  });

  it("lands the batch window on its own", () => {
    vi.useFakeTimers();
    try {
      const { store, storage } = setup();
      store.dispatch({ type: "resize", region: "left", size: 300 });
      store.dispatch({ type: "resize", region: "left", size: 320 });
      expect(storage.writes).toEqual([]);
      vi.advanceTimersByTime(400);
      expect(storage.writes).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("flushes before a scope change, a draft handoff and a page hide", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const moved = layout(store);
    store.switchScope(b, false);
    expect(storage.writes.length).toBeGreaterThan(0);
    store.switchScope(a, false);
    expect(layout(store)).toEqual(moved);
    store.dispatch({ type: "resize", region: "left", size: 300 });
    store.beginDraft(draft);
    expect(storage.data.get("omp.dock.v1")).toContain('"width":300');
    store.switchScope(a, false);
    store.dispatch({ type: "resize", region: "left", size: 310 });
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
    delete (document as { hidden?: boolean }).hidden;
    expect(storage.data.get("omp.dock.v1")).toContain('"width":310');
    store.dispatch({ type: "resize", region: "left", size: 320 });
    window.dispatchEvent(new Event("pagehide"));
    expect(storage.data.get("omp.dock.v1")).toContain('"width":320');
  });
});

describe("dock storage failures", () => {
  it("a degraded write keeps every other session's layout, preset and default", () => {
    const storage = new MemoryStorage();
    const store = new DockStore(storage);
    store.switchScope(a, false);
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const savedA = layout(store);
    store.switchScope(b, false);
    openGit(store);
    const savedB = layout(store);
    store.switchScope(c, false);
    store.dispatch({ type: "card", panel: "files", collapsed: true, height: 320 });
    const presetId = store.savePreset("Review");
    store.updatePreferences({ projectDefaults: { [dockProjectKey(a)]: presetId } });
    const savedC = layout(store);
    store.switchScope(d, false);
    store.dispatch({ type: "move", panels: ["files"], target: { region: "bottom" } });
    const savedD = layout(store);
    // The full payload no longer fits. Only the derived `recent` cache may go.
    storage.writes = [];
    storage.reject = rejectsRecent;
    store.flush();
    storage.reject = undefined;
    expect(storage.writes.filter(key => key === "omp.dock.v1")).toHaveLength(1);
    const reload = new DockStore(storage);
    for (const [scope, expected] of [[a, savedA], [b, savedB], [c, savedC], [d, savedD]] as const) {
      reload.switchScope(scope, false);
      expect(layout(reload)).toEqual(expected);
    }
    expect(reload.getSnapshot().presets.find(preset => preset.id === presetId)?.name).toBe("Review");
    expect(reload.getSnapshot().preferences.projectDefaults).toEqual({ [dockProjectKey(a)]: presetId });
  });

  it("writes the full payload again once the quota recovers", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["git"], target: { region: "left" } });
    storage.reject = rejectsRecent;
    store.flush();
    expect(storage.data.get("omp.dock.v1")).toContain('"recent":{}');
    storage.reject = undefined;
    store.dispatch({ type: "resize", region: "left", size: 300 });
    store.flush();
    expect(storage.data.get("omp.dock.v1")).not.toContain('"recent":{}');
    expect(storage.data.get("omp.dock.v1")).toContain('"width":300');
  });

  it("stops writing after the last attempt fails, without throwing", () => {
    const storage = new MemoryStorage();
    const store = new DockStore(storage);
    store.switchScope(a, false);
    const previous = storage.data.get("omp.dock.v1")!;
    storage.attempts = 0;
    storage.failAll = true;
    store.dispatch({ type: "resize", region: "left", size: 300 });
    expect(() => store.flush()).not.toThrow();
    expect(storage.attempts).toBe(3); // full payload, recovery snapshot, degraded payload
    // The last good payload is left untouched instead of being replaced.
    expect(storage.data.get("omp.dock.v1")).toBe(previous);
    for (let index = 0; index < 5; index++) store.dispatch({ type: "resize", region: "left", size: 300 + index });
    store.flush();
    expect(storage.attempts).toBe(3); // no retries once the session stopped writing
    expect(layout(store).left.width).toBe(304);
    expect(store.getSnapshot().canUndo).toBe(true);
  });

  it("blocks instead of rewriting when there is no cache left to drop", () => {
    const storage = new MemoryStorage();
    const store = new DockStore(storage);
    const unscoped: DockScope = { target: "local", project: null, session: "unscoped" };
    store.switchScope(unscoped, false);
    const previous = storage.data.get("omp.dock.v1")!;
    expect(previous).toContain('"recent":{}');
    storage.attempts = 0;
    storage.failAll = true;
    store.updatePreferences({ locked: true });
    store.flush();
    // Full payload, then the identical cache-less one: the previous payload survives.
    expect(storage.attempts).toBe(2);
    expect(storage.data.get("omp.dock.v1")).toBe(previous);
    expect(storage.data.has("omp.dock.v1.backup")).toBe(false);
    expect(store.getSnapshot().preferences.locked).toBe(true);
  });

  it("keeps a one-time snapshot of the last good payload", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["git"], target: { region: "left" } });
    store.flush();
    const good = storage.data.get("omp.dock.v1")!;
    storage.reject = rejectsRecent;
    store.dispatch({ type: "resize", region: "left", size: 300 });
    store.flush();
    expect(storage.data.get("omp.dock.v1.backup")).toBe(good);
    // A later degradation keeps the existing snapshot instead of overwriting it.
    store.dispatch({ type: "resize", region: "left", size: 310 });
    store.flush();
    expect(storage.data.get("omp.dock.v1.backup")).toBe(good);
    storage.reject = undefined;
    store.dispatch({ type: "resize", region: "left", size: 320 });
    store.flush();
    expect(storage.data.get("omp.dock.v1.backup")).toBe(good);
    expect(JSON.parse(storage.data.get("omp.dock.v1")!).version).toBe(1);
  });

  it("a storage failure around a draft never damages the formal layouts", () => {
    const { store, storage } = setup();
    store.dispatch({ type: "move", panels: ["terminal"], target: { region: "left" } });
    const formal = layout(store);
    store.beginDraft(draft); // boundary flush of the formal layout
    const onDisk = storage.data.get("omp.dock.v1");
    const attempts = storage.attempts;
    storage.failAll = true;
    store.dispatch({ type: "card", panel: "terminal", height: 360 });
    store.flush(); // draft edits are never persisted, so nothing is attempted
    expect(storage.attempts).toBe(attempts);
    expect(storage.data.get("omp.dock.v1")).toBe(onDisk);
    store.adoptDraft(b); // the formal write fails; memory must stay intact
    expect(storage.data.get("omp.dock.v1")).toBe(onDisk);
    expect(layout(store).cards.terminal.height).toBe(360);
    expect(store.getSnapshot().scope).toMatchObject({ ...b, draft: false });
    expect(store.getSnapshot().canUndo).toBe(true);
    storage.failAll = false;
    store.switchScope(a, false);
    expect(layout(store)).toEqual(formal);
  });
});

describe("dock region events", () => {
  it("emits one omp:dock-region event per region action with the requested state", () => {
    const { store } = setup();
    const events: { region: string; visible: boolean }[] = [];
    const listener = (event: Event) => events.push((event as CustomEvent<{ region: string; visible: boolean }>).detail);
    window.addEventListener("omp:dock-region", listener);
    try {
      store.dispatch({ type: "region", region: "right", visible: true });
      store.dispatch({ type: "region", region: "rail", visible: false });
      store.dispatch({ type: "railMode", mode: "compact" });
      store.dispatch({ type: "bottomExpanded", expanded: true });
      store.dispatch({ type: "open", panel: "git" });
    } finally {
      window.removeEventListener("omp:dock-region", listener);
    }
    expect(events).toEqual([{ region: "right", visible: true }, { region: "rail", visible: false }]);
    expect(store.getSnapshot().layout.right.visible).toBe(true);
    expect(store.getSnapshot().layout.rail.mode).toBe("compact");
  });
});

describe("dock auto-collapse and history", () => {
  it("undo restores the region a move collapsed, redo collapses it again", () => {
    const { store } = setup();
    openGit(store);
    const panels = layout(store).right.groups[0]!.panels;
    store.dispatch({ type: "region", region: "right", visible: true });
    const opened = layout(store);
    store.dispatch({ type: "move", panels, target: { region: "bottom" } });
    expect(layout(store).right).toMatchObject({ visible: false, groups: [] });
    store.undo();
    expect(layout(store)).toEqual(opened);
    expect(layout(store).right.visible).toBe(true);
    store.redo();
    expect(layout(store).right).toMatchObject({ visible: false, groups: [] });
  });

  it("keeps the menu state and the layout in agreement after a hidden empty region", () => {
    const { store } = setup();
    openGit(store);
    const panels = layout(store).right.groups[0]!.panels;
    store.dispatch({ type: "region", region: "right", visible: true });
    store.dispatch({ type: "hide", panels });
    // The View menu renders `checked={layout[region].visible}`, so the collapsed
    // region reads as unchecked and can be reopened into its empty state.
    expect(layout(store).right.visible).toBe(false);
    store.dispatch({ type: "region", region: "right", visible: true });
    expect(layout(store).right).toMatchObject({ visible: true, groups: [] });
    store.dispatch({ type: "region", region: "right", visible: false });
    expect(layout(store).right.visible).toBe(false);
  });
});

describe("per-region panel instances", () => {
  it("opens a second Explorer in another region and keeps the first", () => {
    const { store } = setup();
    store.openIn("files", { region: "right" });
    expect(locatePanel(layout(store), "files")?.region).toBe("left");
    expect(locatePanel(layout(store), "files@2")?.region).toBe("right");
    expect(store.getSnapshot().canUndo).toBe(true);
  });

  it("focusing the region's instance adds no undo step", () => {
    const { store } = setup();
    store.openIn("files", { region: "right" });
    const undo = store.getSnapshot().canUndo;
    store.openIn("files", { region: "right" });
    expect(store.getSnapshot().canUndo).toBe(undo);
  });

  it("undo removes a newly created instance but keeps the canonical tool", () => {
    const { store } = setup();
    store.openIn("files", { region: "right" });
    store.undo();
    expect(locatePanel(layout(store), "files@2")).toBeUndefined();
    expect(locatePanel(layout(store), "files")?.region).toBe("left");
  });

  it("dropping a tool onto a region that already owns it focuses the twin without history", () => {
    const { store } = setup();
    store.dispatch({ type: "open", panel: "changes" });
    store.openIn("files", { region: "right" });
    const group = layout(store).right.groups[0]!;
    store.dispatch({ type: "activate", groupId: group.id, panel: "changes" });
    const undo = store.getSnapshot().canUndo;
    store.dispatch({ type: "move", panels: ["files@2"], target: { region: "left" } });
    expect(locatePanel(layout(store), "files@2")?.region).toBe("right");
    // The drop focuses the region's own Explorer; the twin stays where it was.
    expect(layout(store).right.groups[0]!.active).toBe("changes");
    expect(layout(store).cards.files.collapsed).toBe(false);
    expect(store.getSnapshot().canUndo).toBe(undo);
  });
});

it("gives a Chat its compact context rail and restores the project's panels on return", () => {
  const store = new DockStore(null);
  const project = { target: "local", project: "notes", session: "agent" };
  store.switchScope(project, false);
  const before = store.getSnapshot().layout;
  store.switchScope({ target: "local", project: CHAT_WORKSPACE_ID, session: "writing", draft: true }, false);
  const chat = store.getSnapshot().layout;
  expect(chat.rail).toMatchObject({ mode: "compact", panels: ["context"] });
  expect(chat.left.panels).toEqual([]);
  expect(chat.right.visible || chat.bottom.visible).toBe(false);
  expect(store.getSnapshot().modified).toBe(false);

  store.dispatch({ type: "move", panels: ["token-counter"], target: { region: "bottom" } });
  const preset = store.savePreset("Chat tools");
  const customized = store.getSnapshot().layout;
  store.dispatch({ type: "hide", panels: ["token-counter"] });
  store.resetPreset();
  expect(store.getSnapshot().layout).toEqual(customized);

  store.applyPreset("debug");
  expect(store.getSnapshot().layout.rail.panels).toEqual(["context"]);
  expect(store.getSnapshot().layout.bottom.groups).toEqual([]);
  expect(locatePanel(store.getSnapshot().layout, "git")).toBeUndefined();
  expect(store.getSnapshot().modified).toBe(false);
  store.applyPreset("default");
  expect(store.getSnapshot().layout).toEqual(chat);
  store.applyPreset(preset);
  expect(store.getSnapshot().layout).toEqual(customized);
  store.resetFactory();
  expect(store.getSnapshot().layout).toEqual(chat);

  store.switchScope(project, false);
  expect(store.getSnapshot().layout).toEqual(before);
  store.dispose();
});
