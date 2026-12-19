import { DialogFiles } from "./composer/DialogFiles";
import { setAskCaret, setAskText } from "./test/askEditor";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ClientInteraction, InteractionId, SessionId, StudioClient } from "@omp-studio/client-contract";
import { InteractionDeck, InteractionPrompt, type ExternalApprovalResolution } from "./InteractionDeck";
import { I18nProvider } from "./i18n";
import { PreviewSurface } from "./preview/PreviewContext";

afterEach(cleanup);

beforeAll(() => {
  // jsdom has no ResizeObserver; the deck's width-tracking effect needs a stub.
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
});

const SESSION = "session-1" as SessionId;

function select(title: string, options: string[]): ClientInteraction {
  return {
    kind: "select",
    interactionId: "int-select" as InteractionId,
    sessionId: SESSION,
    leaseGeneration: 1,
    title,
    options: options.map((label, index) => ({ id: `option:${index}`, label })),
    multiple: false,
  };
}

it("keeps search on the visible deck and refreshes an expired result without losing the query", async () => {
  const query = vi.fn(async (_name, { query }) => ({ options: query ? [{ id: "direct", label: "Issue 12" }] : [], more: false, searchFailed: true }));
  const client = { query } as unknown as StudioClient;
  const respond = vi.fn(async () => false);
  const interaction = { ...select("Choose an issue", []), search: { debounceMs: 0 } };
  const page = (main: boolean) => <I18nProvider forcedLanguage="en">
    <InteractionDeck client={client} visible={main} interaction={interaction} disabled={false} onRespond={respond} />
    {!main && <InteractionDeck client={client} interaction={interaction} disabled={false} onRespond={respond} />}
  </I18nProvider>;
  const view = render(page(false));
  await screen.findByRole("button", { name: "Retry" });
  expect(query).toHaveBeenCalledTimes(1);
  view.rerender(page(true));
  await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "#12" } });
  fireEvent.click(await screen.findByRole("option", { name: "Issue 12" }));
  expect(respond).toHaveBeenCalledWith("submit", "direct");
  const refresh = await screen.findByRole("button", { name: "Refresh options" });
  query.mockResolvedValueOnce({ options: [{ id: "new", label: "Issue 12" }], more: false, searchFailed: false });
  respond.mockResolvedValueOnce(true);
  fireEvent.click(refresh);
  await waitFor(() => expect(query).toHaveBeenCalledTimes(4));
  expect(query).toHaveBeenLastCalledWith("interaction.search.read", expect.objectContaining({ query: "#12", more: false }));
  fireEvent.click(await screen.findByRole("option", { name: "Issue 12" }));
  expect(respond).toHaveBeenLastCalledWith("submit", "new");
});

it("ignores late extension results and keeps the query and paged selection through a language switch", async () => {
  let finish!: () => void;
  const slow = new Promise(resolve => { finish = () => resolve({ options: [{ id: "old", label: "Stale" }], more: false }); });
  const query = vi.fn(async (_name, { query, more }) => {
    if (!query) return slow;
    return { options: [more ? { id: "next", label: "Fix #23" } : { id: "first", label: "Fix #12" }], more: !more };
  });
  const client = { query } as unknown as StudioClient;
  const respond = vi.fn(async () => true);
  const interaction = { ...select("Pick a fix", []), search: { debounceMs: 0 } };
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
    <InteractionDeck client={client} interaction={interaction} disabled={false} onRespond={respond} />
  </I18nProvider>;
  const view = render(page("zh"));
  await waitFor(() => expect(query).toHaveBeenCalledOnce());
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Fix" } });
  fireEvent.click(await screen.findByRole("button", { name: "加载更多" }));
  await screen.findByText("Fix #23");
  await act(async () => { finish(); await slow; });
  expect(screen.queryByText("Stale")).toBeNull();
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  view.rerender(page("en"));
  expect((screen.getByRole("combobox", { name: "Search options" }) as HTMLInputElement).value).toBe("Fix");
  expect(screen.getByRole("option", { name: "Fix #23" }).getAttribute("aria-selected")).toBe("true");
  view.rerender(page("zh"));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(respond).toHaveBeenCalledWith("submit", "next");
  expect(query).toHaveBeenCalledTimes(3);
});

