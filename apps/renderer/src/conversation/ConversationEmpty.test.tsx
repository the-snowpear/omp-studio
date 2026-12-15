import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";
import type { SessionKind } from "@omp-studio/studio-protocol";
import { afterEach, expect, it } from "vitest";
import { I18nProvider } from "../i18n";
import { ConversationEmpty } from "./ConversationEmpty";

afterEach(cleanup);

it("keeps the disconnected welcome free of reconnect and diagnostics actions", () => {
  render(
    <I18nProvider forcedLanguage="zh">
      <ConversationEmpty onOpenHistory={() => undefined} runtimeConnected={false} />
    </I18nProvider>,
  );
  expect(screen.getByText("开始一个新任务，或继续最近的对话。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新连接 Runtime" })).toBeNull();
  expect(screen.queryByRole("button", { name: "诊断中心" })).toBeNull();
});

it("keeps keyboard focus on the selected type while swapping Agent and Chat content", () => {
  function Draft() {
    const [kind, setKind] = useState<SessionKind>("agent");
    return <ConversationEmpty sessionKind={kind} workspaceId={"workspace" as WorkspaceId}
      canChangeKind chatAvailable onChangeSessionKind={setKind} onOpenHistory={() => undefined} />;
  }
  render(<I18nProvider forcedLanguage="en"><Draft /></I18nProvider>);
  const agent = screen.getByRole("tab", { name: /Agent/ });
  const chat = screen.getByRole("tab", { name: /Chat/ });
  agent.focus();
  fireEvent.keyDown(agent, { key: "ArrowRight" });
  expect(document.activeElement).toBe(chat);
  expect(chat.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("heading", { name: "Start a chat" })).toBeTruthy();
  fireEvent.keyDown(chat, { key: "Home" });
  expect(document.activeElement).toBe(agent);
  expect(agent.getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByRole("heading", { name: "Start a chat" })).toBeNull();
});
