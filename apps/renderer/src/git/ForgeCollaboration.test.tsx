import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { createPreviewGitLabSource, PREVIEW_GITLAB_PIPELINES } from "../preview/githubPreview";
import { GitWorkbench } from "./GitWorkbench";
import { GitWorkspaceProvider } from "./GitWorkspaceContext";

afterEach(() => { cleanup(); localStorage.clear(); history.replaceState(null, "", "/"); });

it.each([false, true])("opens GitLab MR, issue and pipeline views and preserves selection across language changes (preview=%s)", async preview => {
  if (preview) history.replaceState(null, "", "/?preview=1&marks=off");
  const source = createPreviewGitLabSource(() => false);
  const query = vi.fn(async (name: string, input) => {
    if (name === "git.repository.get") return { workspaceId, isRepository: true, branch: "main", changes: [], ahead: 0, behind: 0 };
    if (name === "gitlab.pipelines.list") return { pipelines: PREVIEW_GITLAB_PIPELINES };
    if (name === "gitlab.pipeline.get") return { pipeline: PREVIEW_GITLAB_PIPELINES[0], checks: [{ name: "renderer", state: "failed", bucket: "fail" }] };
    if (name.startsWith("gitlab.") || name.startsWith("github.")) {
      return source.query(name.replace("gitlab.", "github.") as Parameters<typeof source.query>[0], input);
    }
    return undefined;
  });
  const client = { query, subscribe: vi.fn(() => () => undefined) } as unknown as StudioClient;
  const workspaceId = "gitlab-project" as WorkspaceId;
  const intent = { key: 1, view: "pr" } as const;
  const tree = (language: "en" | "zh") => <I18nProvider forcedLanguage={language}>
    <PreviewModeProvider switchEnabled><GitWorkspaceProvider client={client} workspaceId={workspaceId}>
      <GitWorkbench client={client} workspaceId={workspaceId} workspaceName="Team project" visible worktrees={null}
        onReference={vi.fn()} intent={intent} />
    </GitWorkspaceProvider></PreviewModeProvider>
  </I18nProvider>;
  const view = render(tree("zh"));
  if (preview) {
    fireEvent.click(screen.getByRole("combobox", { name: "协作平台" }));
    fireEvent.click(await screen.findByRole("option", { name: "GitLab" }));
  }
  await screen.findByRole("tab", { name: "合并请求" });
  const mrTitle = /修复 Mermaid|Fix Mermaid theme/;
  fireEvent.click(await screen.findByRole("button", { name: mrTitle }));
  await screen.findByRole("heading", { name: mrTitle });
  view.rerender(tree("en"));
  await screen.findByRole("tab", { name: "Merge requests" });
  await screen.findByRole("heading", { name: /Fix Mermaid theme/ });
  view.rerender(tree("zh"));
  await screen.findByRole("tab", { name: "合并请求" });
  await screen.findByRole("heading", { name: mrTitle });
  fireEvent.click(screen.getByRole("tab", { name: "议题" }));
  await screen.findByRole("button", { name: /切换主题后 Mermaid|Mermaid diagrams do not update/ });
  fireEvent.click(screen.getByRole("tab", { name: "流水线" }));
  fireEvent.click(await screen.findByRole("button", { name: /#217/ }));
  await screen.findByText("renderer");
  expect(screen.queryByText(/^(演示|Demo)$/)).toBeNull();
  if (preview) expect(query).not.toHaveBeenCalled();
  else await waitFor(() => expect(query).toHaveBeenCalledWith("gitlab.pipeline.get", { workspaceId, remote: "gitlab", id: 217 }));
});
