import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_CHAT_SYSTEM_PROMPT, type ChatSystemPromptConfig } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { ChatSystemPromptControl } from "./ChatSystemPromptControl";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(navigator, "clipboard");
});

function mountDialog() {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.setAttribute("open", ""); },
  });
}

it("preserves a custom prompt while the mounted dialog changes languages", () => {
  mountDialog();
  function Draft() {
    const [config, setConfig] = useState<ChatSystemPromptConfig>({ mode: "default" });
    return <ChatSystemPromptControl config={config} locked={false} onChange={setConfig} />;
  }
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Draft /></I18nProvider>;
  const mounted = render(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: "系统提示词" }));
  expect((screen.getByRole("textbox", { name: "系统提示词" }) as HTMLTextAreaElement).value).toBe(DEFAULT_CHAT_SYSTEM_PROMPT);
  fireEvent.click(screen.getByRole("radio", { name: "自定义" }));
  const custom = screen.getByRole("textbox", { name: "系统提示词" }) as HTMLTextAreaElement;
  fireEvent.change(custom, { target: { value: "  用短句回答。  " } });
  mounted.rerender(view("en"));
  expect(screen.getByRole("textbox", { name: "System prompt" })).toBe(custom);
  expect(custom.value).toBe("  用短句回答。  ");
  expect((screen.getByRole("radio", { name: "Custom" }) as HTMLInputElement).checked).toBe(true);
  mounted.rerender(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: "保存设置" }));
  fireEvent.click(screen.getByRole("button", { name: "系统提示词" }));
  expect((screen.getByRole("textbox", { name: "系统提示词" }) as HTMLTextAreaElement).value).toBe("用短句回答。");
});

it("keeps a started session prompt read-only and can clone the settings", async () => {
  mountDialog();
  const prompt = { mode: "custom", text: "Use short sentences." } as const;
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const onChange = vi.fn();
  const onNewChat = vi.fn();
  render(<I18nProvider forcedLanguage="en">
    <ChatSystemPromptControl config={prompt} locked onChange={onChange} onNewChat={onNewChat} />
  </I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "System prompt locked" }));
  expect((screen.getByRole("textbox", { name: "System prompt" }) as HTMLTextAreaElement).readOnly).toBe(true);
  expect(screen.queryByRole("radio")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(prompt.text));
  fireEvent.click(screen.getByRole("button", { name: "Start a chat with this prompt" }));
  expect(onNewChat).toHaveBeenCalledWith(prompt);
  expect(onChange).not.toHaveBeenCalled();
});
