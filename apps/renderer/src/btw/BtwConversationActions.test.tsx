import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BtwSnapshot, StudioClient } from "@omp-studio/client-contract";
import { InlineBtwContext, InlineBtwNotes } from "./InlineBtwNote";
import { PREVIEW_ASIDE_TOPIC } from "../preview/btwPreview";
import { PreviewSurface } from "../preview/PreviewContext";
import { RunningSendPicker, useRunningSend } from "../composer/RunningSend";
import { snapshotFromText } from "../composer/serialize";
import { I18nProvider } from "../i18n";
import { invokeUpgrade } from "../runtimeUpgrade";
import { BtwConversationActions } from "./BtwConversationActions";
import { useBtwSession } from "./useBtwSession";

vi.mock("../runtimeUpgrade", () => ({ useUpgradeAvailable: () => true, invokeUpgrade: vi.fn() }));
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const client = { command: vi.fn() } as unknown as StudioClient;
const anchor = { topicId: PREVIEW_ASIDE_TOPIC, working: true, question: "Original question", scope: "one", anchorItemId: "item" };
function Aside({ snapshot }: { snapshot: BtwSnapshot | null }) {
  const preview = !snapshot;
  const session = useBtwSession({ snapshot, client: preview ? client : null, preview, sessionId: "one", canCommand: true });
  const route = useRunningSend({ owner: "one", active: true, steeringTarget: "steer", asideVersion: 2, canSteer: true, btw: session });
  return <PreviewSurface preview={preview}>
    <RunningSendPicker route={route} focus={() => {}} />
    <button onClick={() => void route.ask(snapshotFromText("Original question"), "item", () => {})}>ask</button>
    <button onClick={() => session.newTopic?.()}>new topic</button>
    <InlineBtwContext.Provider value={{ session, anchors: [anchor], openPanel: () => {} }}>
      <InlineBtwNotes itemIds={["item"]} />
    </InlineBtwContext.Provider>
  </PreviewSurface>;
}

it("keeps unanswered question delivery visible when browsing another topic, separate from sent actions", () => {
  const page = (lang: "zh" | "en", state: NonNullable<BtwSnapshot["handBack"]>["state"]) =>
    <I18nProvider forcedLanguage={lang}><Aside snapshot={{
      ephemeralId: "round", topicId: anchor.topicId, working: true, status: "completed", text: "Raw answer",
      handBack: { count: 2, state }, injection: { id: "action", state: "sent", text: "Act", before: "Raw answer", after: "" },
    }} /></I18nProvider>;
  const view = render(page("zh", "sending"));
  fireEvent.click(screen.getByText("new topic"));
  expect(screen.getByRole("button", { expanded: false }).textContent).toContain("2 条未答问题正在转交主会话");
  view.rerender(page("en", "held"));
  expect(screen.getByRole("button", { expanded: false }).textContent).toContain("Action sent to main · 2 unanswered questions held, not sent");
  view.rerender(page("zh", "sent"));
  expect(screen.getByRole("button", { expanded: false }).textContent).toContain("2 条未答问题已转交主会话");
  expect(screen.getByText("Raw answer")).toBeTruthy();
});

it("translates preview aside actions and the selected destination without resetting the follow-up draft", async () => {
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><Aside snapshot={null} /></I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: "旁问" }));
  fireEvent.click(screen.getByText("ask"));
  await screen.findByText(/覆盖重命名、增删文件/);
  expect(screen.queryByText("操作已转交主会话")).toBeNull();
  fireEvent.click(screen.getByText("ask"));
  fireEvent.click(await screen.findByText("操作已转交主会话"));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Draft" } });
  view.rerender(page("en"));
  expect(screen.getByRole("button", { name: "Aside", pressed: true })).toBeTruthy();
  await screen.findByText(/Add the rename fields to SessionChanges/);
  expect(screen.queryByText(/请补齐 SessionChanges/)).toBeNull();
  expect(screen.queryByText("Send conversation to main")).toBeNull();
  view.rerender(page("zh"));
  await screen.findByText(/请补齐 SessionChanges/);
  expect(screen.getByRole<HTMLInputElement>("textbox").value).toBe("Draft");
  expect(screen.getByRole("button", { expanded: true }).textContent).toContain("Original question");
  expect(client.command).not.toHaveBeenCalled();
  expect(invokeUpgrade).not.toHaveBeenCalled();
});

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