function input(title: string, placeholder?: string): ClientInteraction {
  return {
    kind: "input",
    interactionId: "int-input" as InteractionId,
    sessionId: SESSION,
    leaseGeneration: 1,
    title,
    ...(placeholder === undefined ? {} : { placeholder }),
    secret: false,
  };
}

function editor(content: string): ClientInteraction {
  return {
    kind: "editor",
    interactionId: "int-editor" as InteractionId,
    sessionId: SESSION,
    leaseGeneration: 1,
    title: "编辑计划",
    content,
    language: "markdown",
  };
}

function approval(title: string): ClientInteraction {
  return {
    kind: "approval",
    interactionId: "int-approval" as InteractionId,
    sessionId: SESSION,
    leaseGeneration: 1,
    title,
    approvalType: "bash",
    detail: {
      toolName: "bash",
      summary: "Command: git status\nReason: inspect workspace",
      risk: "high",
    },
  };
}

function ask(questions: ReadonlyArray<{ id: string; question: string; header?: string; options: string[] }>): ClientInteraction {
  return {
    kind: "ask",
    interactionId: "int-ask" as InteractionId,
    sessionId: SESSION,
    leaseGeneration: 1,
    title: "Agent 提问",
    questions: questions.map((question) => ({
      id: question.id,
      question: question.question,
      ...(question.header === undefined ? {} : { header: question.header }),
      options: question.options.map((label, index) => ({ id: `option:${index}`, label })),
      multiple: false,
    })),
  };
}

