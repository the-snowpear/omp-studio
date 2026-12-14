import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ForgeAuthReadModel, ForgeComment, ForgeFile, ForgeFileDiff, ForgeItem, ForgeItemDetail, ForgeItemKind, ForgeItemPage, ForgeListInput, ForgeRepository, GitHubOperation, GitHubReference, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { Icon } from "../icons";
import { MarkdownText } from "../conversation/markdown";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { createPreviewGithubSource, createPreviewGitLabSource } from "../preview/githubPreview";
import { githubSource, gitlabSource, type GitHubSource } from "./githubSource";
import { ForgeAvatar, ForgeChecks, ForgeCollection, ForgeLabels, ForgeStatusPill, forgeItemLook } from "./ForgeCollection";
import type { ForgeProvider } from "./forgeTypes";
import { useOptionalGitWorkspace } from "./GitWorkspaceContext";
import type { GitOpenIntent } from "./GitWorkbench";

export function GitHubPanel({ client, workspaceId, kind, onReference, visible = true, intent, provider = "github" }: {
  client: StudioClient; workspaceId?: WorkspaceId; kind: ForgeItemKind; visible?: boolean; intent?: GitOpenIntent; provider?: ForgeProvider; onReference: (reference: GitHubReference) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const language = useRef(zh);
  language.current = zh;
  const gitlab = provider === "gitlab";
  const { preview, marks } = usePreviewMode();
  const source = useMemo(() => gitlab ? (preview ? createPreviewGitLabSource(() => language.current) : gitlabSource(client))
    : (preview ? createPreviewGithubSource(() => language.current) : githubSource(client)), [preview, client, gitlab]);
  const target = preview ? "preview-git" as WorkspaceId : workspaceId;
  const [repositoriesState, setRepositoriesState] = useState<{ source: GitHubSource; target: WorkspaceId; repositories: readonly ForgeRepository[] }>();
  const repositories = target !== undefined && repositoriesState?.source === source && repositoriesState.target === target ? repositoriesState.repositories : undefined;
  const shared = useOptionalGitWorkspace();
  const githubRevision = preview ? 0 : shared?.githubRevision ?? 0;
  const [localRemote, setLocalRemote] = useState("");
  const remote = shared?.remote ?? localRemote;
  const setRemote = shared?.setRemote ?? setLocalRemote;
  const authOwner = useRef({ source, target, remote });
  const authGeneration = useRef(0);
  if (authOwner.current.source !== source || authOwner.current.target !== target || authOwner.current.remote !== remote) { authOwner.current = { source, target, remote }; authGeneration.current++; }
  const [pendingRemote, setPendingRemote] = useState(intent?.remote);
  const [detailIntent, setDetailIntent] = useState(intent);
  const [authState, setAuthState] = useState<{ source: GitHubSource; target: WorkspaceId; remote: string; auth: ForgeAuthReadModel }>();
  const auth = target !== undefined && authState?.source === source && authState.target === target && authState.remote === remote ? authState.auth : undefined;
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [loginBusy, setLoginBusy] = useState(false);
  useEffect(() => { setLoginBusy(false); setError(""); return () => { authGeneration.current++; }; }, [source, remote, target]);
  const repository = repositories?.find(repo => repo.remote === remote);
  useEffect(() => {
    if (!visible || !target) return;
    const requestedTarget = target;
    let current = true;
    setError("");
    void source.query("github.repositories.list", { workspaceId: requestedTarget }).then(result => {
      if (!current) return;
      setRepositoriesState({ source, target: requestedTarget, repositories: result.repositories });
      setRemote(prior => result.repositories.some(repo => repo.remote === prior) ? prior : (result.repositories.find(repo => repo.remote === "origin") ?? result.repositories[0])?.remote ?? "");
    }, cause => { if (current) setError(hostErrorMessage(cause, t("forge.failed"))); });
    return () => { current = false; };
  }, [source, target, refresh, githubRevision, visible, setRemote]);
  useEffect(() => { setPendingRemote(intent?.remote); setDetailIntent(intent); }, [intent?.key]);
  useEffect(() => {
    if (!pendingRemote || !repositories) return;
    if (repositories.some(repo => repo.remote === pendingRemote)) setRemote(pendingRemote);
    else setDetailIntent(undefined);
    setPendingRemote(undefined);
  }, [pendingRemote, repositories, setRemote]);
  useEffect(() => {
    if (!target || !remote || !visible) return;
    const requestedTarget = target;
    const requestedRemote = remote;
    let current = true;
    setError("");
    void source.query("github.auth.get", { workspaceId: requestedTarget, remote: requestedRemote }).then(value => {
      if (current) setAuthState({ source, target: requestedTarget, remote: requestedRemote, auth: value });
    }, cause => { if (current) setError(hostErrorMessage(cause, t("forge.failed"))); });
    return () => { current = false; };
  }, [source, target, remote, refresh, githubRevision, visible, preview && gitlab ? resolvedLanguage : ""]);
  const login = async () => {
    const generation = authGeneration.current;
    const currentRemote = remote;
    const currentTarget = target;
    setLoginBusy(true);
    try {
      const operation: GitHubOperation = { kind: "auth.login", host: repository?.host ?? "github.com" };
      if (!preview && shared) {
        const result = await shared.executeGithub(operation, currentRemote);
        if (!result.completed && "error" in result && authGeneration.current === generation) setError(hostErrorMessage(result.error, t("forge.failed")));
      } else {
        if (!preview) {
          const handle = await client.command("github.execute", {
            ...(currentTarget ? { workspaceId: currentTarget } : {}),
            ...(currentRemote ? { remote: currentRemote } : {}),
            operation,
          });
          await waitReceipt(client, handle.requestId);
        }
        if (authGeneration.current === generation) setRefresh(value => value + 1);
      }
    } catch (cause) { if (authGeneration.current === generation) setError(hostErrorMessage(cause, t("forge.failed"))); }
    finally { if (authGeneration.current === generation) setLoginBusy(false); }
  };
  if (!target) return <div className="gh-empty">{t("github.chooseProject")}</div>;
  return <div className="github-panel">
    <div className="gh-repository-row">
      <Icon name="link" extra="sm" />
      {repositories?.length ? <AppSelect aria-label={t("github.remote")} value={remote} onChange={event => { setDetailIntent(undefined); setRemote(event.target.value); }}>
        {repositories.map(repo => <option value={repo.remote} key={repo.remote}>{repo.ownerRepo} · {repo.remote}</option>)}
      </AppSelect> : <span className="muted">{gitlab ? "GitLab" : "GitHub"}</span>}
      {preview && marks ? <span className="chip gray xs">{t("github.demo")}</span> : null}
      <button type="button" className="icon-btn small" aria-label={t("github.refresh")} onClick={() => setRefresh(value => value + 1)}><Icon name="refresh" extra="sm" /></button>
    </div>
    {error ? <div role="alert" className="gh-error">{error}<button className="btn small outline" onClick={() => setRefresh(value => value + 1)}>{t("github.retry")}</button></div> : null}
    {!repositories && !error ? <div className="gh-empty" role="status">{t("github.loading")}</div> : repositories?.length === 0 ? <div className="gh-empty">{gitlab ? (zh ? "未找到 GitLab 远端" : "No GitLab remote found") : t("github.noRemote")}</div> : !auth && !error ? <div className="gh-empty" role="status">{t("github.loading")}</div> : auth && !auth.authenticated ? <div className="gh-empty">
      {gitlab ? <p>{auth.available ? (zh ? "请通过 glab 登录此 GitLab 实例。" : "Sign in to this GitLab instance with glab.") : (zh ? "GitLab CLI（glab）不可用。" : "GitLab CLI (glab) is unavailable.")}</p> : <>
      <p>{auth.available ? t("github.signInNeeded") : t("github.cliMissing")}</p><p className="muted">{auth.unavailableReason}</p>
      {auth.available ? <button className="btn small primary" disabled={loginBusy || (!preview && shared?.busy)} onClick={() => void login()}>{t("github.signIn")}</button> : <a href="https://cli.github.com/" target="_blank" rel="noreferrer">{t("github.getCli")}</a>}
      </>}
    </div> : repository && auth?.authenticated && (!pendingRemote || remote === pendingRemote) ? <GitHubCollection key={`${target}:${repository.host}:${repository.ownerRepo}:${repository.remote}:${kind}`} source={source} client={client} workspaceId={target} repository={repository} provider={provider} kind={kind} preview={preview} refresh={refresh} {...(detailIntent ? { intent: detailIntent } : {})} onReference={onReference} /> : null}
  </div>;
}

function GitHubCollection({ source, client, workspaceId, repository, kind, provider, preview, refresh, onReference, intent }: {
  source: GitHubSource; client: StudioClient; workspaceId: WorkspaceId; repository: ForgeRepository; kind: ForgeItemKind; provider: ForgeProvider; preview: boolean; refresh: number; intent?: GitOpenIntent; onReference: (reference: GitHubReference) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const gitlab = provider === "gitlab";
  const openOnForge = gitlab ? (zh ? "在 GitLab 中打开" : "Open on GitLab") : t("github.openGithub");
  const { marks } = usePreviewMode();
  const shared = useOptionalGitWorkspace();
  const githubRevision = preview ? 0 : shared?.githubRevision ?? 0;
  const [filter, setFilter] = useState<Pick<ForgeListInput, "search" | "label" | "state" | "assignedToMe" | "reviewRequested">>({ state: "open", ...(intent?.search ? { search: intent.search } : {}) });
  const [search, setSearch] = useState(intent?.search ?? "");
  const [label, setLabel] = useState("");
  const [page, setPage] = useState<ForgeItemPage>();
  const [listBusy, setListBusy] = useState(false);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [selected, setSelected] = useState<number | undefined>(intent?.number);
  const [detail, setDetail] = useState<ForgeItemDetail>();
  const [comments, setComments] = useState<readonly ForgeComment[]>([]);
  const [commentPage, setCommentPage] = useState<number>();
  const [detailBusy, setDetailBusy] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [files, setFiles] = useState<readonly ForgeFile[]>();
  const [filePage, setFilePage] = useState<number>();
  const [diffs, setDiffs] = useState<Record<string, ForgeFileDiff>>({});
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [included, setIncluded] = useState<ReadonlySet<string>>(new Set());
  const [detailTab, setDetailTab] = useState("description");
  const [addingNumbers, setAddingNumbers] = useState<ReadonlySet<number>>(new Set());
  const [loadingDiffPaths, setLoadingDiffPaths] = useState<ReadonlySet<string>>(new Set());
  const [filesLoading, setFilesLoading] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [operationBusy, setOperationBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [mergePending, setMergePending] = useState(false);
  const alive = useRef(true);
  const scopeVersion = useRef(0);
  const listVersion = useRef(0);
  const detailVersion = useRef(0);
  const detailHeadRef = useRef<string | undefined>(undefined);
  const selectionVersion = useRef(0);
  const target = { workspaceId, remote: repository.remote };
  useEffect(() => { alive.current = true; return () => { alive.current = false; scopeVersion.current++; }; }, []);
  useEffect(() => () => { scopeVersion.current++; }, [source, workspaceId, repository.remote, kind]);
  useEffect(() => {
    if (!intent) return;
    setSelected(intent.number);
    setSearch(intent.search ?? "");
    setFilter({ state: "open", ...(intent.search ? { search: intent.search } : {}) });
  }, [intent?.key]);
  const errorText = (cause: unknown) => hostErrorMessage(cause, t("forge.failed")).includes("PR_HEAD_CHANGED") ? t("github.headChanged") : hostErrorMessage(cause, t("forge.failed"));

  useEffect(() => {
    const version = ++listVersion.current;
    setListBusy(true); setPage(undefined); setError("");
    void source.query("github.items.list", { ...target, kind, ...filter }).then(value => {
      if (alive.current && version === listVersion.current) setPage(value);
    }, cause => { if (alive.current && version === listVersion.current) setError(errorText(cause)); }).finally(() => {
      if (alive.current && version === listVersion.current) setListBusy(false);
    });
    return () => { listVersion.current++; };
  }, [source, workspaceId, repository.remote, kind, filter, revision, refresh, githubRevision, preview ? resolvedLanguage : ""]);

  useEffect(() => {
    detailHeadRef.current = undefined;
    setDetail(undefined); setComments([]); setCommentPage(undefined); setFiles(undefined); setDiffs({}); setOpened(new Set()); setIncluded(new Set()); setLoadingDiffPaths(new Set()); setDetailError(""); setDetailTab("description"); setMergePending(false); setOperationBusy(false);
    return () => { selectionVersion.current++; };
  }, [source, workspaceId, repository.remote, kind, selected]);
  useEffect(() => {
    const version = ++detailVersion.current;
    setLoadingDiffPaths(new Set()); setFilesLoading(false); setCommentsLoading(false);
    if (selected === undefined) { setDetailBusy(false); return; }
    setDetailBusy(true);
    const input = { ...target, kind, number: selected };
    void Promise.all([source.query("github.items.get", input), source.query("github.discussion.list", input)]).then(([value, discussion]) => {
      if (!alive.current || version !== detailVersion.current) return;
      if (detailHeadRef.current !== value.item.headOid) {
        detailHeadRef.current = value.item.headOid;
        setFiles(undefined); setFilePage(undefined); setDiffs({}); setOpened(new Set()); setIncluded(new Set()); setMergePending(false);
      }
      setDetail(value); setComments(discussion.comments); setCommentPage(discussion.nextPage); setDetailError("");
      if (value.item.state !== "open" || value.item.draft) setMergePending(false);
    }, cause => { if (alive.current && version === detailVersion.current) setDetailError(errorText(cause)); }).finally(() => {
      if (alive.current && version === detailVersion.current) setDetailBusy(false);
    });
    return () => { detailVersion.current++; };
  }, [source, workspaceId, repository.remote, kind, selected, revision, refresh, githubRevision, preview ? resolvedLanguage : ""]);

  const add = async (row: ForgeItem) => {
    if (addingNumbers.has(row.number)) return;
    const version = scopeVersion.current;
    const current = detail?.item.number === row.number;
    const capturedDiffs = current ? [...included].flatMap(path => diffs[path] ? [diffs[path]!] : []) : [];
    const capturedDetail = current ? detail : undefined;
    const capturedComments = current ? comments : undefined;
    setAddingNumbers(prior => new Set(prior).add(row.number));
    setNotice("");
    try {
      const [value, discussion] = capturedDetail && capturedComments ? [capturedDetail, { comments: capturedComments }] : await Promise.all([
        source.query("github.items.get", { ...target, kind, number: row.number }), source.query("github.discussion.list", { ...target, kind, number: row.number }),
      ]);
      if (!alive.current || version !== scopeVersion.current) return;
      onReference({ repository: value.repository, item: value.item, comments: discussion.comments, checks: value.checks, capturedAt: new Date().toISOString(), diffs: capturedDiffs });
      setNotice(t("github.added"));
    } catch (cause) { if (alive.current && version === scopeVersion.current) setNotice(errorText(cause)); }
    finally {
      if (alive.current) {
        setAddingNumbers(prior => { const next = new Set(prior); next.delete(row.number); return next; });
      }
    }
  };

  const moreItems = async () => {
    if (!page?.nextCursor) return;
    const version = listVersion.current;
    setListBusy(true);
    try {
      const next = await source.query("github.items.list", { ...target, kind, ...filter, cursor: page.nextCursor });
      if (alive.current && version === listVersion.current) setPage(prior => ({ ...next, items: [...(prior?.items ?? []), ...next.items.filter(row => !prior?.items.some(item => item.number === row.number))] }));
    } catch (cause) { if (alive.current && version === listVersion.current) setError(errorText(cause)); }
    finally { if (alive.current && version === listVersion.current) setListBusy(false); }
  };

  const loadFiles = async (nextPage = 1) => {
    if (!detail?.item.headOid || filesLoading) return;
    const version = detailVersion.current;
    setFilesLoading(true); setDetailError("");
    try {
      const next = await source.query("github.pr.files", { ...target, number: detail.item.number, headOid: detail.item.headOid, page: nextPage });
      if (alive.current && version === detailVersion.current) { setFiles(prior => nextPage === 1 ? next.files : [...(prior ?? []), ...next.files]); setFilePage(next.nextPage); }
    } catch (cause) { if (alive.current && version === detailVersion.current) setDetailError(errorText(cause)); }
    finally { if (alive.current && version === detailVersion.current) setFilesLoading(false); }
  };
  useEffect(() => {
    if (detailTab === "files" && files === undefined && !filesLoading && !detailBusy) void loadFiles();
  }, [detailTab, files, detailBusy, detail?.item.headOid]);
  const toggleFile = async (path: string) => {
    setOpened(prior => { const next = new Set(prior); next.has(path) ? next.delete(path) : next.add(path); return next; });
    if (diffs[path] || loadingDiffPaths.has(path) || !detail?.item.headOid) return;
    const version = detailVersion.current;
    setLoadingDiffPaths(prior => new Set(prior).add(path));
    setDetailError("");
    try {
      const value = await source.query("github.pr.diff", { ...target, number: detail.item.number, headOid: detail.item.headOid, path });
      if (alive.current && version === detailVersion.current) setDiffs(prior => ({ ...prior, [path]: value }));
    } catch (cause) { if (alive.current && version === detailVersion.current) setDetailError(errorText(cause)); }
    finally {
      if (alive.current && version === detailVersion.current) {
        setLoadingDiffPaths(prior => { const next = new Set(prior); next.delete(path); return next; });
      }
    }
  };
  const moreComments = async () => {
    if (!detail || !commentPage || commentsLoading) return;
    const version = detailVersion.current;
    setCommentsLoading(true);
    try {
      const next = await source.query("github.discussion.list", { ...target, kind, number: detail.item.number, page: commentPage });
      if (alive.current && version === detailVersion.current) { setComments(prior => [...prior, ...next.comments.filter(row => !prior.some(old => old.id === row.id))].sort((a, b) => a.createdAt.localeCompare(b.createdAt))); setCommentPage(next.nextPage); }
    } catch (cause) { if (alive.current && version === detailVersion.current) setDetailError(errorText(cause)); }
    finally { if (alive.current && version === detailVersion.current) setCommentsLoading(false); }
  };
  const execute = async (operation: GitHubOperation) => {
    const version = selectionVersion.current;
    const current = () => alive.current && version === selectionVersion.current;
    setOperationBusy(true);
    try {
      if (preview) {
        if (operation.kind === "pr.ready") setDetail(prior => prior ? { ...prior, item: { ...prior.item, draft: false } } : prior);
        if (operation.kind === "pr.merge") { setDetail(prior => prior ? { ...prior, item: { ...prior.item, state: "merged" } } : prior); setMergePending(false); }
        if (operation.kind === "pr.ready" || operation.kind === "pr.merge") setPage(prior => prior ? { ...prior, items: prior.items.map(row => row.number === operation.number ? { ...row, ...(operation.kind === "pr.ready" ? { draft: false } : { state: "merged" as const }) } : row) } : prior);
        if (marks) setNotice(t("github.previewAction"));
      } else if (shared) {
        const result = await shared.executeGithub(operation, repository.remote);
        if (!result.completed && "error" in result && current()) setDetailError(errorText(result.error));
      } else {
        const handle = await client.command("github.execute", { ...target, operation });
        await waitReceipt(client, handle.requestId);
        if (current()) setRevision(value => value + 1);
      }
    } catch (cause) { if (current()) setDetailError(errorText(cause)); }
    finally { if (current()) setOperationBusy(false); }
  };
  const actionBusy = operationBusy || (!preview && shared?.busy === true);
  const date = (value: string) => value ? new Date(value).toLocaleDateString(resolvedLanguage === "zh" ? "zh-CN" : "en-US") : "";
  const rowState = (row: ForgeItem) => row.draft ? t("github.draft") : t(`github.${row.state}`);
  const numberPrefix = gitlab && kind === "pr" ? "!" : "#";
  return <>
    <form className={`gh-filters${selected === undefined ? "" : " has-selection"}`} onSubmit={event => { event.preventDefault(); setFilter(prior => ({ ...prior, search, label })); }}>
      <div className="gh-search"><input aria-label={t("github.search")} placeholder={t("github.search")} value={search} onChange={event => setSearch(event.target.value)} /><button className="icon-btn small" aria-label={t("github.search")} type="submit"><Icon name="search" extra="sm" /></button></div>
      <div className="gh-filter-row"><AppSelect aria-label={t("github.state")} value={filter.state} onChange={event => setFilter(prior => ({ ...prior, state: event.target.value as NonNullable<ForgeListInput["state"]> }))}>
        {["open", "closed", ...(kind === "pr" ? ["merged"] : []), "all"].map(state => <option key={state} value={state}>{t(`github.${state}`)}</option>)}
      </AppSelect><input aria-label={t("github.label")} placeholder={t("github.label")} value={label} onChange={event => setLabel(event.target.value)} onBlur={() => setFilter(prior => ({ ...prior, label }))} />
      <label><input type="checkbox" checked={filter.assignedToMe ?? false} onChange={event => setFilter(prior => ({ ...prior, assignedToMe: event.target.checked }))} />{t("github.assigned")}</label>
      {kind === "pr" ? <label><input type="checkbox" checked={filter.reviewRequested ?? false} onChange={event => setFilter(prior => ({ ...prior, reviewRequested: event.target.checked }))} />{t("github.reviewRequested")}</label> : null}</div>
    </form>
    {notice ? <div className="gh-notice" role="status">{notice}</div> : null}
    <ForgeCollection selected={selected !== undefined} list={<>
        <div className="gh-list-caption">{kind === "issue" ? (gitlab && zh ? "议题" : "Issues") : gitlab ? (zh ? "合并请求" : "Merge requests") : "PR"} <span className="gh-count">{page?.totalCount ?? "—"}</span><span className="spacer" /><span className="gh-sort"><Icon name="arrow-d" extra="xs" />{t("github.updated")}</span></div>
        {error ? <div className="gh-error" role="alert">{error}<button className="btn small outline" onClick={() => setRevision(value => value + 1)}>{t("github.retry")}</button></div> : null}
        {listBusy && !page ? <div className="gh-empty" role="status">{t("github.loading")}</div> : page?.items.length === 0 ? <div className="gh-empty">{t("github.empty")}</div> : null}
        {page?.items.map((row, index) => {
          const look = forgeItemLook(kind, row);
          return <div key={row.number} className={`gh-item${selected === row.number ? " selected" : ""}`} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
            <button type="button" className="gh-item-main" onClick={() => setSelected(row.number)} aria-current={selected === row.number ? "true" : undefined}>
              <span className="gh-state-badge gh-tone" data-tone={look.tone} title={rowState(row)}><Icon name={look.icon} extra="sm" /></span>
              <span className="gh-item-body">
                <strong className="gh-item-title">{row.title}</strong>
                <span className="gh-item-meta"><span className="gh-item-number">{numberPrefix}{row.number}</span><span>{rowState(row)}</span><span>{row.author}</span><span>{date(row.updatedAt)}</span><span className="gh-item-comments"><Icon name="message" extra="xs" />{row.commentCount}<span className="sr-only"> {t("github.comments")}</span></span></span>
                <ForgeLabels labels={row.labels} />
                {kind === "pr" && (row.checkState || row.reviewDecision) ? <span className="gh-item-signals"><ForgeStatusPill status={row.checkState} prefix="CI" /><ForgeStatusPill status={row.reviewDecision} /></span> : null}
              </span>
            </button>
            {gitlab ? null : <button type="button" className="icon-btn small gh-add" disabled={addingNumbers.has(row.number)} title={t("github.add")} aria-label={`${t("github.add")} #${row.number}`} onClick={() => void add(row)}><Icon name="at" extra="sm" /></button>}
          </div>;
        })}
        {page?.nextCursor ? <button className="btn small outline gh-load-more" disabled={listBusy} onClick={() => void moreItems()}>{t("github.more")}</button> : null}
      </>} detail={<>
        {selected === undefined ? <div className="gh-empty gh-empty-hint"><span className="gh-empty-icon"><Icon name={kind === "pr" ? "pull-request" : "issue"} /></span><p>{t("github.selectItem")}</p></div> : <>
          <div className="gh-detail-actions"><button type="button" className="icon-btn small gh-back" aria-label={t("github.back")} title={t("github.back")} onClick={() => setSelected(undefined)}><Icon name="chevron-l" /></button><span className="spacer" />
            <button className="icon-btn small" aria-label={t("github.refresh")} onClick={() => setRevision(value => value + 1)}><Icon name="refresh" extra="sm" /></button>
            {detail ? <><a href={detail.item.url} target="_blank" rel="noreferrer" className="icon-btn small" aria-label={openOnForge} title={openOnForge}><Icon name={gitlab ? "link" : "github"} /></a>{gitlab ? null : <button type="button" className="icon-btn small gh-reference-action" aria-label={t("github.add")} title={t("github.add")} disabled={addingNumbers.has(detail.item.number)} onClick={() => void add(detail.item)}><Icon name="at" /></button>}</> : null}
          </div>
          {detailError ? <div className="gh-error" role="alert">{detailError}<button className="btn small outline" onClick={() => setRevision(value => value + 1)}>{t("github.refresh")}</button></div> : null}
          {detailBusy ? <div className="gh-empty" role="status">{t("github.loading")}</div> : detail ? <>
            <header className="gh-detail-heading">
              <div className="gh-detail-kicker">
                <span className="gh-state-pill gh-tone" data-tone={forgeItemLook(kind, detail.item).tone}><Icon name={forgeItemLook(kind, detail.item).icon} extra="sm" />{rowState(detail.item)}</span>
                <span className="gh-detail-number">{numberPrefix}{detail.item.number}</span>
              </div>
              <h3>{detail.item.title}</h3>
              <p className="gh-detail-byline"><ForgeAvatar name={detail.item.author} /><strong>{detail.item.author}</strong><span>{date(detail.item.updatedAt)}</span></p>
              {kind === "pr" ? <>
                {detail.item.headBranch || detail.item.baseBranch ? <p className="gh-branches"><code className="gh-ref"><Icon name="branch" extra="xs" />{detail.item.headBranch}</code><Icon name="arrow-r" extra="xs" /><code className="gh-ref">{detail.item.baseBranch}</code></p> : null}
                {gitlab ? (detail.item.reviewDecision ? <p className="gh-detail-stats"><ForgeStatusPill status={detail.item.reviewDecision} /></p> : null) : <>
                <p className="gh-detail-stats"><span className="gh-stat"><Icon name="file" extra="xs" />{detail.item.changedFiles} {t("github.files")}</span><span className="gh-stat gh-diffstat"><b className="add">+{detail.item.additions}</b><b className="del">−{detail.item.deletions}</b></span><ForgeStatusPill status={detail.item.reviewDecision} /></p>
                <div className="gh-pr-actions"><button className="btn small outline" disabled={actionBusy} onClick={() => void execute({ kind: "pr.checkout", number: detail.item.number })}>{t("github.checkout")}</button>{detail.item.draft ? <button className="btn small outline" disabled={actionBusy} onClick={() => void execute({ kind: "pr.ready", number: detail.item.number })}>{t("github.ready")}</button> : null}{detail.item.state === "open" && !detail.item.draft ? <button className="btn small outline" disabled={actionBusy || !detail.item.headOid} onClick={() => setMergePending(true)}>{t("github.merge")}</button> : null}</div>
                {mergePending ? <div className="gh-merge-confirm"><p>{t("github.confirmMerge")}</p><button className="btn small primary" disabled={actionBusy} onClick={() => void execute({ kind: "pr.merge", number: detail.item.number, method: "squash", expectedHeadOid: detail.item.headOid! })}>{t("github.merge")}</button><button className="btn small outline" onClick={() => setMergePending(false)}>{t("common.cancel")}</button></div> : null}
                </>}
              </> : null}
            </header>
            <div className="gh-detail-tabs" role="tablist" aria-label={t("github.detail")}>
              {["description", "discussion", ...(kind === "pr" ? ["checks", "files"] : [])].map(tab => <button type="button" role="tab" aria-selected={detailTab === tab} key={tab} onClick={() => { setDetailTab(tab); if (tab === "files" && files === undefined && !filesLoading) void loadFiles(); }}>{t(`github.${tab}`)}{tab === "discussion" ? ` (${comments.length})` : ""}</button>)}
            </div>
            <div className="gh-detail-body" role="tabpanel" key={detailTab}>
              {detailTab === "description" ? <MarkdownText preset="forge-content" text={detail.item.body || t("github.noDescription")} /> : null}
              {detailTab === "discussion" ? <><p className="gh-quiet">{t(gitlab ? "forge.loadedComments" : "github.loadedComments", { count: comments.length })}</p>{comments.map(comment => <article className="gh-comment" key={comment.id}><ForgeAvatar name={comment.author} /><div className="gh-comment-main"><div className="gh-comment-head"><strong>{comment.author}</strong><span>{date(comment.createdAt)}</span><ForgeStatusPill status={comment.state} /><a href={comment.url} target="_blank" rel="noreferrer" aria-label={openOnForge}><Icon name="link" extra="sm" /></a></div>{comment.path ? <p className="gh-comment-path"><Icon name="file-code" extra="xs" />{comment.path}{comment.line ? `:${comment.line}` : ""}</p> : null}<MarkdownText preset="forge-content" text={comment.body} /></div></article>)}{commentPage ? <button className="btn small outline" disabled={commentsLoading} onClick={() => void moreComments()}>{t("github.more")}<Icon name="chevron-d" extra="xs" /></button> : null}</> : null}
              {detailTab === "checks" ? <ForgeChecks checks={detail.checks} /> : null}
              {detailTab === "files" ? <><p className="gh-quiet">{t(gitlab ? "forge.diffHint" : "github.diffHint")}</p>{files === undefined && filesLoading ? <p role="status">{t("github.loading")}</p> : null}{files?.map(file => <article className="gh-file" key={file.path}>
                <button className="gh-file-head" disabled={loadingDiffPaths.has(file.path)} aria-expanded={opened.has(file.path)} onClick={() => void toggleFile(file.path)}><Icon name={opened.has(file.path) ? "chevron-d" : "chevron-r"} extra="sm" /><span className="gh-file-path">{file.path}</span><span className="gh-diffstat"><b className="add">+{file.additions}</b><b className="del">−{file.deletions}</b></span></button>
                {opened.has(file.path) ? diffs[file.path] ? <>{diffs[file.path]!.patch ? <>{!gitlab ? <label className="gh-include"><input type="checkbox" checked={included.has(file.path)} onChange={event => setIncluded(prior => { const next = new Set(prior); event.target.checked ? next.add(file.path) : next.delete(file.path); return next; })} />{t("github.includeDiff")}</label> : null}<pre className="gh-patch">{diffs[file.path]!.patch.split("\n").map((line, index) => <div key={index} className={line.startsWith("+") ? "add" : line.startsWith("-") ? "del" : ""}>{line || " "}</div>)}</pre></> : <p className="muted">{diffs[file.path]!.unavailableReason ?? t("forge.noPatch")}</p>}</> : <p role="status">{loadingDiffPaths.has(file.path) ? t("github.loading") : t("github.retryDiff")}</p> : null}
              </article>)}{filePage ? <button className="btn small outline" disabled={filesLoading} onClick={() => void loadFiles(filePage)}>{t("github.more")}</button> : null}</> : null}
            </div>
          </> : null}
        </>}
      </>} />
  </>;
}
