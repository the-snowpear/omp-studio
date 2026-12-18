import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { CommandExecutionContext } from "../conversation/CommandBlock";
import { AssistantRunView, type AssistantRunEntry } from "../conversation/ConversationItemView";
import { contentCorpus } from "../test/contentCorpus";
import { ContentView } from "./ContentView";
import { UserContentView } from "./UserContentView";
import { selectedTex, sourceOffset } from "./sourceMap";
import { readRichClipboard } from "../composer/richPaste";

afterEach(() => { cleanup(); document.getSelection()?.removeAllRanges(); vi.restoreAllMocks(); });

it("keeps the same closed paragraph and disclosure across late definitions and real reply actions", () => {
  const prefix = "A stable paragraph.\n\n<details><summary>More</summary>\n\n**body**\n\n</details>\n\n[doc][reference]\n\n";
  const show = (text: string, live: boolean) => {
    const entry: AssistantRunEntry = { row: {
      type: "assistant", createdAt: "", itemId: "reply", status: live ? "streaming" : "completed", presentation: live ? "process" : "reply",
      segments: [{ type: "text", text, key: "s", streaming: live }],
    } };
    return <AssistantRunView entries={[entry]} />;
  };
  const view = render(show(prefix + "tail", true));
  const stable = screen.getByText("A stable paragraph.");
  const details = view.container.querySelector("details")!;
  details.open = true;
  const final = prefix + "tail\n\n[reference]: https://example.org";
  view.rerender(show(final, true));
  expect(screen.getByRole("link").getAttribute("href")).toBe("https://example.org");
  view.rerender(show(final, false));
  expect(screen.getByText("A stable paragraph.")).toBe(stable);
  expect(view.container.querySelector("details")).toBe(details);
  expect(details.open).toBe(true);
  expect(view.container.querySelector(".ev-msg-copy")).toBeTruthy();
});

it("renders OMP groups with Markdown, preserves the selected tab while streaming and keeps code literal", () => {
  const start = "Before\r\n\r\n::::tabs Approach\r\n:::tab First\r\n**A**\r\n\r\n- first\r\n- nested\r\n:::\r\n:::tab Second\r\n";
  const show = (text: string, language: "zh" | "en", streaming = false) => <I18nProvider forcedLanguage={language}>
    <ContentView text={text} streaming={streaming} />
  </I18nProvider>;
  const view = render(show(start + "Part", "zh", true));
  fireEvent.keyDown(screen.getByRole("tab", { name: "First" }), { key: "ArrowRight" });
  expect(screen.getByRole("tabpanel").textContent).toContain("Part");
  const next = start + "Part two\r\n:::\r\n::::\r\n\r\nAfter\n\n~~~md\n:::tip\nexample\n:::\n~~~";
  view.rerender(show(next, "en"));
  expect(screen.getByRole("tab", { name: "Second" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").textContent).toContain("Part two");
  expect(screen.getByText("After")).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "First" }));
  expect(screen.getByRole("tabpanel").querySelector("strong")?.textContent).toBe("A");
  expect(within(screen.getByRole("tabpanel")).getAllByRole("listitem")).toHaveLength(2);
  expect(view.container.querySelector(".md-callout")).toBeNull();
});

it("anchors directives to their actual line after a leading newline and inside a group", () => {
  const text = "\r\n:::tabs\r\n\r\n  :::tab Overview\r\n\r\n**visible**\r\n  :::\r\n\r\n  :::tab More\r\nextra\r\n  :::\r\n:::\r\n\r\nAfter";
  const view = render(<ContentView text={text} />);
  expect(screen.getByRole("tabpanel").querySelector("strong")?.textContent).toBe("visible");
  fireEvent.click(screen.getByRole("tab", { name: "More" }));
  expect(screen.getByRole("tabpanel").textContent).toContain("extra");
  expect(screen.getByText("After")).toBeTruthy();
  expect(view.container.textContent).not.toContain(":::");
});

