import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CommandState } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { createComposerDraftBook } from "./draftStore";
import { createMemoryDraftPersistence } from "./draftPersistence";
import { snapshotFromText } from "./serialize";
import { PendingPromptRecovery } from "./PendingPromptRecovery";

afterEach(cleanup);

it.each([false, true])("keeps recovery scoped and lets the user append after switching language (preview=%s)", async demo => {
  const book = createComposerDraftBook({ persistence: createMemoryDraftPersistence(), preview: demo });
  const restore = vi.fn(() => true);
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
    <PendingPromptRecovery book={book} owner="A" commands={{}} sending={false} hasDraft onRestore={restore}
      previewText={demo ? "preview" : undefined} demoMark={demo} />
  </I18nProvider>;
  try {
    if (!demo) {
      book.set("request-a", snapshotFromText("first"), { kind: "pending-prompt", promptSessionId: "A" });
      book.set("request-b", snapshotFromText("other session"), { kind: "pending-prompt", promptSessionId: "B" });
    }
    const { rerender } = render(view("zh"));
    expect(screen.queryByText("other session")).toBeNull();
    expect(screen.getByText("上次发送未确认")).toBeTruthy();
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
