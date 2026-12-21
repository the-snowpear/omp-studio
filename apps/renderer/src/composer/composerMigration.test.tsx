import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { StudioClient } from "@omp-studio/client-contract";
import { importComposerAttachment } from "./importAttachment";
import { composerAgentAddress } from "./agentAddress";
import { PREVIEW_COMPOSER_AGENTS } from "../preview/composerMentionsPreview";
import { snapshotFromDoc, snapshotFromText } from "./serialize";
import { nativeMentionCandidate, orderMentionCandidates } from "./mentionScopes";
import { richTextToPlainCopy } from "./richText";
import { snapshotFromRichText } from "./richTextAdapter";
import { InputPreferencesContext, DEFAULT_INPUT_PREFERENCES } from "./InputPreferences";
import { useInputConfirmation } from "./useInputConfirmation";
import { I18nProvider } from "../i18n";
import { ApprovalCard } from "../deck/ApprovalCard";

afterEach(cleanup);

it("imports binary chunks below the control frame limit without corrupting quartet boundaries", async () => {
  const source = Uint8Array.from({ length: 1200001 }, (_, i) => i % 251);
  const data = Buffer.from(source).toString("base64");
  const blocks: Buffer[] = [];
  const query = vi.fn(async (_kind, input) => {
    expect(JSON.stringify(input).length).toBeLessThan(1024 * 1024);
    blocks.push(Buffer.from(input.data, "base64"));
    return input.final ? { uri: "local://clip.mp4", path: "/clip.mp4" } : { uri: "", path: "", pending: true };
  });
  const progress = vi.fn();
  expect(await importComposerAttachment({ query } as unknown as StudioClient, "s", "clip.mp4", data, { onProgress: progress })).toEqual({ uri: "local://clip.mp4", path: "/clip.mp4" });
  expect(Buffer.concat(blocks)).toEqual(Buffer.from(source));
  expect(progress).toHaveBeenLastCalledWith(100);
});