it("groups implicit sibling cards, nested lists, collapsible evidence and localized callouts without enabling raw HTML", () => {
  const text = ":::card A\nfirst\n:::\n\n:::card B\nsecond\n:::\n\n:::insight\n[INFERENCE] <script>x()</script>\n:::\n\n:::tree\n- src/\n  - index.ts\n:::\n\n:::details\nprivate evidence\n:::";
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><ContentView text={text} /></I18nProvider>;
  const view = render(page("zh"));
  expect(view.container.querySelectorAll(".md-cards > .md-card")).toHaveLength(2);
  expect(view.container.querySelector(".md-tree li li")?.textContent).toContain("index.ts");
  expect(view.container.querySelector("script")).toBeNull();
  expect(view.container.querySelector(".md-inference")?.textContent).toBe("[INFERENCE]");
  const details = view.container.querySelector("details")!;
  details.open = true;
  expect(screen.getByText("洞察")).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText("Insight")).toBeTruthy();
  expect(screen.getByText("Details").closest("details")?.open).toBe(true);
  view.rerender(page("zh"));
  expect(screen.getByText("详情").closest("details")?.open).toBe(true);
});

it("scopes repeated footnote references and backlinks to each mounted message", () => {
  const view = render(<><ContentView text={contentCorpus.references} /><ContentView text={contentCorpus.references} /></>);
  const notes = view.container.querySelectorAll(".md-footnotes");
  expect(notes).toHaveLength(2);
  expect(notes[0]!.querySelectorAll("[data-footnote-backref]")).toHaveLength(3);
  expect(notes[0]!.querySelector("a[href^=https]")?.getAttribute("href")).toBe("https://example.org/manual");
  expect(Array.from(view.container.querySelectorAll("[data-footnote-ref]"), a => a.textContent)).toEqual(["1","2","1","1","2","1"]);
  for (const anchor of view.container.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    const target = document.getElementById(anchor.hash.slice(1));
    expect(target?.closest(".convo-md")).toBe(anchor.closest(".convo-md"));
  }
});

it("renders safe structure, ordinary generics, GFM alerts, and atoms throughout containers", () => {
  const text = [contentCorpus.safeHtml, contentCorpus.alert, "## $$IMG1$$\n\n- $$IMG1$$\n\n> $$IMG1$$\n\n|image|secret|\n|-|-|\n|$$IMG1$$|$$SEC5$$|", "<script>alert(1)</script>"].join("\n\n");
  const view = render(<ContentView text={text} sessionId="s" atomReferences={{ "$$IMG1$$": { sessionId: "s", token: "$$IMG1$$", atom: { type: "image", n: 1 } } }} />);
  expect(view.container.querySelector("script, [onclick], [onerror]")).toBeNull();
  expect(view.container.textContent).toContain("Result<T> and Array<string>");
  expect(view.container.textContent).toContain("$$SEC5$$");
  expect(view.container.querySelectorAll("kbd,br,mark,u,sup,sub")).toHaveLength(6);
  expect(view.container.querySelector("details summary")?.textContent).toBe("Read");
  expect(view.container.querySelector("details strong")?.textContent).toBe("body");
  expect(view.container.querySelector("aside[data-kind=warning]")).toBeTruthy();
  expect(view.container.querySelectorAll(".cm-chip-image")).toHaveLength(4);
  expect(view.container.querySelector(".md-formula")).toBeNull();
});

it("prevents tool, user, file and forge content from inheriting terminal privileges", () => {
  const run = vi.fn();
  const text = "ultrathink\n\n```bash\necho stable\n```";
  const view = render(<CommandExecutionContext.Provider value={{ run }}>
    {(["main-conversation", "user-message", "tool-output", "plan-review", "resource-viewer", "file-preview", "forge-content", "static-preview"] as const)
      .map(preset => <ContentView key={preset} text={text} preset={preset} />)}
  </CommandExecutionContext.Provider>);
  expect(view.container.querySelectorAll(".md-command-run")).toHaveLength(1);
  expect(view.container.querySelectorAll("[data-magic]")).toHaveLength(2);
  expect(view.container.querySelector("[data-content-preset=plan-review] [data-source-start]")).toBeTruthy();
  expect(view.container.querySelector("[data-content-preset=static-preview] button")).toBeNull();
  expect(run).not.toHaveBeenCalled();
});

