import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { conversationTargets, useConversationPicker } from "./ConversationPicker";
import type { TimelineRow, ToolView } from "./conversationViewModel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("selects visible assistant links, code and complete commands without opening URLs from code or hidden tools", () => {
  const command = (id: string, text: string): ToolView => ({
    toolName: "bash", toolCallId: id, status: "succeeded", toolProjection: "native-v1",
    argumentsVerbatim: true, arguments: { command: text },
  });
  const rows: TimelineRow[] = [{
    type: "assistant", status: "completed", itemId: "a", createdAt: "now", segments: [
      { type: "text", key: "t", text: "[Docs][source]\n\n[source]: https://example.org/docs\n\n```js\n// https://example.org/not-a-link\n```" },
      { type: "thinking", key: "hidden", text: "https://example.org/private" },
      { type: "batch", key: "calls", tools: [
        command("visible", "echo ok"),
        { ...command("hidden", "private"), argumentSanitization: { hasRedactions: true } },
      ] },
    ],
  }];
  expect(conversationTargets(rows, "link")).toEqual([{ messageId: "a", kind: "link", value: "https://example.org/docs" }]);
  expect(conversationTargets(rows, "code")).toEqual([{ messageId: "a", kind: "code", value: "// https://example.org/not-a-link" }]);
  expect(conversationTargets(rows, "cmd")).toEqual([{ messageId: "a", kind: "cmd", value: "echo ok" }]);
});

it.each([false, true])("annotates the selected code without copying across language changes (preview %s)", preview => {
  const writeText = vi.fn();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const onAnnotate = vi.fn();
  const client = { command: vi.fn() } as unknown as StudioClient;
  const rows: TimelineRow[] = [{
    type: "assistant", itemId: "reply", status: "completed", createdAt: "now",
    segments: [{ type: "text", key: "t", text: "Review this\n\n~~~js\nrun()\n~~~" }],
  }];
  function Picker() {
    const picker = useConversationPicker({ client, rows, sessionId: "s", canEnsureLocal: false, onStatus: vi.fn(), onAnnotate });
    return <><button onClick={picker.annotate}>/annotate session</button>{picker.dialog}</>;
  }
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
    <PreviewSurface preview={preview}><Picker /></PreviewSurface>
  </I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByText("/annotate session"));
  expect(screen.getByText("选择要标注的内容")).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText("Choose content to annotate")).toBeTruthy();
  view.rerender(page("zh"));
  fireEvent.click(screen.getByText("代码"));
  expect(onAnnotate).toHaveBeenCalledExactlyOnceWith({ kind: "quote", text: "run()", label: "代码", messageId: "reply" });
  expect(writeText).not.toHaveBeenCalled();
  expect(client.command).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("includes code blocks and HTTP(S) links inside OMP directives while skipping regular blockquotes", () => {
  const rows: TimelineRow[] = [{
    type: "assistant", status: "completed", itemId: "d", createdAt: "now", segments: [{
      type: "text", key: "t", text: [
        ":::note",
        "See [Guide](https://example.org/guide) and [Mail](mailto:test@example.org).",
        "",
        "```ts",
        "export const inside = true;",
        "```",
        ":::",
        "",
        "> Quoted [Hidden](https://example.org/quoted).",
        ">",
        "> ```ts",
        "> export const quoted = true;",
        "> ```",
      ].join("\n"),
    }],
  }];
  expect(conversationTargets(rows, "link")).toEqual([
    { messageId: "d", kind: "link", value: "https://example.org/guide" },
  ]);
  expect(conversationTargets(rows, "code")).toEqual([
    { messageId: "d", kind: "code", value: "export const inside = true;" },
  ]);
});
