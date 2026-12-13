import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../../i18n";
import { BranchMapDialog } from "./BranchMapDialog";

const scrollIntoView = HTMLElement.prototype.scrollIntoView;
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
});

it("reprojects the open preview comparison at the selected fork on zh → en → zh", () => {
  vi.stubGlobal("CSS", { escape: String });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const query = vi.fn();
  const client = { query } as unknown as StudioClient;
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <BranchMapDialog client={client} sessionId="s1" preview marks={false} streaming={false} onClose={vi.fn()} onRewound={vi.fn()} />
  </I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(screen.getByRole("button", { name: /edit.*2/ }));
  const card = screen.getByText("测试分支").closest("section")!;
  expect(card.textContent).toContain("测试有 2 处失败");
  rerender(view("en"));
  expect(screen.getByText("Test branch").closest("section")).toBe(card);
  expect(card.textContent).toContain("Two tests failed");
  expect(card.textContent).toContain("Let slash commands work");
  rerender(view("zh"));
  expect(card.textContent).toContain("测试有 2 处失败");
  expect(query).not.toHaveBeenCalled();
});