it("copies selected math as one TeX source, including partial selections inside KaTeX", async () => {
  const view = render(<ContentView text={"before $a*b*c$ after\n\n\\[y^2\\]"} />);
  await vi.dynamicImportSettled();
  expect(view.container.querySelectorAll("annotation")).toHaveLength(2);
  const raw = view.container.querySelector(".katex-html .mord")!;
  const range = document.createRange();
  range.selectNodeContents(raw);
  expect(selectedTex(range)).toBe("$a*b*c$");
  range.selectNodeContents(view.container.querySelector(".is-display")!);
  expect(selectedTex(range)).toBe("$$y^2$$");
});

it("retains Markdown and image identity from pending through persistence and language switches", () => {
  const doc = { nodes: [
    { type: "text", value: "## Request\n\n```ts\nconst a = 1;\n```\n\n- **Look** " },
    { type: "chip", chip: { id: "c", label: "图1", kind: "image", image: { type: "image", mimeType: "image/png", data: "YQ==" } } },
  ] } as const;
  const show = (language: "zh" | "en", pending: boolean) => <I18nProvider forcedLanguage={language}>
    <UserContentView doc={doc} {...(pending ? { status: "Pending", cancelAction: <button>Cancel</button> }
      : { historical: true, richText: [doc.nodes[0].value, { type: "image" as const, n: 1, ref: 1 }] })} />
  </I18nProvider>;
  const view = render(show("zh", true));
  const title = screen.getByRole("heading"), image = view.container.querySelector("img");
  expect(view.container.querySelector("li .cm-chip-image")).toBeTruthy();
  expect(view.container.querySelector("pre")?.textContent).toContain("const a = 1;");
  fireEvent.click(screen.getByText("Cancel"));
  for (const locale of ["zh", "en", "zh"] as const) {
    view.rerender(show(locale, false));
    expect(screen.getByRole("heading")).toBe(title);
    expect(view.container.querySelector("img")).toBe(image);
    expect(view.container.querySelector("li")?.textContent).toContain(locale === "zh" ? "图1" : "Img1");
    expect(screen.queryByRole("status")).toBeNull();
  }
});

it("maps a nested multi-block selection through escaped text, entities, CRLF, astral characters and an image", () => {
  const view = render(<UserContentView richText={["- Skip \\* &amp; 😺\r\n\r\n> see ", { type: "image", n: 2, ref: 17 }, " here"]} sessionId="origin" />);
  const host = view.container.querySelector<HTMLElement>(".ev-user-rich")!;
  const range = document.createRange();
  const start = within(host).getByText("Skip * & 😺").firstChild!;
  const end = within(host).getByText("here").firstChild!;
  range.setStart(start, 5); range.setEnd(end, 3);
  document.getSelection()!.addRange(range);
  const values = new Map<string, string>();
  const data = { files: [], getData: (k: string) => values.get(k) ?? "", setData: (k: string,v: string) => values.set(k,v) };
  fireEvent.copy(host, { clipboardData: data });
  expect(data.getData("text/plain")).toBe("\\* &amp; 😺\r\n\r\n> see [图2] he");
  expect(readRichClipboard(data, "origin")).toEqual(["\\* &amp; 😺\r\n\r\n> see ", { type: "image", n: 2, ref: 17 }, " he"]);
  expect(sourceOffset("a😺b", 2)).toBe(1);
  expect(sourceOffset("a😺b", 2, true)).toBe(3);
});
