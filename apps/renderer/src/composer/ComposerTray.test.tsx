import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { MessageQueueBar, type QueuedMessage } from "../MessageQueueBar";
import { ComposerTray, TraySection } from "./ComposerTray";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const drafts: QueuedMessage[] = [{ id: 1, text: "first draft" }, { id: 2, text: "second draft" }];
const noop = () => {};

function Tray({ messages = drafts, failing = false }: { messages?: QueuedMessage[]; failing?: boolean }) {
  return <I18nProvider forcedLanguage="en">
    <ComposerTray>
      <TraySection
        source="submitted"
        label="Submitted"
        report={{ present: true, count: 3, note: "Queued by Runtime", headline: failing ? { text: "Could not update submitted messages", tone: "error" } : { text: "submitted one", meta: "Next turn" } }}
      ><p>submitted rows</p></TraySection>
      <MessageQueueBar messages={messages} running sendEnabled onEdit={noop} onSendNow={noop} onRemove={noop} />
    </ComposerTray>
  </I18nProvider>;
}

it("folds every section into one bar of counted tokens and opens one panel at a time", () => {
  render(<Tray />);
  const submitted = screen.getByRole("button", { name: "Submitted 3" });
  const draftsToken = screen.getByRole("button", { name: "Local drafts 2" });
  expect(submitted.getAttribute("aria-expanded")).toBe("false");
  expect(draftsToken.getAttribute("aria-expanded")).toBe("false");

  fireEvent.click(draftsToken);
  expect(draftsToken.getAttribute("aria-expanded")).toBe("true");
  const panel = document.getElementById(draftsToken.getAttribute("aria-controls")!)!;
  expect(panel.hasAttribute("inert")).toBe(false);
  expect(panel.textContent).toContain("second draft");

  fireEvent.click(submitted);
  expect(submitted.getAttribute("aria-expanded")).toBe("true");
  expect(draftsToken.getAttribute("aria-expanded")).toBe("false");
  expect(panel.hasAttribute("inert")).toBe(true);

  fireEvent.keyDown(screen.getByText("submitted rows"), { key: "Escape" });
  expect(submitted.getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(submitted);
});

it("leads the collapsed bar with an error before any other section", () => {
  render(<Tray failing />);
  const lead = document.querySelector(".ctray-lead")!;
  expect(lead.getAttribute("data-tone")).toBe("error");
  expect(lead.textContent).toContain("Could not update submitted messages");
});

it("keeps panel controls scoped to their own conversation", () => {
  render(<><Tray /><Tray /></>);
  const tokens = screen.getAllByRole("button", { name: "Local drafts 2" });
  const panels = tokens.map(token => document.getElementById(token.getAttribute("aria-controls")!)!);
  expect(panels[0]).not.toBe(panels[1]);
  fireEvent.click(tokens[1]!);
  expect(panels[0]!.hasAttribute("inert")).toBe(true);
  expect(panels[1]!.hasAttribute("inert")).toBe(false);
});

it("closes the open panel when its section empties", () => {
  const view = render(<Tray />);
  const draftsToken = screen.getByRole("button", { name: "Local drafts 2" });
  fireEvent.click(draftsToken);
  act(() => { view.rerender(<Tray messages={[]} />); });
  expect(screen.getByRole("button", { name: "Submitted 3" }).getAttribute("aria-expanded")).toBe("false");
  // 草稿标签正在离场（淡出、不可聚焦），没有任何在场的标签是展开的。
  expect(document.querySelector(".ctray-token-slot[data-on] .ctray-token[aria-expanded=true]")).toBeNull();
  expect(document.querySelector(".ctray-token[data-group=drafts]")!.closest(".ctray-token-slot")!.hasAttribute("inert")).toBe(true);
});

it("keeps Jump to latest available beside the collapsed subagent queue", () => {
  const jump = vi.fn();
  render(<I18nProvider forcedLanguage="en">
    <MessageQueueBar messages={drafts} running sendEnabled onEdit={noop} onSendNow={noop} onRemove={noop}
      headerSlot={<button onClick={jump}>Jump to latest</button>} />
  </I18nProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Jump to latest" }));
  expect(jump).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: /Local drafts/ }).getAttribute("aria-expanded")).toBe("false");
});
