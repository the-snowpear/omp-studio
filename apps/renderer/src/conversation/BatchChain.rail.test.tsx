import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConversationMessageItem } from "@omp-studio/client-contract";

import { ConvoTranscript } from "./ConvoTranscript";
import { buildTimeline, emptyConversationState } from "./conversationViewModel";

afterEach(cleanup);

function assistant(id: string, content: ConversationMessageItem["content"]): ConversationMessageItem {
  return { kind: "message", itemId: id, parentId: null, createdAt: id, role: "assistant", content };
}

function call(toolCallId: string): ConversationMessageItem["content"][number] {
  return { type: "toolCall", toolCallId, toolName: "read" };
}

function bands(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>(".batch-chain-inner > .tl-item")].map((item) => item.dataset.band ?? "");
}

describe("tool chain round rail", () => {
  it("alternates the rail band per model response inside one continuous chain", () => {
    const rows = buildTimeline({
      ...emptyConversationState(),
      items: [
        assistant("a-1", [call("r1-a"), call("r1-b"), call("r1-c")]),
        assistant("a-2", [call("r2-a")]),
        assistant("a-3", [call("r3-a"), call("r3-b")]),
        assistant("a-4", [{ type: "text", text: "Done" }]),
      ],
    });

    const view = render(<ConvoTranscript rows={rows} />);

    expect(view.container.querySelectorAll(".batch-chain")).toHaveLength(1);
    fireEvent.click(view.container.querySelector(".batch-sum")!);
    expect(bands(view.container)).toEqual(["0", "0", "0", "1", "0", "0"]);
  });

  it("starts every chain on the neutral band after reply text splits it", () => {
    const rows = buildTimeline({
      ...emptyConversationState(),
      items: [
        assistant("a-1", [call("r1-a")]),
        assistant("a-2", [call("r2-a")]),
        assistant("a-note", [{ type: "text", text: "Checking the result" }]),
        assistant("a-3", [call("r3-a")]),
      ],
    });

    const view = render(<ConvoTranscript rows={rows} />);

    expect(view.container.querySelectorAll(".batch-chain")).toHaveLength(2);
    fireEvent.click(view.container.querySelector(".batch-sum")!);
    expect(bands(view.container)).toEqual(["0", "1", "0"]);
  });
});
