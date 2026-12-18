import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { previewWrappedDeck } from "../preview/wrappedPreview";
import { WrappedDialog } from "./WrappedDialog";

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([true, false])("keeps the active card, year and starred selection across zh/en/zh (preview %s)", async preview => {
  if (preview) localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const query = vi.fn(async () => previewWrappedDeck(2025, false));
  const client = { query } as unknown as StudioClient;
  const close = vi.fn();
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><WrappedDialog client={client} sessionId="s" initialYear="2025" onClose={close} /></PreviewModeProvider>
  </I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(await screen.findByRole("button", { name: "下一张" }));
  fireEvent.click(screen.getByRole("button", { name: /收藏 共同工作/ }));
  view.rerender(page("en"));
  expect(screen.getByRole("img").getAttribute("alt")).toContain("Hours together");
  expect(screen.getByRole("button", { name: "Star Hours together" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("button", { name: "Download starred GIF (1)" }).hasAttribute("disabled")).toBe(preview);
  view.rerender(page("zh"));
  expect((screen.getByRole("textbox", { name: "年份" }) as HTMLInputElement).value).toBe("2025");
  expect(screen.getByText("下载收藏卡片 GIF（1）")).toBeTruthy();
  expect(query).toHaveBeenCalledTimes(preview ? 0 : 1);
  if (!preview) expect(query).toHaveBeenCalledWith("stats.wrapped.read", { sessionId: "s", year: "2025" });
  fireEvent.keyDown(window, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});

it("starts the soundtrack on request and stops it when switching years", async () => {
  const start = vi.fn();
  const close = vi.fn();
  vi.stubGlobal("AudioContext", class {
    sampleRate = 48_000;
    createBuffer() { return { copyToChannel: vi.fn() }; }
    close = close;
  });
  vi.stubGlobal("Worker", class {
    onmessage?: (event: { data: { samples: Float32Array; start: number } }) => void;
    postMessage(rate: number) {
      if (rate === 48_000) this.onmessage?.({ data: { samples: new Float32Array([0, 0.5]), start: 0 } });
    }
    terminate() {}
  });
  vi.stubGlobal("GainNode", class { connect() {} });
  vi.stubGlobal("AudioBufferSourceNode", class {
    connect(gain: GainNode) { return gain; }
    start = start;
  });
  const client = { query: async () => previewWrappedDeck(2025, false) } as unknown as StudioClient;
  render(<I18nProvider forcedLanguage="en"><WrappedDialog client={client} sessionId="s" initialYear="2025" onClose={vi.fn()} /></I18nProvider>);
  const toggle = await screen.findByRole("button", { name: "Soundtrack" });
  expect(start).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(start).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole("textbox", { name: "Year" }), { target: { value: "2024" } });
  fireEvent.click(screen.getByRole("button", { name: "Show year" }));
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it("downloads a multi-part GIF only after explicit selection and never sends the card SVG back", async () => {
  const query = vi.fn().mockResolvedValueOnce(previewWrappedDeck(2025, false))
    .mockResolvedValueOnce({ pending: false, data: btoa("GIF8"), next: 4 })
    .mockResolvedValueOnce({ pending: false, data: btoa("9a") });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const createObjectURL = vi.fn(() => "blob:wrapped");
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL }));
  render(<I18nProvider forcedLanguage="en"><WrappedDialog client={{ query } as unknown as StudioClient} sessionId="s" initialYear="" onClose={vi.fn()} /></I18nProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Star Hours together" }));
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Download starred GIF (1)" }));
  await waitFor(() => expect(click).toHaveBeenCalledOnce());
  expect(query).toHaveBeenLastCalledWith("stats.wrapped.gif", { sessionId: "s", deckId: "demo", ids: ["hours"], offset: 4 });
  expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: "image/gif", size: 6 }));
});
