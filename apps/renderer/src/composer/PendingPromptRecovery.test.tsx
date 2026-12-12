import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CommandState } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { createComposerDraftBook } from "./draftStore";
import { createMemoryDraftPersistence } from "./draftPersistence";
import { snapshotFromText } from "./serialize";
import { ComposerTray, TraySection } from "./ComposerTray";
import { PendingPromptRecovery } from "./PendingPromptRecovery";

afterEach(cleanup);

it.each([false, true])("keeps recovery scoped and lets the user append after switching language (preview=%s)", async demo => {
  const book = createComposerDraftBook({ persistence: createMemoryDraftPersistence(), preview: demo });
  const restore = vi.fn(() => true);
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <ComposerTray><PendingPromptRecovery book={book} owner="A" commands={{}} sending={false} hasDraft onRestore={restore}
      previewText={demo ? "preview" : undefined} demoMark={demo} /></ComposerTray>
  </I18nProvider>;
  try {
    if (!demo) {
      book.set("request-a", snapshotFromText("first"), { kind: "pending-prompt", promptSessionId: "A" });
      book.set("request-b", snapshotFromText("other session"), { kind: "pending-prompt", promptSessionId: "B" });
    }
    const { rerender } = render(view("zh"));
    expect(screen.queryByText("other session")).toBeNull();
    expect(screen.getByText("上次发送未确认")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "发送恢复 1" }));
    rerender(view("en"));
    expect(screen.getByRole("button", { name: "Append to draft" })).toBeTruthy();
    rerender(view("zh"));
    fireEvent.click(screen.getByRole("button", { name: "追加到草稿" }));
    await waitFor(() => expect(screen.queryByText("上次发送未确认")).toBeNull());
    expect(restore.mock.calls).toHaveLength(1);
    if (!demo) expect(book.get("request-b")?.text).toBe("other session");
  } finally { book.dispose(); }
});

it("removes a recovered record when its completion arrives", () => {
  const book = createComposerDraftBook({ persistence: createMemoryDraftPersistence() });
  try {
    book.set("request", snapshotFromText("message"), { kind: "pending-prompt", promptSessionId: "A" });
    render(<PendingPromptRecovery book={book} owner="A" commands={{ request: { status: "completed" } as CommandState }}
      sending={false} hasDraft={false} onRestore={() => false} />);
    expect(book.get("request")).toBeUndefined();
  } finally { book.dispose(); }
});

it("prioritizes recovery over a queue error and only removes the selected copy", async () => {
  const book = createComposerDraftBook({ persistence: createMemoryDraftPersistence() });
  try {
    for (const id of ["first", "second"]) {
      book.set(id, snapshotFromText(id), { kind: "pending-prompt", promptSessionId: "A" });
    }
    const restore = vi.fn(() => true);
    render(<I18nProvider forcedLanguage="en">
      <ComposerTray>
        <TraySection source="submitted" label="Submitted" report={{ present: true, headline: { text: "Queue error", tone: "error" } }} />
        <PendingPromptRecovery book={book} owner="A" commands={{}} sending={false} hasDraft={false} onRestore={restore} />
      </ComposerTray>
    </I18nProvider>);
    fireEvent.click(screen.getByRole("button", { name: "Previous message unconfirmed" }));
    expect(screen.getByRole("button", { name: "Message recovery 2" }).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getAllByRole("button", { name: "Dismiss copy" })[0]!);
    expect(restore).not.toHaveBeenCalled();
    expect(book.get("first")).toBeUndefined();
    expect(book.get("second")?.text).toBe("second");
    fireEvent.click(screen.getByRole("button", { name: "Restore draft" }));
    await screen.findByText("Queue error");
    expect(restore).toHaveBeenCalledWith(expect.objectContaining({ text: "second" }));
  } finally { book.dispose(); }
});
