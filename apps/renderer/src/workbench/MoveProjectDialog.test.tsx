import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { MoveProjectDialog } from "./MoveProjectDialog";

afterEach(cleanup);

it("retains the typed destination across language changes and reports a failed move", () => {
  const confirm = vi.fn();
  const tree = (language: "zh" | "en", busy = false, error?: string) => <I18nProvider forcedLanguage={language}>
    <MoveProjectDialog root="D:/projects/before" busy={busy} error={error} onConfirm={confirm} onCancel={vi.fn()} />
  </I18nProvider>;
  const view = render(tree("zh"));
  fireEvent.change(screen.getByRole("textbox", { name: "目标文件夹" }), { target: { value: "D:/projects/after" } });
  view.rerender(tree("en"));
  expect((screen.getByRole("textbox", { name: "Destination folder" }) as HTMLInputElement).value).toBe("D:/projects/after");
  fireEvent.click(screen.getByRole("button", { name: "Move project" }));
  expect(confirm).toHaveBeenCalledWith("D:/projects/after");
  view.rerender(tree("en", true));
  expect(screen.getByRole("dialog").getAttribute("aria-busy")).toBe("true");
  view.rerender(tree("zh", false, "目标位置已存在"));
  expect(screen.getByRole("alert").textContent).toContain("目标位置已存在");
  expect((screen.getByRole("textbox", { name: "目标文件夹" }) as HTMLInputElement).value).toBe("D:/projects/after");
});
