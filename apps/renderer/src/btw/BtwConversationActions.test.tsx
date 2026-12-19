import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { invokeUpgrade } from "../runtimeUpgrade";
import { BtwConversationActions } from "./BtwConversationActions";
import { useBtwSession } from "./useBtwSession";

vi.mock("../runtimeUpgrade", () => ({ useUpgradeAvailable: () => true, invokeUpgrade: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const client = { command: vi.fn() } as unknown as StudioClient;
function Topic({ preview }: { preview: boolean }) {
  const session = useBtwSession({ snapshot: null, client, preview, sessionId: "one", canCommand: true });
  return <>
    <button onClick={() => void session.selectTopic?.("demo-topic")}>topic</button>
    <BtwConversationActions key={session.conversation?.revision} session={session} />
    {session.error && <span role="alert">{session.error}</span>}
  </>;
}

it.each([false, true])("copies both turns and confirms before sending the exact topic revision (preview %s)", async preview => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const text = "Q: first\n\nA: one\n\nQ: next\n\nA: two";
  let attempts = 0;
  vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
    if (kind === "btw.history.list") return { sessionId: "one", topics: [] };
    if (kind === "btw.history.read") return {
      sessionId: "one", topicId: "demo-topic", conversation: { text, revision: "r2", transfer: "ready" as const },
      turns: ["first", "next"].map((question, index) => ({
        question, answer: index ? "two" : "one", status: "complete" as const, createdAt: index, updatedAt: index,
      })),
    };
    if (kind === "btw.history.steer") {
      if (++attempts === 1) throw new Error("busy");
      return { sent: true as const };
    }
    throw new Error(kind);
  });
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><Topic preview={preview} /></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByText("topic"));
  fireEvent.click(await screen.findByText("复制整段"));
  await screen.findByText("已复制整段");
  expect(writeText).toHaveBeenCalledWith(preview ? expect.stringMatching(/Q: .*为什么[\s\S]*Q: 应该怎样验证/) : text);
  fireEvent.click(screen.getByText("整段转交主会话"));
  view.rerender(page("en"));
  fireEvent.click(screen.getByText("Cancel"));
  expect(attempts).toBe(0);
  fireEvent.click(screen.getByText("Send conversation to main"));
  view.rerender(page("zh"));
  fireEvent.click(screen.getByText("确认转交"));
  if (!preview) {
    await screen.findByRole("alert");
    expect(invokeUpgrade).toHaveBeenCalledWith(client, "btw.history.steer", { sessionId: "one", topicId: "demo-topic", revision: "r2" });
    fireEvent.click(screen.getByText("整段转交主会话"));
    fireEvent.click(screen.getByText("确认转交"));
  }
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "整段已转交" }).disabled).toBe(true));
  expect(attempts).toBe(preview ? 0 : 2);
  if (preview) expect(invokeUpgrade).not.toHaveBeenCalled();
  expect(client.command).not.toHaveBeenCalled();
});
