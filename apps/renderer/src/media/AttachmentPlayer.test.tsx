import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { UserContentView } from "../content";
import { I18nProvider } from "../i18n";
import { AttachmentPlayerProvider } from "./AttachmentPlayer";
import { readMediaBlob } from "./readMediaBlob";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it("loads a sent recording only on click and revokes playback when its conversation changes", async () => {
  const uri = "local://attachment-1d183062-a93e-433a-8977-bafef43ccdd1.wav";
  const query = vi.fn(async () => ({ data: btoa("audio"), mimeType: "audio/wav" }));
  const client = { query } as unknown as StudioClient;
  const revokeObjectURL = vi.fn();
  vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: () => "blob:test-recording", revokeObjectURL }));
  const page = (owner: string, lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
    <AttachmentPlayerProvider client={client} sessionId={owner} owner={owner}>
      <UserContentView sessionId={owner} richText={["Listen ", { type: "audio", n: 1, link: uri }]} />
    </AttachmentPlayerProvider>
  </I18nProvider>;
  const view = render(page("one", "zh"));
  expect(query).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /音频1/ }));
  await waitFor(() => expect(document.querySelector("audio")?.src).toBe("blob:test-recording"));
  view.rerender(page("one", "en"));
  expect(screen.getByRole("dialog", { name: "Audio1" })).toBeTruthy();
  expect(query).toHaveBeenCalledExactlyOnceWith("composer.attachment.read", { sessionId: "one", uri, offset: 0 });
  view.rerender(page("two", "en"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-recording");
  expect(query).toHaveBeenCalledOnce();
});

it("aborts cleanly during pending polling and rejects non-advancing offsets", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const load = vi.fn(async () => ({ pending: true as const }));
  const pending = readMediaBlob(load, controller.signal);
  const aborted = expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
  controller.abort();
  await aborted;

  await expect(readMediaBlob(async () => ({ data: btoa("ab"), next: 0 }), new AbortController().signal))
    .rejects.toThrow("Invalid media chunk offset");

  const stuck = readMediaBlob(async () => ({ pending: true }), new AbortController().signal);
  const timedOut = expect(stuck).rejects.toThrow("Media attachment timed out");
  for (let i = 0; i < 245; i++) await vi.advanceTimersByTimeAsync(500);
  await timedOut;
});
