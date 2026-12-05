import { useEffect, useId, useState, type ReactNode } from "react";
import type { GitDiffTarget, GitHubReference, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PreviewGitPanel } from "../preview/surfaces";
import { GitStatusPanel } from "./GitStatusPanel";
import { GitHubPanel } from "./GitHubPanel";
import { GitLabPipelines } from "./GitLabPipelines";
import { AppSelect } from "../AppSelect";
import type { ForgeProvider, ForgeRepository } from "./forgeTypes";
import { PREVIEW_GITLAB_REPOSITORIES } from "../preview/githubPreview";
import { useOptionalGitWorkspace } from "./GitWorkspaceContext";
import { WorkspaceTabs } from "../workspaces/Workspace";
import { useWideLayout } from "../layout/useWideLayout";
import "./github.css";

/** From this width the view switcher joins the title row and changes sit beside their diff. */
const GIT_WIDE_MIN = 880;

type View = "changes" | "history" | "issue" | "pr" | "ci";
export type GitOpenIntent = { key: number; view: View; path?: string; target?: GitDiffTarget; remote?: string; number?: number; search?: string };
export function GitWorkbench(props: { client: StudioClient; workspaceId?: WorkspaceId; workspaceName?: string; visible: boolean; worktrees: ReactNode; intent?: GitOpenIntent | undefined; onReference: (reference: GitHubReference) => void }) {
  const { preview } = usePreviewMode();
  return <GitWorkbenchBody key={`${preview ? "preview" : "real"}:${props.workspaceId ?? "none"}`} {...props} />;
}
function GitWorkbenchBody({ client, workspaceId, workspaceName, visible, worktrees, intent, onReference }: Parameters<typeof GitWorkbench>[0]) {
  const { preview } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const shared = useOptionalGitWorkspace();
  const [gitlabRepos, setGitLabRepos] = useState<readonly ForgeRepository[]>([]);
  const [chosenProvider, setChosenProvider] = useState<ForgeProvider>();
  const repositories = preview ? PREVIEW_GITLAB_REPOSITORIES : gitlabRepos;
  const provider = chosenProvider ?? (repositories.length && !preview ? "gitlab" : "github");
  const gitlab = provider === "gitlab";
  useEffect(() => {
    if (preview || !visible || !workspaceId) return;
    let live = true;
    void client.query("gitlab.repositories.list", { workspaceId }).then(result => {
      if (live) setGitLabRepos(result.repositories);
    }).catch(() => { if (live) setGitLabRepos([]); });
    return () => { live = false; };
  }, [client, workspaceId, visible, preview, shared?.githubRevision]);
  const tabsId = useId();
  const [rootRef, wide] = useWideLayout<HTMLDivElement>(GIT_WIDE_MIN);
  const storage = `omp.git.view:${preview ? "preview" : workspaceId ?? "none"}`;
  const [view, setView] = useState<View>(() => {
    const saved = localStorage.getItem(storage);
    return saved === "history" || saved === "issue" || saved === "pr" || saved === "ci" ? saved : "changes";
  });
  const local = view === "changes" || view === "history";
  const [localMounted, setLocalMounted] = useState(local);
  const [activeIntent, setActiveIntent] = useState(intent);
  const chooseView = (next: View) => {
    if (next === "changes" || next === "history") setLocalMounted(true);
    setActiveIntent(undefined);
    setView(next); localStorage.setItem(storage, next);
  };
  useEffect(() => {
    if (!intent) return;
    setActiveIntent(intent);
    if (intent.view === "changes" || intent.view === "history") setLocalMounted(true);
    setView(intent.view);
    localStorage.setItem(storage, intent.view);
  }, [intent, storage]);
  const tabs = <WorkspaceTabs<View> id={tabsId} label={t("github.views")} value={view} onChange={chooseView} items={[
    { id: "changes", icon: "changes", label: t("github.changes") },
    { id: "history", icon: "history", label: t("github.history") },
    { id: "issue", icon: "alert-c", label: gitlab && zh ? "议题" : "Issues" },
    { id: "pr", icon: "branch", label: gitlab ? (zh ? "合并请求" : "Merge requests") : "PR" },
    ...(gitlab && repositories.length ? [{ id: "ci" as const, icon: "check" as const, label: zh ? "流水线" : "Pipelines" }] : []),
  ]} />;
  return <div className={`git-workbench${wide ? " is-wide" : ""}`} ref={rootRef}>
    <div className="git-workbench-heading"><span className="ellipsis">{workspaceName ?? "Git"}</span>{wide ? tabs : null}
      {repositories.length ? <AppSelect aria-label={zh ? "协作平台" : "Collaboration provider"} value={provider} onChange={event => {
        const next = event.target.value as ForgeProvider;
        setChosenProvider(next);
        if (next === "github" && view === "ci") chooseView("pr");
      }}><option value="github">GitHub</option><option value="gitlab">GitLab</option></AppSelect> : null}
      {worktrees}</div>
    {wide ? null : <div className="git-view-tabs">{tabs}</div>}
    <div className="git-view-body" role="tabpanel" id={`${tabsId}-${view}-panel`} aria-labelledby={`${tabsId}-${view}`}>
      {localMounted ? <div className="git-local-view" hidden={!local}>{preview ? <PreviewGitPanel view={view === "history" ? "history" : "changes"} {...(activeIntent?.view === "changes" && activeIntent.path ? { focusPath: activeIntent.path, focusKey: activeIntent.key } : {})} /> : <GitStatusPanel client={client} visible={visible && local} {...(workspaceId ? { workspaceId } : {})} {...(activeIntent?.view === "changes" && activeIntent.path ? { focusPath: activeIntent.path, focusKey: activeIntent.key, ...(activeIntent.target ? { focusTarget: activeIntent.target } : {}) } : {})} view={view === "history" ? "history" : "changes"} />}</div> : null}
      {view === "ci" && gitlab && repositories.length ? <GitLabPipelines client={client} workspaceId={workspaceId} repositories={repositories} />
        : !local ? <GitHubPanel client={client} {...(workspaceId ? { workspaceId } : {})} kind={view === "issue" ? "issue" : "pr"} provider={provider} visible={visible} {...(activeIntent?.view === view ? { intent: activeIntent } : {})} onReference={onReference} /> : null}
    </div>
  </div>;
}
