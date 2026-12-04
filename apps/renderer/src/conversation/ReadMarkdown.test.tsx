import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ToolBody } from "./ToolBody";

afterEach(cleanup);

it("renders native Markdown read previews while keeping untagged reads as source", () => {
  const tool = { toolCallId: "read-1", toolName: "read", status: "succeeded" as const, arguments: { path: "example.md" }, result: { type: "toolResult" as const, toolCallId: "read-1", toolName: "read", isError: false, data: { contentType: "text/markdown", preview: ["# Heading", "Hello **world**"] } } };
  const view = render(<ToolBody tool={tool} />);
  expect(view.container.querySelector("h1")?.textContent).toBe("Heading");
  expect(view.container.querySelector("strong")?.textContent).toBe("world");
  view.rerender(<ToolBody tool={{ ...tool, result: { ...tool.result, data: { preview: ["# Heading"] } } }} />);
  expect(view.container.querySelector("h1")).toBeNull();
  expect(view.container.querySelector(".tc-code")?.textContent).toContain("# Heading");
});

it.each(["preview", "displayContent", "output"])("renders skill Markdown from %s without MIME metadata", (source) => {
  const markdown = "# Skill guide\n\nHello **world**\n\n- First step\n\n| Name | Status |\n| --- | --- |\n| Design | Ready |";
  const data = source === "preview" ? { preview: markdown.split("\n") }
    : source === "displayContent" ? { displayContent: { text: markdown, startLine: 1 } } : {};
  const view = render(<ToolBody tool={{
    toolCallId: "skill-read", toolName: "read", status: "succeeded",
    arguments: { path: "skill://design" },
    ...(source === "output" ? { output: markdown } : {}),
    result: { type: "toolResult", toolCallId: "skill-read", isError: false, data },
  }} />);
  expect(view.getByRole("heading", { level: 1 }).textContent).toBe("Skill guide");
  expect(view.container.querySelector("strong")?.textContent).toBe("world");
  expect(view.getByRole("listitem").textContent).toBe("First step");
  expect(view.getByRole("cell", { name: "Ready" })).toBeTruthy();
});

it.each(["skill://design:raw", "skill://design/examples/app.ts"])("keeps %s as source", (path) => {
  const view = render(<ToolBody tool={{
    toolCallId: "source-read", toolName: "read", status: "succeeded",
    arguments: { path }, output: "# Source text",
  }} />);
  expect(view.queryByRole("heading")).toBeNull();
  expect(view.container.querySelector(".tc-code")?.textContent).toContain("# Source text");
});
