import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler } from "react";
import { isInaccessible } from "@testing-library/dom";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientContextScope, ClientTransport, ConversationTranscriptReadPage, QueryInput, WorkspaceId } from "@omp-studio/client-contract";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import { App } from "../App";
import { __resetAppSettingsForTests, updateAppSettings } from "../settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "../onboarding/onboardingState";
import { collectRendererResources } from "../rendererResources";
import { createChipElement, readDoc } from "../composer/editorDom";
import { snapshotFromDoc } from "../composer/serialize";
import * as ingest from "../composer/ingest";
import type { PromptImage } from "../composer/types";

vi.setConfig({ testTimeout: 15_000 });
afterEach(async () => {
  cleanup();
  await new Promise(resolve => setTimeout(resolve, 0));
  window.dispatchEvent(new Event("pagehide"));
  localStorage.clear(); __resetAppSettingsForTests(null);
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function fixture(beforeBootstrap?: () => Promise<void>, beforePageRead?: () => Promise<void>) {
  const workspaceId = "residency-project" as WorkspaceId;
  const history = contractFixtures.queryResponses["history.list"];
  if (!history.ok) throw new Error("Expected history fixture");
  const entries = Array.from({ length: 6 }, (_, index) => ({ ...history.result.entries[0]!,
    historyId: `residency-history-${index}`, threadId: `residency-thread-${index}`, sessionId: `residency-session-${index}`, title: `Residency session ${index}` }));
  const counts = { opened: 0, closed: 0, projectsOpened: 0, projectsClosed: 0 };
  function transport(scope?: ClientContextScope): ClientTransport {
    let closed = false;
    return {
      openContext: async next => { if (next.sessionId) counts.opened++; else counts.projectsOpened++; return transport(next); },
      bootstrap: async () => {
        if (scope) await beforeBootstrap?.();
        const { snapshot: _snapshot, stateVersion: _version, ...base } = structuredClone(contractFixtures.bootstrap);
        return { ...base, runtime: { status: "unavailable", classification: "unavailable" },
          selected: { workspaceId, ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}) },
          residents: { generatedAt: "2026-11-09T00:00:00Z", residents: [] } };
      },
      query: async request => {
        const result = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
        if (request.queryName === "projects.list") result.result = { activeWorkspaceId: workspaceId, workspaces: [{ workspaceId, name: "Residency project", active: true, lastOpenedAt: "2026-11-09T00:00:00Z" }] };
        if (request.queryName === "history.list") result.result = { entries, total: entries.length };
        if (request.queryName === "session.transcript.readPage") {
          if (beforePageRead) await beforePageRead();
          const sessionId = (request.input as QueryInput<"session.transcript.readPage">).sessionId;
          const page = result.result as ConversationTranscriptReadPage;
          result.result = { ...page, sessionId, items: page.items.map(item => item.kind === "message" && item.role === "user"
            ? { ...item, content: [{ type: "text", text: `Archive of ${sessionId}` }] } : item) };
        }
        if (request.queryName === "session.agents.list") result.result = { sessionId: scope?.sessionId, agents: [] };
        if (request.queryName === "residents.list") result.result = { generatedAt: "2026-11-09T00:00:00Z", residents: [] };
        return result;
      },
      command: async () => { throw new Error("Residency tests do not execute commands"); },
      subscribe: () => () => {},
      close: async () => { if (!closed) { closed = true; if (scope?.sessionId) counts.closed++; else if (scope) counts.projectsClosed++; } },
    };
  }
  return { counts, client: new StudioClientImpl(transport()) };
}

async function mount(input = fixture(), startupPage: "home" | "workbench" = "workbench", onCommit?: () => void) {
  localStorage.setItem("omp.previewMode", "0");
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
  __resetAppSettingsForTests(JSON.stringify({ language: "en", theme: "light", restoreLastSession: false, rememberLayout: false, startupPage }));
  // These APIs exist in Electron but not jsdom, as in the window integration harness.
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  const app = <App client={input.client} />;
  render(onCommit ? <Profiler id="workspace" onRender={onCommit}>{app}</Profiler> : app);
  await waitFor(() => startupPage === "home"
    ? expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe("home")
    : expect(row(0)).toBeDefined());
  return input;
}
function row(index: number) {
  return [...document.querySelectorAll<HTMLButtonElement>("#projectList .thread")].find(button => button.textContent?.includes(`Residency session ${index}`));
}
async function select(index: number) {
  await waitFor(() => expect(row(index)).toBeDefined());
  fireEvent.click(row(index)!);
  await waitFor(() => expect(document.querySelector(".cw-main-conversation #appRoot[aria-busy=true]")).toBeNull());
  await waitFor(() => expect(row(index)?.classList.contains("active")).toBe(true));
}

