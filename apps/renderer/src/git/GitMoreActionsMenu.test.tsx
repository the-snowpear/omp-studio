import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { GitMoreActionsMenu } from "./GitMoreActionsMenu";

afterEach(cleanup);

it("keeps the active Git command across language changes and skips disabled GitHub commands", () => {
  const pick = vi.fn();
  const menu = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}>
    <GitMoreActionsMenu onPick={pick} githubDisabled />
  </I18nProvider>;
  const view = render(menu("en"));
  const trigger = screen.getByRole("button", { name: "More Actions…" });
  fireEvent.click(trigger);
  const list = screen.getByRole("listbox");
  expect(document.activeElement).toBe(list);
  fireEvent.keyDown(list, { key: "ArrowUp" });
  const current = () => screen.getByRole("option", { selected: true });
  expect(current().textContent).toBe("Remove Remote");
  expect(list.getAttribute("aria-activedescendant")).toBe(current().id);
  fireEvent.pointerMove(screen.getByRole("option", { name: "Reopen PR" }));
  view.rerender(menu("zh"));
  expect(current().textContent).toBe("移除 Remote");
  view.rerender(menu("en"));
  fireEvent.keyDown(list, { key: "Enter" });
  expect(pick).toHaveBeenCalledExactlyOnceWith("remote.remove");
  expect(document.activeElement).toBe(trigger);
  expect(screen.queryByRole("listbox")).toBeNull();
});