describe("InteractionDeck real cards", () => {
  it.each([false, true])("closes only the exact externally answered tool and keeps its notice reactive (preview=%s)", preview => {
    const onRespond = vi.fn();
    const active = { ...approval("Allow nested?"), detail: { toolCallId: "nested", parentToolCallId: "eval", toolName: "bash" } } as ClientInteraction;
    const resolution: ExternalApprovalResolution = { by: "extension", toolCallId: "nested", parentToolCallId: "eval", approved: true, interactionId: active.interactionId, leaseGeneration: 1 };
    const surface = (language: "zh" | "en", externalResolution?: ExternalApprovalResolution, interaction: ClientInteraction | null = active) => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}><InteractionDeck interaction={interaction} externalResolution={externalResolution} disabled={false} onRespond={onRespond} /></PreviewSurface></I18nProvider>;
    const view = render(surface("zh"));
    expect(view.getByRole("button", { name: "允许一次" })).toBeTruthy();
    view.rerender(surface("zh", { ...resolution, toolCallId: "sibling" }));
    expect(view.getByRole("button", { name: "允许一次" })).toBeTruthy();
    view.rerender(surface("zh", { ...resolution, parentToolCallId: "other-eval" }));
    expect(view.getByRole("button", { name: "允许一次" })).toBeTruthy();
    view.rerender(surface("zh", { ...resolution, leaseGeneration: 2 }));
    expect(view.getByRole("button", { name: "允许一次" })).toBeTruthy();
    view.rerender(surface("zh", resolution));
    expect(view.queryByRole("button", { name: "允许一次" })).toBeNull();
    expect(view.getByRole("status").textContent).toBe("已由外部扩展批准");
    view.rerender(surface("en", resolution, null));
    expect(view.getByRole("status").textContent).toBe("Approved by external extension");
    expect(view.getByRole("status").getAttribute("data-tool-call-id")).toBe("nested");
    view.rerender(surface("zh", resolution, null));
    expect(view.getByRole("status").textContent).toBe("已由外部扩展批准");
    expect(onRespond).not.toHaveBeenCalled();
    view.unmount();
  });

  it("reports external denial briefly without leaving an actionable approval", async () => {
    vi.useFakeTimers();
    try {
      const active = { ...approval("Allow?"), detail: { toolCallId: "denied" } } as ClientInteraction;
      const resolution: ExternalApprovalResolution = { by: "extension", toolCallId: "denied", approved: false };
      const view = render(<I18nProvider forcedLanguage="en"><InteractionDeck interaction={active} externalResolution={resolution} onRespond={() => {}} disabled={false} /></I18nProvider>);
      expect(view.getByRole("status").textContent).toBe("Denied by external extension");
      expect(view.queryByRole("button", { name: "Allow once" })).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(4_100); });
      expect(view.queryByRole("status")).toBeNull();
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("does not apply a previous card's late submit failure to the next concurrent approval", async () => {
    let finish!: (value: boolean) => void;
    const first = approval("First");
    const second = { ...approval("Second"), interactionId: "next-approval" as InteractionId };
    const response = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve; }));
    const view = render(<InteractionPrompt interaction={first} onRespond={response} />);
    fireEvent.click(view.getByRole("button", { name: "允许一次" }));
    view.rerender(<InteractionPrompt interaction={second} onRespond={response} />);
    await act(async () => { finish(false); });
    expect(view.container.textContent).not.toContain("提交未完成");
    expect((view.getByRole("button", { name: "允许一次" }) as HTMLButtonElement).disabled).toBe(false);
    view.unmount();
  });

  it("select uses the preview Ask layout and submits the picked option id", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={select("Which backend?", ["SQLite", "PostgreSQL"])} onRespond={onRespond} />);
    expect(screen.getByText("Agent 提问")).toBeTruthy();
    expect(screen.getByText("Which backend?")).toBeTruthy();
    expect(screen.queryByText(/Runtime requests select/)).toBeNull();
    expect(document.querySelector(".dk-opt")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "option:0");
  });

  it("select starts on the native initial option", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={{ ...select("Model", ["Fast", "Deep"]), initialIndex: 1 } as ClientInteraction} onRespond={onRespond} />);
    expect(screen.getByRole("radio", { name: /Deep/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "option:1");
  });

  it("a checkbox-marked select shows native marks and answers one toggle per click", () => {
    const onRespond = vi.fn();
    const toggles = { ...select("Tools", ["read", "write", "Done selecting"]), selectionMarker: "checkbox", checkedIndices: [0], markableCount: 2 } as ClientInteraction;
    render(<InteractionPrompt interaction={toggles} onRespond={onRespond} />);
    expect(screen.getByRole("checkbox", { name: /read/ }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("checkbox", { name: /write/ }).getAttribute("aria-checked")).toBe("false");
    // The finishing row is kept, unmarked, and still a single choice.
    expect(screen.queryByRole("checkbox", { name: /Done selecting/ })).toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: /write/ }));
    expect(onRespond).toHaveBeenCalledWith("submit", "option:1");
  });

  it("select custom answer submits the typed text", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={select("Which backend?", ["SQLite"])} onRespond={onRespond} />);
    setAskText(screen.getByLabelText("自定义回答"), "neither");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "neither");
  });

  it("input shows the real title and placeholder and submits the typed text", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={input("你的名字？", "Jane")} onRespond={onRespond} />);
    expect(screen.getByText("你的名字？")).toBeTruthy();
    const field = screen.getByPlaceholderText("Jane");
    fireEvent.change(field, { target: { value: "Ada" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "Ada");
  });

  it("uses Enter to accept a file before sending a custom answer", async () => {
    const lookup = async () => [{ id: "main", kind: "file" as const, label: "main.ts", path: "src/main.ts" }];
    const respond = vi.fn();
    render(<DialogFiles.Provider value={lookup}>
      <InteractionPrompt interaction={select("Which file?", ["Other"])} onRespond={respond} />
    </DialogFiles.Provider>);
    const box = screen.getByRole("textbox", { name: "自定义回答" });
    box.textContent = "See @main";
    setAskCaret(box.firstChild!, box.textContent.length);
    fireEvent.input(box);
    await screen.findByRole("option", { name: "main.ts" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(respond).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(respond).toHaveBeenCalledWith("submit", "See @src/main.ts");
  });

  it("completes quoted paths without submitting the prompt or searching secrets", async () => {
    const lookup = vi.fn(async () => [{ id: "doc", kind: "file" as const, label: "Example Doc.md", path: "src/Example Doc.md" }]);
    const respond = vi.fn();
    const prompt = (interaction: ClientInteraction) => <DialogFiles.Provider value={lookup}>
      <InteractionPrompt key={interaction.interactionId} interaction={interaction} onRespond={respond} />
    </DialogFiles.Provider>;
    const view = render(prompt(input("File")));
    const field = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "Check @doc" } });
    await screen.findByRole("option", { name: "Example Doc.md" });
    expect(lookup).toHaveBeenCalledWith("file:doc");
    fireEvent.keyDown(field, { key: "Tab" });
    expect(field.value).toBe('Check @"src/Example Doc.md" ');
    expect(respond).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(respond).toHaveBeenCalledWith("submit", field.value);

    view.rerender(prompt({ ...input("Password", "Private"), interactionId: "password", secret: true } as ClientInteraction));
    fireEvent.change(screen.getByPlaceholderText("Private"), { target: { value: "@private" } });
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("editor is editable and submits the edited string with cancel support", async () => {
    const onRespond = vi.fn(() => Promise.resolve(true));
    render(<InteractionPrompt interaction={editor("draft")} onRespond={onRespond} />);
    expect(screen.getByText("编辑计划")).toBeTruthy();
    const area = screen.getByLabelText("编辑计划") as HTMLTextAreaElement;
    expect(area.value).toBe("draft");
    fireEvent.change(area, { target: { value: "revised" } });
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith("submit", "revised"));
  });

  it("approval uses the ver1 layout and submit sends value true", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={approval("允许执行 bash?")} onRespond={onRespond} />);
    expect(screen.getByText("审批请求")).toBeTruthy();
    expect(screen.getByText("OMP 想要执行 Bash 命令")).toBeTruthy();
    expect(screen.getByText("高风险")).toBeTruthy();
    expect(screen.getByText(/git status/)).toBeTruthy();
    expect(screen.getByText("inspect workspace")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    expect(onRespond).toHaveBeenCalledWith("submit", true);
  });

  it("approval 拒绝 cancels the interaction", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={approval("Allow?")} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole("button", { name: "拒绝" }));
    expect(onRespond).toHaveBeenCalledWith("cancel");
  });

  it("tool approvals do not pretend to grant permission for the whole session", () => {
    const onRespond = vi.fn();
    render(<InteractionPrompt interaction={approval("Allow?")} onRespond={onRespond} />);
    const sessionButton = screen.getByRole("button", { name: "本会话允许" }) as HTMLButtonElement;
    expect(sessionButton.disabled).toBe(true);
    fireEvent.click(sessionButton);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("configuration approvals show the value change and send the native session grant", () => {
    const onRespond = vi.fn();
    const interaction: ClientInteraction = { ...approval("Configuration change"), kind: "approval", approvalType: "configuration", detail: { path: "advisor.enabled", previous: "false", value: "true", save: true, shadowedBy: "project config" } };
    render(<InteractionPrompt interaction={interaction} onRespond={onRespond} />);
    expect(screen.getByText("false")).toBeTruthy(); expect(screen.getByText("true")).toBeTruthy();
    expect(screen.getByText(/project config/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "本会话允许" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "session");
  });

  it("a Runtime-offered tool session allowance submits the session choice", () => {
    const onRespond = vi.fn();
    const interaction = { ...approval("Allow Bash?"), session: "Allow Bash in this workspace" } as ClientInteraction;
    render(<InteractionPrompt interaction={interaction} onRespond={onRespond} />);
    fireEvent.click(screen.getByRole("button", { name: "本会话允许" }));
    expect(onRespond).toHaveBeenCalledWith("submit", "session");
  });

  it.each([false, true])("shows the Host failure and code, preserves the approval, and switches language live (preview=%s)", async (preview) => {
    const cause = { code: "INVALID_ARGUMENT", message: "No matching interaction is pending" };
    const onRespond = vi.fn(() => Promise.reject(cause));
    const onRefresh = vi.fn(() => Promise.resolve());
    const interaction = approval("Allow Bash?");
    const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewSurface preview={preview}>
      <InteractionDeck interaction={interaction} onRespond={onRespond} onRefresh={onRefresh} disabled={false} />
    </PreviewSurface></I18nProvider>;
    const { rerender } = render(view("zh"));
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain(cause.message));
    expect(screen.getByRole("alert").textContent).toContain(cause.code);
    expect(screen.getByRole("button", { name: "重新同步" })).toBeTruthy();
    rerender(view("en"));
    expect(screen.getByRole("alert").textContent).toContain("Submission failed");
    expect(screen.getByRole("button", { name: "Sync again" })).toBeTruthy();
    rerender(view("zh"));
    fireEvent.click(screen.getByRole("button", { name: "重新同步" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onRespond).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "允许一次" })).toBeTruthy();
  });

  it("keeps the approval and exposes a failed refresh even while response buttons are offline", async () => {
    const onRespond = vi.fn(() => { throw { code: "TRANSPORT_ERROR", message: "Connection interrupted" }; });
    const onRefresh = vi.fn(() => Promise.reject({ code: "UNAVAILABLE", message: "Host disconnected" }));
    const interaction = approval("Allow Bash?");
    const { rerender } = render(<InteractionDeck interaction={interaction} onRespond={onRespond} onRefresh={onRefresh} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Connection interrupted"));
    rerender(<InteractionDeck interaction={interaction} onRespond={onRespond} onRefresh={onRefresh} disabled />);
    fireEvent.click(screen.getByRole("button", { name: "重新同步" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Host disconnected"));
    expect(screen.getByRole("alert").textContent).toContain("UNAVAILABLE");
    expect((screen.getByRole("button", { name: "允许一次" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "重新同步" }) as HTMLButtonElement).disabled).toBe(false);
    expect(onRespond).toHaveBeenCalledOnce();
  });

  it("a late failure from an old approval lease does not lock or mark the refreshed card", async () => {
    let fail!: (cause: unknown) => void;
    const onRespond = vi.fn(() => new Promise<boolean>((_resolve, reject) => { fail = reject; }));
    const interaction = approval("Allow Bash?");
    const { rerender } = render(<InteractionDeck interaction={interaction} onRespond={onRespond} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "允许一次" }));
    rerender(<InteractionDeck interaction={{ ...interaction, leaseGeneration: 2 }} onRespond={onRespond} disabled={false} />);
    await act(async () => { fail(new Error("Old lease expired")); });
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByRole("button", { name: "允许一次" }) as HTMLButtonElement).disabled).toBe(false);
    rerender(<InteractionDeck interaction={null} onRespond={onRespond} disabled={false} />);
    expect(screen.queryByRole("button", { name: "允许一次" })).toBeNull();
  });

  it("failed respond keeps the card and shows Retry; resolved clears it", async () => {
    const failing = vi.fn(() => Promise.resolve(false));
    const { rerender } = render(<InteractionPrompt interaction={select("Pick", ["A"])} onRespond={failing} />);
    fireEvent.click(screen.getByRole("radio", { name: /^A$/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(screen.getByText(/提交失败/)).toBeTruthy());
    expect(screen.getByRole("button", { name: "提交" })).toBeTruthy();
    const ok = vi.fn(() => Promise.resolve(true));
    rerender(<InteractionPrompt interaction={select("Pick", ["A"])} onRespond={ok} />);
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(ok).toHaveBeenCalledWith("submit", "option:0"));
  });

  it("failed cancel keeps the card and exposes Retry", async () => {
    const failing = vi.fn(() => Promise.resolve(false));
    render(<InteractionPrompt interaction={select("Pick", ["A"])} onRespond={failing} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(failing).toHaveBeenCalledWith("cancel"));
    expect(screen.getByText(/提交失败/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "取消" })).toBeTruthy();
  });

  it("a rejected Host response keeps the queued select answer available for retry", async () => {
    const onRespond = vi.fn().mockRejectedValueOnce({ code: "UNAVAILABLE", message: "Host disconnected" }).mockResolvedValue(true);
    render(<InteractionDeck interaction={select("Pick", ["A"])} onRespond={onRespond} disabled={false} />);
    fireEvent.click(screen.getByRole("radio", { name: /^A$/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("提交失败"));
    expect(screen.getByRole("radio", { name: /^A$/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledTimes(2));
    expect(onRespond).toHaveBeenLastCalledWith("submit", "option:0");
  });

  it("parent disabled still lets the user pick an option; only 取消/提交 stay locked", () => {
    const onRespond = vi.fn();
    render(<InteractionDeck interaction={select("Which backend?", ["SQLite", "PostgreSQL"])} onRespond={onRespond} disabled={true} />);
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    expect(screen.getByRole("radio", { name: /SQLite/ }).getAttribute("aria-checked")).toBe("true");
    expect((screen.getByRole("button", { name: "提交" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
    expect(onRespond).not.toHaveBeenCalled();
  });

  it("select through the shared queue submits the picked option id", async () => {
    const onRespond = vi.fn(() => Promise.resolve(true));
    render(<InteractionDeck interaction={select("Which backend?", ["SQLite", "PostgreSQL"])} onRespond={onRespond} disabled={false} />);
    fireEvent.click(screen.getByRole("radio", { name: /SQLite/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith("submit", "option:0"));
  });

  it("the shared queue honours the native cursor and answers a toggle list per click", async () => {
    const onRespond = vi.fn(() => Promise.resolve(true));
    const { unmount } = render(<InteractionDeck interaction={{ ...select("Model", ["Fast", "Deep"]), initialIndex: 1 } as ClientInteraction} onRespond={onRespond} disabled={false} />);
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => expect(onRespond).toHaveBeenCalledWith("submit", "option:1"));
    unmount();
    const toggles = { ...select("Tools", ["read", "write", "Done selecting"]), interactionId: "int-toggle" as InteractionId, selectionMarker: "checkbox", checkedIndices: [1], markableCount: 2 } as ClientInteraction;
    render(<InteractionDeck interaction={toggles} onRespond={onRespond} disabled={false} />);
    expect(screen.getByRole("checkbox", { name: /write/ }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Done selecting/ }));
    await waitFor(() => expect(onRespond).toHaveBeenLastCalledWith("submit", "option:2"));
  });

  it("genies Ask cards in from the composer and does not genie approval cards", () => {
    const onRespond = vi.fn();
    const askView = render(<InteractionDeck interaction={select("Which backend?", ["SQLite"])} onRespond={onRespond} disabled={false} />);
    expect(document.querySelector(".deck.active.is-ask.is-ask-enter")).toBeTruthy();
    askView.unmount();
    const inputView = render(<InteractionDeck interaction={input("Name")} onRespond={onRespond} disabled={false} />);
    expect(document.querySelector(".deck.active.is-ask.is-ask-enter")).toBeTruthy();
    inputView.unmount();
    render(<InteractionDeck interaction={approval("Allow bash")} onRespond={onRespond} disabled={false} />);
    expect(document.querySelector(".deck.is-ask")).toBeNull();
    expect(document.querySelector(".deck.is-ask-enter")).toBeNull();
  });

  it("deck identity includes leaseGeneration: same id with a higher generation replaces the card", () => {
    const onRespond = vi.fn();
    const first = select("Q1", ["A"]);
    const second: ClientInteraction = { ...first, leaseGeneration: 2, title: "Q2" };
    const { rerender } = render(<InteractionDeck interaction={first} onRespond={onRespond} disabled={false} />);
    expect(screen.getByText("Q1")).toBeTruthy();
    rerender(<InteractionDeck interaction={second} onRespond={onRespond} disabled={false} />);
    expect(screen.getByText("Q2")).toBeTruthy();
  });

  it("multi-question ask uses the preview queue: 1/N, header chips, and body-only paging", async () => {
    const onRespond = vi.fn(() => Promise.resolve(true));
    render(
      <InteractionDeck
        interaction={ask([
          { id: "inertia", question: "Need inertia?", header: "惯性", options: ["Yes", "No"] },
          { id: "default", question: "Default on?", header: "默认", options: ["On", "Off"] },
        ])}
        onRespond={onRespond}
        disabled={false}
      />,
    );
    expect(screen.getByText("Need inertia?")).toBeTruthy();
    expect(screen.getByText("1/2")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "惯性" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "默认" }).getAttribute("aria-selected")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "下一个请求" }));
    const out = document.querySelector(".dk-cell-out");
    expect(out?.className).toContain("dk-cell-leave-fwd");
    expect(document.querySelector(".dk-cell:not(.dk-cell-out)")?.className).toContain("dk-cell-enter-fwd");
    expect(out?.querySelector(".ask-head")).toBeNull();
    expect(out?.querySelector(".dk-actions")).toBeNull();
    expect(screen.getByText("2/2")).toBeTruthy();
    expect(screen.getByText("Default on?")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /On/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => {
      expect(screen.queryByText("Default on?")).toBeNull();
    });
    expect(onRespond).not.toHaveBeenCalled();
    expect(screen.getByText("Need inertia?")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Yes/ }));
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    await waitFor(() => {
      expect(onRespond).toHaveBeenCalledWith("submit", {
        results: [
          { id: "inertia", selectedOptions: ["Yes"] },
          { id: "default", selectedOptions: ["On"] },
        ],
      });
    });
  });
});