function navigateTo(name: "Chat" | "History") {
  fireEvent.click(within(screen.getByRole("navigation", { name: "Primary" })).getByRole("button", { name }));
}
async function expectConversation(index: number) {
  await waitFor(() => expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBeUndefined());
  await waitFor(() => expect(row(index)?.classList.contains("active")).toBe(true));
  const transcript = screen.getByRole("log");
  expect(isInaccessible(transcript)).toBe(false);
  await waitFor(() => expect(transcript.textContent).toContain("world"));
}

it.each([false, true])("honors Home on launch, then shows an explicitly opened offline archive (restored workspace=%s)", async restored => {
  if (restored) {
    await mount();
    await select(0);
    cleanup();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  await mount(fixture(), "home");
  expect(isInaccessible(document.querySelector("#pageBody")!)).toBe(false);
  navigateTo("Chat");
  await waitFor(() => expect(row(1)).toBeDefined());
  expect(isInaccessible(row(1)!)).toBe(false);
  fireEvent.click(row(1)!);
  await expectConversation(1);
});

it.each([false, true])("opens a conversation from History instead of restoring its page route (released=%s)", async released => {
  const input = await mount();
  await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  editor.textContent = "draft retained across page navigation"; fireEvent.input(editor);
  navigateTo("History");
  await waitFor(() => expect(document.querySelector("#pageBody")?.getAttribute("data-route")).toBe("history"));
  const target = released ? 1 : 0;
  // The lazy History content loads after its route shell appears.
  fireEvent.click(await screen.findByRole("link", { name: new RegExp(`^Residency session ${target}`) }, { timeout: 5_000 }));
  if (released) {
    await expectConversation(1);
    await waitFor(() => expect(input.counts.closed).toBe(1));
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    fireEvent.click(row(0)!);
  }
  await expectConversation(0);
  expect(document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!.textContent).toBe("draft retained across page navigation");
});

it("keeps only the displayed conversation engine and closes replaced contexts while offline", async () => {
  const baseline = collectRendererResources()["engines.active"] ?? 0;
  const input = await mount();
  for (let index = 0; index < 6; index++) {
    await select(index);
    await waitFor(() => expect(input.counts.closed).toBe(index));
    expect(collectRendererResources()["engines.active"]).toBe(baseline + 1);
    await waitFor(() => expect(window.ompSessionPerf.snapshot().counters["real.hosts"]).toBe(1));
  }
  expect(input.counts.opened).toBe(6);
  expect(input.counts.projectsOpened).toBe(1);
  expect(window.ompSessionPerf.snapshot().counters["real.mountedDocuments"]).toBe(1);
  expect(window.ompSessionPerf.snapshot(true).counters["real.detachedNodes"]).toBe(0);
});

it("keeps one editor DOM and restores isolated drafts while replacing conversation contexts", async () => {
  await mount();
  await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  editor.textContent = "draft"; fireEvent.input(editor);
  editor.textContent = "draft typed just before switching"; fireEvent.input(editor);
  await select(1);
  expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
  await waitFor(() => expect(editor.textContent).toBe(""));
  editor.textContent = "second session draft"; fireEvent.input(editor);
  await select(0);
  const restored = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  expect(restored).toBe(editor);
  await waitFor(() => expect(restored.textContent).toBe("draft typed just before switching"));
  await select(1);
  expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
  await waitFor(() => expect(editor.textContent).toBe("second session draft"));
  expect(document.querySelectorAll(".cw-main-conversation [contenteditable=true]")).toHaveLength(1);
  expect(window.ompSessionPerf.snapshot(true).counters["real.detachedNodes"]).toBe(0);
});

it("shows the selected archive and restores its draft on the first warm commit while Host reads are blocked", async () => {
  const gate = Promise.withResolvers<void>();
  let blocked = false;
  const waitForHost = () => blocked ? gate.promise : Promise.resolve();
  let first: { body: string | null; visible: boolean; draft: string | null } | undefined;
  await mount(fixture(waitForHost, waitForHost), "workbench", () => {
    if (!blocked || first || !row(0)?.classList.contains("active")) return;
    const body = document.querySelector<HTMLElement>(".cw-main-conversation .convo-body");
    first = { body: body?.textContent ?? null,
      visible: body?.dataset.phase === "idle" && !body.closest("[inert], [hidden]") && !document.querySelector(".cw-main-conversation .cw-content-loading"),
      draft: document.querySelector(".cw-main-conversation [contenteditable]")?.textContent ?? null };
  });
  await select(0);
  await screen.findByText("Archive of residency-session-0");
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  editor.textContent = "first document draft"; fireEvent.input(editor);
  await select(1);
  await screen.findByText("Archive of residency-session-1");
  editor.textContent = "second document draft"; fireEvent.input(editor);
  editor.focus();
  try {
    blocked = true;
    fireEvent.click(row(0)!);
    expect(first?.body).toContain("Archive of residency-session-0");
    expect(first?.body).not.toContain("Archive of residency-session-1");
    expect(first?.visible).toBe(true);
    expect(first?.draft).toBe("first document draft");
    expect(document.querySelector(".cw-main-conversation [contenteditable]")).toBe(editor);
    expect(document.activeElement).toBe(editor);
  } finally { await act(async () => gate.resolve()); }
});

it.each([false, true])("keeps the target editor usable during cold loading without stealing focus (click=%s)", async clickElsewhere => {
  const gate = Promise.withResolvers<void>();
  let blocked = false;
  const waitForHost = () => blocked ? gate.promise : Promise.resolve();
  await mount(fixture(waitForHost, waitForHost));
  await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation #composerInput")!;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  editor.focus();
  blocked = true;
  fireEvent.click(row(1)!);
  await waitFor(() => expect(document.querySelector(".cw-main-conversation .cw-content-loading")).not.toBeNull());
  expect(editor.closest("[inert]")).toBeNull();
  expect(document.activeElement).toBe(editor);
  editor.textContent = "typed before Host was ready";
  fireEvent.input(editor);
  if (clickElsewhere) act(() => editor.blur());
  await act(async () => gate.resolve());
  await waitFor(() => expect(editor.closest("[inert]")).toBeNull());
  expect(editor.textContent).toBe("typed before Host was ready");
  expect(document.activeElement).toBe(clickElsewhere ? document.body : editor);
});

it("isolates image and lock chips by conversation and preserves their identities through language switches", async () => {
  await mount();
  await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  editor.focus();
  editor.textContent = "private draft "; fireEvent.input(editor);
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN0cAAAAASUVORK5CYII=";
  const bytes = Uint8Array.from(atob(data), value => value.charCodeAt(0));
  const file = new File([bytes], "draft.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => "" } });
  const image = await waitFor(() => {
    const chip = editor.querySelector<HTMLElement>(".cm-chip-image[data-chip]");
    expect(chip).not.toBeNull(); return chip!;
  });
  const imageId = JSON.parse(image.dataset.chip!).id;
  const secret = { id: "secret-chip", kind: "secret" as const, label: "Lock1", sessionRef: { sessionId: "residency-session-0", ref: "secret-ref" }, secretAtom: { kind: "secret" as const, id: "protected-id", n: 1, ref: "secret-ref", ephemeral: false } };
  editor.append(createChipElement(secret, document, false)); fireEvent.input(editor);
  await select(1);
  expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
  await waitFor(() => expect(editor.querySelectorAll(".cm-chip")).toHaveLength(0));
  expect(editor.textContent).not.toContain("private draft");
  await select(0);
  await waitFor(() => expect(editor.querySelectorAll(".cm-chip")).toHaveLength(2));
  const restoredImage = editor.querySelector<HTMLElement>(".cm-chip-image")!;
  const restoredSecret = editor.querySelector<HTMLElement>(".cm-chip-secret")!;
  for (const language of ["zh", "en", "zh"] as const) {
    act(() => updateAppSettings({ language }));
    expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
    expect(editor.querySelector(".cm-chip-image")).toBe(restoredImage);
    expect(editor.querySelector(".cm-chip-secret")).toBe(restoredSecret);
    expect(JSON.parse(restoredImage.dataset.chip!).id).toBe(imageId);
    expect(JSON.parse(restoredImage.dataset.chip!).label).toBe(language === "zh" ? "图1" : "Img1");
    expect(JSON.parse(restoredSecret.dataset.chip!)).toMatchObject({ id: secret.id, secretAtom: secret.secretAtom, sessionRef: secret.sessionRef });
    expect(editor.textContent).toContain("private draft");
  }
  expect(window.ompSessionPerf.snapshot(true).counters["real.detachedNodes"]).toBe(0);
});

it("does not insert an image decoded for a departed conversation into the reused editor", async () => {
  await mount(); await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  editor.focus(); editor.textContent = "first draft"; fireEvent.input(editor);
  const decoding = Promise.withResolvers<PromptImage>();
  const read = vi.spyOn(ingest, "fileToPromptImage").mockReturnValueOnce(decoding.promise);
  const file = new File(["pending"], "pending.png", { type: "image/png" });
  fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => "" } });
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  const savedText = snapshotFromDoc(readDoc(editor, new Map())).text;
  await select(1);
  expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
  editor.textContent = "second draft"; fireEvent.input(editor);
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN0cAAAAASUVORK5CYII=";
  await act(async () => decoding.resolve({ type: "image", mimeType: "image/png", data }));
  expect(editor.textContent).toBe("second draft");
  expect(editor.querySelector(".cm-chip-image")).toBeNull();
  await select(0);
  await waitFor(() => expect(editor.textContent).toBe(savedText));
  expect(editor.querySelector(".cm-chip-image")).toBeNull();
});

