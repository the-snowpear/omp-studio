import { createRef } from "react";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { WorkspaceId } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { UserMessageBody } from "./UserMessageBody";
import { ConversationItemView } from "./ConversationItemView";
import { ChipComposer, type ChipComposerHandle } from "../composer/ChipComposer";
import { readRichClipboard } from "../composer/richPaste";
import { RICH_TEXT_CLIPBOARD_TYPE } from "../composer/richTextAdapter";
import * as sessionReferences from "../composer/SessionReferences";
import type { ComposerDoc } from "../composer/types";
import { selectOption } from "../test/selectOption";

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  cleanup();
  frames.splice(0).forEach(frame => frame.remove());
  vi.restoreAllMocks();
});

const id = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
const mention = { type: "mention", category: "chat", url: `session://${id}?turns=-5`, label: "My 评审" } as const;

function detachedContainer() {
  const frame = document.body.appendChild(document.createElement("iframe"));
  frames.push(frame);
  const owner = frame.contentDocument!;
  return owner.body.appendChild(owner.createElement("div"));
}
function clipboard() {
  const values = new Map<string, string>();
  return { files: [], getData: (type: string) => values.get(type) ?? "", setData: (type: string, value: string) => values.set(type, value) };
}

it("copies a sent message in its own window with the original text and only public atoms, with a plain fallback", async () => {
  const text = `See ${mention.url} next: @s:deploy [图1]`;
  const richText = ["See ", mention, " next: ", { type: "secret", id: "deploy", value: "private-secret-value" }, " ", { type: "image", n: 1, ref: 7, blob: "private-image-bytes" }] as const;
  const row = { type: "user", itemId: "sent", createdAt: "", text, richText } as const;
  const container = detachedContainer(), owner = container.ownerDocument;
  const view = render(<I18nProvider forcedLanguage="en"><ConversationItemView row={row} sessionId="origin" /></I18nProvider>, { container });
  const button = view.getByRole("button", { name: "Copy message" });
  const data = clipboard(), writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(owner.defaultView!.navigator, "clipboard", { value: { writeText }, configurable: true });
  owner.execCommand = vi.fn(() => !fireEvent.copy(button, { clipboardData: data }));
  fireEvent.click(button);
  expect(await view.findByRole("button", { name: "Copied" })).toBe(button);
  expect(data.getData("text/plain")).toBe(text);
  expect(data.getData(RICH_TEXT_CLIPBOARD_TYPE)).not.toMatch(/private-secret-value|private-image-bytes/u);
  expect(readRichClipboard(data, "origin")).toEqual(["See ", mention, " next: ", { type: "secret", id: "deploy" }, " ", { type: "image", n: 1, ref: 7 }]);
  expect(writeText).not.toHaveBeenCalled();
  const ref = createRef<ChipComposerHandle>();
  const target = render(<ChipComposer ref={ref} secrets={false} nativeMentionsAvailable sessionReferences />);
  fireEvent.paste(target.getByRole("textbox"), { clipboardData: data });
  const pasted = ref.current!.getSnapshot().doc.nodes.find(node => node.type === "chip" && node.chip.kind === "session");
  expect(pasted).toMatchObject({ chip: { label: mention.label, sessionReference: { sessionId: id, nativeUrl: mention.url } } });
  vi.mocked(owner.execCommand).mockReturnValueOnce(false);
  fireEvent.click(button);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
});

it("keeps a prose-only selection native and copies just the selected text and capsule from a mixed range", () => {
  const container = detachedContainer(), owner = container.ownerDocument;
  render(<UserMessageBody text={`before ${mention.url} after`} richText={["before ", mention, " after"]} />, { container });
  const body = container.querySelector<HTMLElement>(".ev-user-rich")!;
  const start = within(body).getByText("before").firstChild!, end = within(body).getByText("after").firstChild!;
  const range = owner.createRange();
  range.setStart(start, 2); range.setEnd(start, 5);
  owner.getSelection()!.addRange(range);
  const data = clipboard();
  expect(fireEvent.copy(body, { clipboardData: data })).toBe(true);
  expect(data.getData(RICH_TEXT_CLIPBOARD_TYPE)).toBe("");
  range.setEnd(end, 3);
  fireEvent.copy(body, { clipboardData: data });
  expect(data.getData("text/plain")).toBe(`fore ${mention.url} af`);
  expect(readRichClipboard(data)).toEqual(["fore ", mention, " af"]);
});

it("copies an archived image placeholder as a plain marker, not an invented filename", () => {
  const { container } = render(<I18nProvider forcedLanguage="en"><UserMessageBody text="Image [Img4]" /></I18nProvider>);
  const body = container.querySelector<HTMLElement>(".ev-user-rich")!;
  const range = document.createRange(); range.selectNodeContents(body);
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range);
  const data = clipboard();
  fireEvent.copy(body, { clipboardData: data });
  expect(data.getData("text/plain")).toBe("Image [图4]");
  expect(readRichClipboard(data)).toEqual(["Image ", "[图4]"]);
});

it("keeps the open historical reference, chosen source and user title through zh → en → zh", async () => {
  const locate = vi.fn(async () => ["Alpha", "Beta"].map(workspaceName => ({ targetId: null, workspaceId: workspaceName as WorkspaceId, workspaceName })));
  vi.spyOn(sessionReferences, "useSessionReferences").mockReturnValue({
    locate, copy: vi.fn(), copiedIdentity: vi.fn(), read: vi.fn(), open: vi.fn(),
    environmentName: () => "Local", crossEnvironment: () => false, available: () => true, previewTitle: () => undefined,
  });
  const richText = ["See ", mention] as const;
  const tree = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><UserMessageBody text={`See ${mention.url}`} richText={richText} /></I18nProvider>;
  const view = render(tree("zh"));
  fireEvent.click(view.getByRole("button", { name: mention.label }));
  const dialog = document.querySelector("dialog")!;
  dialog.open = true; // jsdom has no showModal().
  selectOption(await within(dialog).findByRole("combobox"), /Beta/u);
  for (const language of ["en", "zh"] as const) {
    view.rerender(tree(language));
    expect(view.getByRole("dialog", { name: mention.label })).toBe(dialog);
    expect(within(dialog).getByRole("combobox").textContent).toContain("Beta");
    expect(view.getByRole("button", { name: mention.label })).toBeTruthy();
  }
  expect(locate).toHaveBeenCalledOnce();
});

it("switches existing message image labels without changing the saved document or thumbnail", () => {
  const doc: ComposerDoc = { nodes: [{ type: "chip", chip: {
    id: "clipboard-image", kind: "image", label: "图1", image: { type: "image", mimeType: "image/png", data: "aW1hZ2U=" },
  } }] };
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><UserMessageBody text="[图1]" doc={doc} /></I18nProvider>;
  const { container, rerender } = render(view("zh"));
  const source = container.querySelector("img")?.getAttribute("src");
  expect(container.textContent).toContain("图1");
  rerender(view("en"));
  expect(container.textContent).toContain("Img1");
  expect(container.textContent).not.toContain("图1");
  expect(container.querySelector("img")?.getAttribute("src")).toBe(source);
  expect(doc.nodes[0]).toMatchObject({ chip: { id: "clipboard-image", label: "图1" } });
  rerender(view("zh"));
  expect(container.textContent).toContain("图1");
});
