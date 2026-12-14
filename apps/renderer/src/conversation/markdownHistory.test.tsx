import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Root } from "hast";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { getAppSettings, updateAppSettings } from "../settings/appSettings";
import { AssistantRunView, type AssistantRunEntry } from "./ConversationItemView";
import { MarkdownText } from "./markdown";
import { parseDocument } from "../content/blockParser";

afterEach(cleanup);
const counters = () => sessionSwitchPerformance.snapshot().counters;
const treeFor = (text: string) => parseDocument(text).blocks[0]!.tree;

it("renders cached syntax with the current session's atoms and language", () => {
  const text = "Reference $$IMG1$$.";
  const show = (language: "zh" | "en", sessionId: string, n: number, preview: boolean) => (
    <PreviewSurface preview={preview}><I18nProvider forcedLanguage={language}>
      <MarkdownText historical text={text} sessionId={sessionId}
        atomReferences={{ "$$IMG1$$": { token: "$$IMG1$$", sessionId, atom: { type: "image", n } } }} />
    </I18nProvider></PreviewSurface>
  );
  const view = render(show("zh", "a", 1, false));
  expect(screen.getByLabelText("图1")).toBeTruthy();
  const hits = counters().markdownHastHits!;
  view.rerender(<></>);
  view.rerender(show("en", "b", 2, true));
  expect(counters().markdownHastHits).toBe(hits + 1);
  expect(screen.getByLabelText("Img2")).toBeTruthy();
  view.rerender(show("zh", "b", 2, false));
  expect(screen.getByLabelText("图2")).toBeTruthy();
});

it("preserves GFM, code, source offsets and literal HTML in historical and static previews", () => {
  const text = "ultrathink [docs](https://example.com) [bad](javascript:alert(1)) ![invalid](javascript:alert(1))\n\n<img src=x onerror=bad>\n\n- [x] done\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```ts\nconst x = 1\n```";
  const show = (historical: boolean, staticPreview: boolean, sourceOffset: number, magicKeywords: boolean) => (
    <MarkdownText text={text} {...{ historical, staticPreview, sourceOffset, magicKeywords }} />
  );
  const view = render(show(false, false, 20, true));
  const ordinary = view.container.innerHTML;
  view.rerender(show(true, false, 20, true));
  expect(view.container.innerHTML).toBe(ordinary);
  expect(view.container.querySelector('a[href^="javascript:"], img')).toBeNull();
  expect(view.container.textContent).toContain("<img src=x onerror=bad>");
  expect(view.container.querySelector('p[data-source-start="20"] [data-magic="ultrathink"]')).toBeTruthy();
  expect(screen.getByRole("link", { name: "docs" })).toBeTruthy();
  view.rerender(show(true, true, 100, false));
  expect(view.container.querySelector('p[data-source-start="100"] .md-static-link')).toBeTruthy();
  expect(view.container.querySelector(".md-task-marker")).toBeTruthy();
  expect(view.container.querySelector("input, [data-magic], a, img")).toBeNull();
});

it("caches sealed streaming paragraphs without retaining the growing tail or mutable editor documents", () => {
  const text = "Closed paragraph.\n\nMore pending.\n\nLive tail";
  const before = counters();
  const view = render(<MarkdownText historical streaming text={text} />);
  view.rerender(<MarkdownText historical streaming text={text + "!"} />);
  view.rerender(<MarkdownText text="Draft editor contents." />);
  expect(counters().markdownHastMisses).toBe(before.markdownHastMisses! + 2);
  expect(counters().markdownHastHits).toBe(before.markdownHastHits);
  view.rerender(<MarkdownText historical text={text} />);
  expect(counters().markdownHastMisses).toBe(before.markdownHastMisses! + 3);
  expect(counters().markdownHastHits).toBe(before.markdownHastHits! + 2);
});

it("reuses completed replies beside a live row when the streaming display setting is off", () => {
  const streaming = getAppSettings().streaming;
  updateAppSettings({ streaming: false });
  const row = (itemId: string, status: "streaming" | "completed", text: string): AssistantRunEntry => ({
    row: { type: "assistant", createdAt: "", itemId, status, segments: [{ type: "text", key: itemId, text, streaming: status === "streaming" }] },
  });
  const complete = row("one", "completed", "Finished mixed-run reply");
  const before = counters().markdownHastMisses!;
  const view = render(<AssistantRunView entries={[complete, row("two", "streaming", "Growing live reply")]} />);
  try {
    expect(counters().markdownHastMisses).toBe(before + 1);
    view.rerender(<AssistantRunView entries={[complete, row("two", "streaming", "Growing live reply...")]} />);
    expect(counters().markdownHastMisses).toBe(before + 1);
    view.rerender(<AssistantRunView entries={[complete, row("two", "completed", "Finished live reply")]} />);
    expect(counters().markdownHastMisses).toBe(before + 2);
    expect(screen.getByText("Finished live reply")).toBeTruthy();
  } finally {
    view.unmount();
    updateAppSettings({ streaming });
  }
});

it("verifies colliding FNV-1a content before reusing a tree", () => {
  const first = treeFor("costarring");
  expect(treeFor("costarring")).toBe(first);
  expect(treeFor("liquid")).toMatchObject({ children: [{ children: [{ value: "liquid" }] }] });
  expect(treeFor("costarring")).toEqual(first);
});

it("evicts cold blocks at either limit and keeps recently read entries", () => {
  const small: Root[] = [];
  for (let i = 0; i < 512; i++) small.push(treeFor(`small block ${i}`));
  expect(treeFor("small block 0")).toBe(small[0]);
  treeFor("new small block");
  expect(treeFor("small block 0")).toBe(small[0]);
  expect(treeFor("small block 1")).not.toBe(small[1]);
  expect(counters().markdownHastEntries).toBe(512);

  const body = "z".repeat(100_000);
  const first = treeFor("0" + body);
  for (let i = 1; i <= 60; i++) treeFor(i + body);
  expect(counters().markdownHastEntries).toBeLessThan(61);
  expect(counters().markdownHastBytes).toBeLessThanOrEqual(12 * 1024 * 1024);
  expect(treeFor("0" + body)).not.toBe(first);
});
