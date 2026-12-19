import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientTransport } from "@omp-studio/client-contract";
import { App } from "./App";
import { createChipElement } from "./composer/editorDom";
import { __resetAppSettingsForTests } from "./settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "./settings/startupNotice";

const probe = vi.hoisted(() => ({ ask: vi.fn(async () => true) }));
vi.mock("./btw/useBtwSession", async original => {
  const module = await original<typeof import("./btw/useBtwSession")>();
  return { ...module, useBtwSession: (input: Parameters<typeof module.useBtwSession>[0]) => ({ ...module.useBtwSession(input), ask: probe.ask }) };
});
const clients: StudioClientImpl[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) await client.close();
  localStorage.clear();
  __resetAppSettingsForTests(null);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function mountRunningComposer() {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem("omp.previewMode", "0");
  __resetAppSettingsForTests(JSON.stringify({ language: "en", startupPage: "workbench", restoreLastSession: false, rememberLayout: false }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const bootstrap = structuredClone(contractFixtures.bootstrap);
  const initial = { ...bootstrap, snapshot: { ...bootstrap.snapshot!, isStreaming: true } };
  const command = vi.fn(async (request: { commandName: string; requestId: string }) => ({ commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() }));
  const client = new StudioClientImpl({
    bootstrap: async () => ({ ...initial, cursor: "0", residents: { ...initial.residents, residents: [] } }),
    query: async (request: { queryName: string }) => {
      if (request.queryName === "commands.getManifest") {
        const response = structuredClone(contractFixtures.queryResponses["commands.getManifest"]);
        if (!response.ok) return response;
        return { ...response, result: { ...response.result, commands: [{ ...response.result.commands[0], id: "builtin.btw", name: "btw", description: "Ask a side question" }] } };
      }
      return structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]);
    },
    command, subscribe: () => () => {}, close: async () => {},
  } as unknown as ClientTransport);
  clients.push(client);
  render(<App client={client} />);
  await waitFor(() => expect(document.querySelector("#composerInput")).not.toBeNull());
  const editor = document.querySelector<HTMLElement>("#composerInput")!;
  editor.focus();
  return { editor, command };
}

async function pasteImage(editor: HTMLElement, text: string, extra: number[] = []) {
  editor.textContent = text;
  fireEvent.input(editor);
  const range = document.createRange(); range.selectNodeContents(editor); range.collapse(false);
  window.getSelection()!.removeAllRanges(); window.getSelection()!.addRange(range);
  const data = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN0cAAAAASUVORK5CYII=";
  const bytes = new Uint8Array([...Uint8Array.from(atob(data), char => char.charCodeAt(0)), ...extra]);
  const file = new File([bytes], "image.png", { type: "image/png" });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  fireEvent.paste(editor, { clipboardData: { files: [file], getData: () => "" } });
  await waitFor(() => expect(editor.querySelector(".cm-chip")).not.toBeNull());
  return data;
}

it("sends a clipboard image with /btw from the main composer while the main turn is running", async () => {
  const { editor, command } = await mountRunningComposer();
  const data = await pasteImage(editor, "/btw explain this image ");
  await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
  await waitFor(() => expect(probe.ask).toHaveBeenCalledWith(expect.stringContaining("explain this image"), true, [expect.objectContaining({ type: "image", mimeType: "image/png", data })], undefined));
  expect(command.mock.calls.some(([request]) => request.commandName === "core.prompt")).toBe(false);
});

it.each([
  { replace: false, expected: "clears an unchanged draft" },
  { replace: true, expected: "keeps a replacement image with the same marker" },
])("a ? receipt $expected", async ({ replace }) => {
  const { editor } = await mountRunningComposer();
  let finish!: (ok: boolean) => void;
  const receipt = new Promise<boolean>(resolve => { finish = resolve; });
  probe.ask.mockClear().mockReturnValueOnce(receipt);
  const text = "? compare this image ";
  await pasteImage(editor, text);
  await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
  await waitFor(() => expect(probe.ask).toHaveBeenCalledTimes(1));
  if (replace) await pasteImage(editor, text, [1]);
  await act(async () => { finish(true); await receipt; });
  if (replace) {
    expect(editor.querySelector(".cm-chip")).not.toBeNull();
    expect(editor.textContent).toContain("compare this image");
  } else {
    await waitFor(() => expect(editor.textContent).toBe(""));
  }
});

it("keeps audio in the composer when a ? question cannot carry it", async () => {
  const { editor } = await mountRunningComposer();
  probe.ask.mockClear();
  editor.textContent = "? listen ";
  editor.append(createChipElement({
    id: "clip", kind: "audio", label: "Audio1", atom: { type: "audio", n: 1, link: "local://clip.wav" },
  }, document, false));
  fireEvent.input(editor);
  await act(async () => { fireEvent.keyDown(editor, { key: "Enter" }); });
  await waitFor(() => expect(document.body.textContent).toContain("BTW supports text, file paths and images only."));
  expect(probe.ask).not.toHaveBeenCalled();
  expect(editor.textContent).toContain("Audio1");
});
