import { selectOption } from "../test/selectOption";
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientEvent, StudioClient } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, SessionSpeedState, StudioSpeed } from "@omp-studio/studio-protocol";
import { PREVIEW_SPEED } from "../preview/sessionOptionsPreview";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { ComposerSpeedControl } from "./ComposerSpeedControl";
afterEach(() => { cleanup(); localStorage.clear(); });
it("keeps the toolbar panel open while choosing a speed and dismisses it on an outside press", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn() } as unknown as StudioClient;
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <textarea defaultValue="草稿" />
        <ComposerSpeedControl client={client} available={false} toolbar />
      </PreviewModeProvider>
    </I18nProvider>,
  );

  fireEvent.click(screen.getByLabelText("服务档位"));
  const select = await screen.findByRole("combobox", { name: "服务档位" });
  fireEvent.pointerDown(screen.getByText(/仅列出当前模型/));
  fireEvent.click(select);
  const fast = screen.getByRole("option", { name: "Fast" });
  fireEvent.pointerDown(fast);
  fireEvent.click(fast);
  expect(screen.getByRole("combobox").textContent).toBe("Fast");

  fireEvent.pointerDown(screen.getByRole("textbox"));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(client.command).not.toHaveBeenCalled();
});

it("refreshes on snapshot model and suffix-tier changes and discards the retired model read", async () => {
  let next: SessionSpeedState = { ...PREVIEW_SPEED, model: "test/first", selected: "fast" };
  let release!: () => void;
  let delayed = true;
  const listeners = new Set<(event: ClientEvent) => void>();
  const commands: Record<string, unknown> = {};
  let serial = 0;
  const client = {
    command: vi.fn(async () => {
      const requestId = String(++serial);
      const result = next;
      if (delayed) { delayed = false; await new Promise<void>(resolve => { release = resolve; }); }
      commands[requestId] = { status: "completed", result: { result } };
      return { requestId };
    }), getState: () => ({ commands }),
    subscribe: (_scope: unknown, listener: (event: ClientEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><ComposerSpeedControl client={client} sessionId="s" available /></I18nProvider>;
  const view = render(page("zh"));
  await act(async () => {});
  next = { ...PREVIEW_SPEED, model: "test/second", selected: "ultrafast", fastActive: true };
  const publish = () => act(() => { for (const listener of listeners) listener({ kind: "snapshot", snapshot: { sessionId: "s", model: { selector: next.model, provider: "test", id: "second", speed: next.selected } } as OperatorStateSnapshot } as ClientEvent); });
  publish();
  await waitFor(() => expect(screen.getByRole("combobox").textContent).toBe("Ultrafast"));
  await act(async () => release());
  expect(screen.getByRole("combobox").textContent).toBe("Ultrafast");
  next = { ...next, selected: "normal", fastActive: false };
  publish();
  expect(screen.getByRole("combobox").textContent).toBe("Normal");
  await act(async () => {});
  const reads = (client.command as ReturnType<typeof vi.fn>).mock.calls.length;
  view.rerender(page("en"));
  expect(screen.getByRole("combobox", { name: "Service speed" }).textContent).toBe("Normal");
  view.rerender(page("zh"));
  expect(screen.getByRole("combobox", { name: "服务档位" }).textContent).toBe("Normal");
  expect(client.command).toHaveBeenCalledTimes(reads);
  next = { ...next, selected: "fast", fastActive: true, supported: ["normal"] };
  publish();
  await screen.findByText(/当前请求使用 Fast/);
  expect(screen.getByRole<HTMLButtonElement>("combobox").disabled).toBe(true);
  expect(screen.getByRole("combobox").textContent).toBe("Fast");
});
it("preview exposes supported speeds and preserves its selection when the menu reopens without a native write", async () => {
 localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
 const client = { command: vi.fn() } as unknown as StudioClient;
 function Harness() {
  const [selected, setSelected] = useState<StudioSpeed>("normal"); const [shown, setShown] = useState(true);
  return <><button onClick={() => setShown(value => !value)}>Toggle menu</button>{shown ? <ComposerSpeedControl client={client} available={false} previewSelected={selected} onPreviewChange={setSelected}/> : null}</>;
 }
 render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled><Harness/></PreviewModeProvider></I18nProvider>);
 const select = await screen.findByRole("combobox", { name: "服务档位" });
 fireEvent.click(select);
 expect(screen.getAllByRole("option").map(option => option.textContent)).toEqual(["Normal", "Fast", "Ultrafast", "Slow"]);
 selectOption(select, "Ultrafast"); expect((select as HTMLButtonElement).textContent).toBe("Ultrafast");
 fireEvent.click(screen.getByRole("button", { name: "Toggle menu" })); fireEvent.click(screen.getByRole("button", { name: "Toggle menu" }));
 expect((await screen.findByRole("combobox", { name: "服务档位" }) as HTMLButtonElement).textContent).toBe("Ultrafast"); expect(client.command).not.toHaveBeenCalled();
});
