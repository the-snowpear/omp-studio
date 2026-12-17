import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { JsonValue } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { parseMergeRequestLink } from "../git/mrLink";
import { ToolBody } from "./ToolBody";
import { InternalResourceRouter } from "../content/resourceRoutes";

afterEach(cleanup);

function card(op: string, output: string, data: JsonValue = {}, toolName = "gitlab", path?: string) {
  return <ToolBody tool={{ toolName, status: "succeeded", toolCallId: "gitlab-test", arguments: { op, ...(path ? { path } : {}) },
    result: { type: "toolResult", toolCallId: "gitlab-test", isError: false, output, data } }} />;
}

it("renders MR listings, discussion, approval and diff and opens grouped MR links inside Studio", () => {
  const open = vi.fn();
  const uri = "mr://gitlab.example.com/group/subgroup/project/123/diff/2?comments=false";
  expect(parseMergeRequestLink(uri)).toEqual({ kind: "diff", project: "gitlab.example.com/group/subgroup/project", iid: 123, file: 2 });
  expect(parseMergeRequestLink("mr://group/subgroup/project/123")).toEqual({ kind: "detail", project: "group/subgroup/project", iid: 123 });
  expect(parseMergeRequestLink("mr://123/diff/all")).toEqual({ kind: "diff", iid: 123, file: "all" });
  expect(parseMergeRequestLink("mr://host/group/../123")).toBeUndefined();
  render(<I18nProvider forcedLanguage="en"><InternalResourceRouter.Provider value={{ preview: false, read: open }}>
    {card("search_mrs", "# Merge requests\n\n- !123 Fix rendering\n\n[Inspect diff](" + uri + ")")}
    {card("mr_discussions", "## Discussion\n\nReviewed line 17.\n\n**Approval**: approved")}
    {card("", "~~~diff\n-before\n+after\n~~~", {}, "read", uri)}
  </InternalResourceRouter.Provider></I18nProvider>);
  expect(screen.getByText("!123 Fix rendering")).toBeTruthy();
  expect(screen.getByText("Reviewed line 17.")).toBeTruthy();
  expect(screen.getByText("Approval")).toBeTruthy();
  expect(screen.getByText("Merge request diff")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Inspect diff" }));
  expect(open).toHaveBeenCalledWith(uri);
  expect(screen.queryByRole("link", { name: "Inspect diff" })).toBeNull();
});

it("renders pipeline jobs, failed log tails, job output and checkout results", () => {
  render(<I18nProvider forcedLanguage="en">
    {card("pipeline_watch", "", { watch: { pipelineId: 42, status: "failed", jobs: [{ id: 9, name: "typecheck", stage: "test", status: "failed" }],
      failedLogs: [{ jobId: 9, jobName: "typecheck", available: true, tail: "TS2322 in setup" }] } })}
    {card("job_log", "~~~text\nbuild log line\n~~~", { jobId: 9 })}
    {card("mr_checkout", "", { checkouts: [
      { mrIid: 1, branch: "fix/one", remote: "origin", worktreePath: "/repo/one", reused: true },
      { mrIid: 2, branch: "fix/two", remote: "fork", worktreePath: "/repo/two" },
    ] })}
  </I18nProvider>);
  expect(screen.getByRole("region", { name: "Pipeline jobs" }).textContent).toContain("typecheck");
  expect(screen.getByRole("region", { name: "Failed jobs" }).textContent).toContain("TS2322");
  expect(screen.getByText(/build log line/)).toBeTruthy();
  expect(screen.getByRole("region", { name: "Checkout results" }).textContent).toContain("/repo/two");
  expect(screen.getByText("Reused")).toBeTruthy();
});