it("aborts an upload after its outstanding chunk finishes and preserves the original error", async () => {
  const controller = new AbortController();
  const query = vi.fn(async (_kind, input) => {
    if (!input.abort) controller.abort();
    return { uri: "", path: "", pending: true };
  });
  await expect(importComposerAttachment({ query } as unknown as StudioClient, "s", "clip.mp4", "YWFh".repeat(300000), { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[1]![1]).toMatchObject({ abort: true, data: "" });
});

it("only routes a leading address to an available local worker and preserves the rich body", () => {
  const agent = PREVIEW_COMPOSER_AGENTS[0]!;
  const body = snapshotFromRichText(["agent://reviewer ", { type: "paste", n: 1, content: ["notes"], wrapped: true }]);
  expect(composerAgentAddress(body, [agent])?.body.richText).toEqual([{ type: "paste", n: 1, content: ["notes"], wrapped: true }]);
  for (const text of ["@all hi", "@123 hi", "@missing hi", "agent://reviewer/remote hi", "hi @reviewer"]) expect(composerAgentAddress(snapshotFromText(text), [agent])).toBeUndefined();
  for (const patch of [{ readOnly: true }, { peer: true }, { kind: "main" }, { kind: "advisor" }, { status: "released" as const }, { status: "parked" as const, canRevive: false }]) {
    expect(composerAgentAddress(snapshotFromText("@reviewer hi"), [{ ...agent, ...patch }])).toBeUndefined();
  }
});

it("retains an explicit recipient when the selected worker disappears or becomes unavailable", () => {
  const agent = PREVIEW_COMPOSER_AGENTS[0]!;
  const draft = snapshotFromRichText([
    { type: "mention", url: "agent://reviewer", category: "chat", label: "Review agent", agent: "reviewer" },
    " Review this ", { type: "paste", n: 1, content: ["notes"], wrapped: true },
  ]);
  const available = composerAgentAddress(draft, [agent])!;
  for (const agents of [[], [{ ...agent, status: "released" as const }], [{ ...agent, readOnly: true }]]) {
    const address = composerAgentAddress(draft, agents);
    expect(address).toMatchObject({ id: "reviewer", label: "Review agent", agent: undefined });
    expect(address?.body).toEqual(available.body);
  }
  expect(composerAgentAddress(snapshotFromText("agent://missing Review this"), [agent])).toMatchObject({ id: "missing", agent: undefined });
});

it("keeps grouped selection order and serializes native references without another at sign", () => {
  const items = [
    nativeMentionCandidate({ id: "f", label: "file", category: "files", insertText: "@src/a.ts" }),
    nativeMentionCandidate({ id: "a", label: "agent", category: "chat", insertText: "agent://reviewer" }),
    nativeMentionCandidate({ id: "s", label: "Past chat", category: "chat", insertText: "session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb" }),
    nativeMentionCandidate({ id: "d", label: "dir", category: "files", insertText: "@src/", directory: true, appendSpace: false }),
  ];
  expect(orderMentionCandidates(items).map(x => x.id)).toEqual(["f", "d", "a", "s"]);
  expect(items[2]).toMatchObject({ kind: "session", category: "chat", insertText: "session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb" });
  const doc = snapshotFromDoc({ nodes: [{ type: "chip", chip: { ...items[1]!, kind: "agent" } }] });
  expect(doc.text).toBe("agent://reviewer");
  expect(richTextToPlainCopy(doc.richText!)).toBe("agent://reviewer");
  expect(items[3]).toMatchObject({ path: "src", appendSpace: false });
  const sessionSnapshot = snapshotFromRichText([
    { type: "mention", url: "session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb", category: "chat", label: "Past chat" },
  ]);
  expect(sessionSnapshot.doc.nodes[0]).toMatchObject({
    type: "chip",
    chip: {
      kind: "session",
      label: "Past chat",
      sessionReference: { sessionId: "019344b4-5c01-7450-a3c4-fc7a91c3d6fb", title: "Past chat", messages: [] },
    },
  });
  expect(sessionSnapshot.text).toBe("session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb");
});

it("strict approvals ignore Enter, shifted modifiers and IME but accept the explicit chord", () => {
  const allow = vi.fn(), deny = vi.fn();
  render(<I18nProvider forcedLanguage="en"><InputPreferencesContext.Provider value={{ ...DEFAULT_INPUT_PREFERENCES, "tools.approvalKeys": "strict" }}>
    <ApprovalCard view={{ title: "Review", toolLabel: "bash", risk: "low" }} onAllow={allow} onAlways={vi.fn()} onDeny={deny} />
  </InputPreferencesContext.Provider></I18nProvider>);
  const button = screen.getByRole("button", { name: /Allow once/ });
  for (const options of [{}, { ctrlKey: true, shiftKey: true }, { ctrlKey: true, altKey: true }, { ctrlKey: true, isComposing: true }]) fireEvent.keyDown(button, { key: "Enter", ...options });
  expect(allow).not.toHaveBeenCalled();
  fireEvent.keyDown(button, { key: "Enter", ctrlKey: true });
  expect(allow).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(button, { key: "Escape" });
  expect(deny).toHaveBeenCalledTimes(1);
});

it("confirmation traps focus, hot translates and restores the draft control on cancel", async () => {
  const done = vi.fn();
  function Harness() {
    const confirmation = useInputConfirmation("s");
    return <><button onClick={() => void confirmation.request("clear", "confirm").then(done)}>clear</button>{confirmation.dialog}</>;
  }
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Harness /></I18nProvider>;
  const view = render(page("zh"));
  const opener = screen.getByRole("button", { name: "clear" });
  opener.focus(); fireEvent.click(opener);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "取消" }));
  fireEvent.keyDown(document.activeElement!, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "清空草稿" }));
  view.rerender(page("en"));
  expect(screen.getByRole("alertdialog", { name: "Clear the current draft?" })).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
  await Promise.resolve(); expect(done).toHaveBeenCalledWith(false);
});