it("closes the previous conversation's model menu while retaining the editor", async () => {
  await mount(); await select(0);
  const editor = document.querySelector<HTMLElement>(".cw-main-conversation [contenteditable=true]")!;
  const modelButton = () => document.querySelector<HTMLButtonElement>(".cw-main-conversation .meta-model")!;
  fireEvent.click(modelButton());
  expect(modelButton().getAttribute("aria-expanded")).toBe("true");
  await select(1);
  expect(document.querySelector(".cw-main-conversation [contenteditable=true]")).toBe(editor);
  expect(modelButton().getAttribute("aria-expanded")).toBe("false");
});

it("releases a context even when switching away before its bootstrap completes", async () => {
  let finish!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const input = await mount(fixture(() => pending));
  fireEvent.click(row(0)!);
  await waitFor(() => expect(input.counts.opened).toBe(1));
  await waitFor(() => expect(row(1)).toBeDefined());
  fireEvent.click(row(1)!);
  await waitFor(() => expect(input.counts.closed).toBe(1));
  finish();
  await waitFor(() => expect(document.querySelector(".cw-main-conversation #appRoot[aria-busy=true]")).toBeNull());
  await waitFor(() => expect(window.ompSessionPerf.snapshot().counters["real.hosts"]).toBe(1));
  expect(input.counts.opened).toBe(2);
});

it("preserves sidebar scroll across a cold switch while the incoming conversation loads", async () => {
  let blockNext = false;
  const gate = Promise.withResolvers<void>();
  const waitForHost = () => blockNext ? gate.promise : Promise.resolve();
  const input = await mount(fixture(waitForHost, waitForHost));
  await select(0);
  const projectList = document.querySelector<HTMLElement>("#projectList")!;
  projectList.scrollTop = 180;
  fireEvent.scroll(projectList);
  blockNext = true;
  fireEvent.click(row(1)!);
  await waitFor(() => expect(input.counts.opened).toBe(2));
  expect(isInaccessible(row(2)!)).toBe(false);
  expect(document.querySelector<HTMLElement>("#projectList")?.scrollTop).toBe(180);
  expect(document.querySelector(".cw-main-conversation .convo-wrap")?.hasAttribute("inert")).toBe(false);
  gate.resolve();
  await expectConversation(1);
  expect(document.querySelector<HTMLElement>("#projectList")?.scrollTop).toBe(180);
});
