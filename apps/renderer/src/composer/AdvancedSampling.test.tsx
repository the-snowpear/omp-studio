import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { ComposerModelPicker } from "../ComposerModelPicker";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_SAMPLING } from "../preview/sessionOptionsPreview";
import { contractFixtures } from "@omp-studio/testkit";
import { createPreviewModelConfig } from "../preview/modelConfigFixtures";

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/"); });
const openSampling = async () => {
  fireEvent.click(screen.getByRole("button", { name: /^(高级采样|Advanced sampling)$/ }));
  const panel = screen.getByRole("dialog", { name: /^(高级采样|Advanced sampling)$/ });
  await within(panel).findByRole("spinbutton", { name: "temperature" });
};

it("offers preview sampling in the model picker with per-key reset and unchanged drafts on hot-switch", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const client = { query: vi.fn(), command: vi.fn() } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><ComposerModelPicker busy={false} preview client={client} can={() => true} onRun={vi.fn()} /></PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
  await openSampling();
  fireEvent.change(screen.getByRole("spinbutton", { name: "topP" }), { target: { value: "0.7" } });
  fireEvent.click(screen.getByRole("button", { name: "重置 temperature" }));
  const samplingTrigger = screen.getByRole("button", { name: "高级采样" });
  fireEvent.mouseEnter(screen.getByRole("button", { name: "更多模型" }));
  await screen.findByRole("listbox");
  expect(screen.queryByRole("dialog", { name: "高级采样" })).toBeNull();
  fireEvent.mouseEnter(samplingTrigger);
  await screen.findByRole("dialog", { name: "高级采样" });
  expect(screen.queryByRole("listbox")).toBeNull();
  expect((screen.getByRole("spinbutton", { name: "temperature" }) as HTMLInputElement).value).toBe("");
  view.rerender(page("en"));
  expect((screen.getByRole("spinbutton", { name: "topP" }) as HTMLInputElement).value).toBe("0.7");
  expect(screen.getByText("Effective: 0.4")).toBeTruthy();
  expect(screen.getByText("Inherited: 0.4")).toBeTruthy();
  expect(screen.queryByText("Demo")).toBeNull();
  view.rerender(page("zh"));
  expect((screen.getByRole("spinbutton", { name: "topP" }) as HTMLInputElement).value).toBe("0.7");
  expect(screen.getByText("实际生效: 0.4")).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});

it("reads real sampling and resets only the authored key without writing global models", async () => {
  const snapshot = contractFixtures.bootstrap.snapshot!;
  const sessionId = snapshot.sessionId;
  let result = { ...PREVIEW_SAMPLING, sessionId };
  const receipts: Record<string, unknown> = {};
  const client = {
    query: vi.fn(async () => createPreviewModelConfig(false)),
    command: vi.fn(async (name: string, input: { parameter?: "temperature" | "topP" | "topK"; value?: number | null }) => {
      if (name === "session.sampling.set") {
        const key = input.parameter!;
        result = { ...result, [key]: { ...result[key], authored: input.value!, effective: input.value ?? result[key].inherited } };
      }
      const requestId = String(Object.keys(receipts).length);
      receipts[requestId] = { status: "completed", result: { result } }; return { requestId };
    }), getState: () => ({ commands: receipts }), subscribe: () => () => {},
  } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ComposerModelPicker busy={false} preview={false} client={client} snapshot={snapshot} can={() => true} onRun={vi.fn()} /></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "选择模型" }));
  await act(async () => {});
  expect(client.command).not.toHaveBeenCalled();
  await openSampling();
  expect(client.command).toHaveBeenCalledWith("session.sampling.get", { sessionId });
  fireEvent.change(screen.getByRole("spinbutton", { name: "topK" }), { target: { value: "22" } });
  view.rerender(page("en"));
  fireEvent.click(screen.getByRole("button", { name: "Reset temperature" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.sampling.set", { sessionId, parameter: "temperature", value: null }));
  await screen.findByText("Effective: 0.4");
  view.rerender(page("zh"));
  expect((screen.getByRole("spinbutton", { name: "topK" }) as HTMLInputElement).value).toBe("22");
  const row = screen.getByRole("spinbutton", { name: "topK" }).closest("form")!;
  fireEvent.click(within(row).getByRole("button", { name: "应用" }));
  await waitFor(() => expect(client.command).toHaveBeenCalledWith("session.sampling.set", { sessionId, parameter: "topK", value: 22 }));
});
