import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationMessageItem } from "@omp-studio/client-contract";

import { ConvoTranscript } from "./ConvoTranscript";
import { buildTimeline, emptyConversationState } from "./conversationViewModel";
import { PREVIEW_IMAGE_BROWSER, PREVIEW_IMAGE_HOME } from "../preview/toolImagePreview";

afterEach(cleanup);

type Block = ConversationMessageItem["content"][number];

function assistant(id: string, content: ConversationMessageItem["content"]): ConversationMessageItem {
  return { kind: "message", itemId: id, parentId: null, createdAt: id, role: "assistant", content };
}

function readImage(id: string, path: string, data: Record<string, unknown>): Block[] {
  return [
    { type: "toolCall", toolCallId: id, toolName: "read", arguments: { path } },
    { type: "toolResult", toolCallId: id, toolName: "read", isError: false, data: data as never },
  ];
}

const inline = (data: string) => ({ media: [{ type: "image", mimeType: "image/png", data }] });

function transcript(items: ConversationMessageItem[]) {
  const rows = buildTimeline({ ...emptyConversationState(), items: [...items, assistant("done", [{ type: "text", text: "Done" }])] });
  return render(<ConvoTranscript rows={rows} />);
}

describe("tool chain viewed images", () => {
  it("stacks the images on a collapsed chain's summary and opens one without expanding the chain", () => {
    const view = transcript([
      assistant("a-1", [
        { type: "toolCall", toolCallId: "plain", toolName: "read", arguments: { path: "src/App.tsx" } },
        { type: "toolResult", toolCallId: "plain", toolName: "read", isError: false, output: "export {}" },
        ...readImage("home", "docs/home.png", inline(PREVIEW_IMAGE_HOME)),
        ...readImage("shot", "docs/shot.png", inline(PREVIEW_IMAGE_BROWSER)),
      ]),
    ]);
    const summary = view.container.querySelector<HTMLButtonElement>(".batch-sum")!;
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(summary.textContent).toMatch(/查看 2 张图片|Viewed 2 images/);
    const thumbs = view.container.querySelectorAll<HTMLButtonElement>(".tool-thumbs[data-variant='summary'] button.tool-thumb");
    expect(thumbs).toHaveLength(2);
    expect(thumbs[0]!.querySelector("img")!.getAttribute("src")).toBe(`data:image/png;base64,${PREVIEW_IMAGE_HOME}`);

    act(() => { fireEvent.click(thumbs[1]!); });

    expect(document.querySelector("[role='dialog']")?.getAttribute("aria-label")).toMatch(/docs\/shot\.png/);
    expect(summary.getAttribute("aria-expanded")).toBe("false");
  });

  it("puts the thumbnail on the tool row and keeps the row's own toggle", () => {
    const view = transcript([assistant("a-1", readImage("home", "docs/home.png", inline(PREVIEW_IMAGE_HOME)))]);
    const row = view.container.querySelector<HTMLElement>(".tl-row")!;
    const thumb = row.querySelector<HTMLButtonElement>(".tool-thumbs[data-variant='row'] button.tool-thumb")!;
    const before = row.getAttribute("aria-expanded");

    act(() => { fireEvent.click(thumb); });
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(row.getAttribute("aria-expanded")).toBe(before);

    act(() => { fireEvent.keyDown(window, { key: "Escape" }); });
    act(() => { fireEvent.click(row); });
    expect(row.getAttribute("aria-expanded")).not.toBe(before);
  });

  it("marks images the conversation could not carry instead of hiding them", () => {
    const view = transcript([
      assistant("a-1", readImage("big", "docs/hero@2x.png", { media: [], mediaOmitted: 1 })),
      assistant("a-2", readImage("lost", "notes.txt", { omitted: "image" })),
    ]);
    const kinds = [...view.container.querySelectorAll<HTMLElement>(".tool-thumb")].map((thumb) => thumb.className);
    expect(kinds.some((name) => name.includes("is-file"))).toBe(true);
    expect(kinds.some((name) => name.includes("is-omitted"))).toBe(true);
    fireEvent.click(view.container.querySelector(".batch-sum")!);
    expect(view.container.querySelectorAll(".tl-row .tool-thumb")).toHaveLength(2);
  });
});
