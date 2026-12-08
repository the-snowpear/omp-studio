import { useEffect, useState, type CSSProperties } from "react";
import type { QueryResult, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_GITLAB_PIPELINES } from "../preview/githubPreview";
import { Icon } from "../icons";
import { AppSelect } from "../AppSelect";
import { ForgeChecks, ForgeCollection, ForgeStatusPill, forgeTone, forgeToneIcon, useForgeStatus } from "./ForgeCollection";
import type { ForgePipeline, ForgeRepository } from "./forgeTypes";
import { useOptionalGitWorkspace } from "./GitWorkspaceContext";

export function GitLabPipelines({ client, workspaceId, repositories }: { client: StudioClient; workspaceId: WorkspaceId | undefined; repositories: readonly ForgeRepository[] }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const status = useForgeStatus();
  const shared = useOptionalGitWorkspace();
  const [lastRemote, setRemote] = useState("");
  const [revision, setRevision] = useState(0);
  const repo = repositories.find(row => row.remote === (shared?.remote || lastRemote))
    ?? repositories.find(row => row.remote === "origin") ?? repositories[0];
  const remote = repo?.remote;
  const [list, setList] = useState<readonly ForgePipeline[]>();
  const [selected, setSelected] = useState<ForgePipeline>();
  const [detail, setDetail] = useState<QueryResult<"gitlab.pipeline.get">>();
  const [error, setError] = useState<"missing" | "auth" | "load">();
  const [detailError, setDetailError] = useState(false);

  useEffect(() => { setSelected(undefined); }, [remote]);
  useEffect(() => {
    if (preview) { setError(undefined); setList(PREVIEW_GITLAB_PIPELINES); return; }
    if (!workspaceId || !remote) return;
    let live = true;
    const input = { workspaceId, remote };
    setList(undefined);
    setError(undefined);
    void client.query("gitlab.auth.get", input).then(async auth => {
      if (!live) return;
      if (!auth.authenticated) { setError(auth.available ? "auth" : "missing"); return; }
      const result = await client.query("gitlab.pipelines.list", input);
      if (live) setList(result.pipelines);
    }).catch(() => { if (live) setError("load"); });
    return () => { live = false; };
  }, [client, workspaceId, remote, preview, revision, shared?.githubRevision]);
  useEffect(() => {
    setDetail(undefined);
    setDetailError(false);
    if (!selected) return;
    if (preview) {
      setDetail({ pipeline: selected, checks: [
        { name: "typecheck", state: "success", bucket: "pass" },
        { name: "renderer", state: selected.status, bucket: selected.status === "failed" ? "fail" : "pass" },
      ] });
      return;
    }
    if (!workspaceId || !remote) return;
    let live = true;
    void client.query("gitlab.pipeline.get", { workspaceId, remote, id: selected.id }).then(result => {
      if (live) setDetail(result);
    }).catch(() => { if (live) setDetailError(true); });
    return () => { live = false; };
  }, [client, workspaceId, remote, selected, preview, revision, shared?.githubRevision]);

  const pipelineTitle = zh ? "流水线" : "Pipelines";
  const date = (value: string) => new Date(value).toLocaleDateString(zh ? "zh-CN" : "en-US");
  return <div className="github-panel">
    <div className="gh-repository-row">
      <Icon name="link" extra="sm" />
      {repo ? <AppSelect aria-label={t("github.remote")} value={remote} onChange={event => {
        setRemote(event.target.value);
        shared?.setRemote(event.target.value);
      }}>{repositories.map(row => <option value={row.remote} key={row.remote}>{row.ownerRepo} · {row.remote}</option>)}</AppSelect> : null}
      {preview && marks ? <span className="chip gray xs">{t("github.demo")}</span> : null}
      <button type="button" className="icon-btn small" aria-label={t("github.refresh")} onClick={() => setRevision(value => value + 1)}><Icon name="refresh" extra="sm" /></button>
    </div>
    <ForgeCollection selected={!!selected} list={<>
      <div className="gh-list-caption">{pipelineTitle}{list ? <span className="gh-count">{list.length}</span> : null}</div>
      {error ? <div className="gh-error" role="alert">{error === "missing" ? (zh ? "GitLab CLI（glab）不可用。" : "GitLab CLI (glab) is unavailable.")
        : error === "auth" ? (zh ? "请通过 glab 登录此 GitLab 实例。" : "Sign in to this GitLab instance with glab.") : t("github.failed")}</div> : null}
      {!list && !error ? <div className="gh-empty" role="status">{t("github.loading")}</div> : null}
      {list?.length === 0 ? <div className="gh-empty">{t("github.empty")}</div> : null}
      {list?.map((row, index) => {
        const tone = forgeTone(row.status);
        return <div key={row.id} className={selected?.id === row.id ? "gh-item selected" : "gh-item"} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
          <button type="button" className="gh-item-main" aria-current={selected?.id === row.id ? "true" : undefined} onClick={() => setSelected(row)}>
            <span className="gh-state-badge gh-tone" data-tone={tone} title={status(row.status)}><Icon name={forgeToneIcon(tone)} extra="sm" /></span>
            <span className="gh-item-body">
              <strong className="gh-item-title">#{row.id} · {row.ref}</strong>
              <span className="gh-item-meta"><span>{status(row.status)}</span><span className="gh-item-number">{row.sha.slice(0, 8)}</span>{row.updatedAt ? <span>{date(row.updatedAt)}</span> : null}</span>
            </span>
          </button>
        </div>;
      })}
    </>} detail={selected ? <>
      <div className="gh-detail-actions"><button type="button" className="icon-btn small gh-back" aria-label={t("github.back")} onClick={() => setSelected(undefined)}><Icon name="chevron-l" /></button></div>
      <header className="gh-detail-heading">
        <div className="gh-detail-kicker">
          <ForgeStatusPill status={(detail?.pipeline ?? selected).status} />
          <span className="gh-detail-number">{zh ? "流水线" : "Pipeline"} #{selected.id}</span>
        </div>
        <h3 className="gh-pipeline-ref"><Icon name="branch" />{selected.ref}</h3>
        <p className="gh-detail-byline">
          <code className="gh-ref"><Icon name="commit" extra="xs" />{selected.sha.slice(0, 8)}</code>
          {selected.updatedAt ? <span>{date(selected.updatedAt)}</span> : null}
        </p>
        {selected.url ? <a className="btn small outline gh-forge-link" href={selected.url} rel="noreferrer" target="_blank"><Icon name="external" extra="sm" />{zh ? "在 GitLab 中打开" : "Open on GitLab"}</a> : null}
      </header>
      <div className="gh-detail-body">
        {detail ? <ForgeChecks checks={detail.checks} /> : detailError ? <p className="gh-error" role="alert">{t("github.failed")}</p> : <p className="gh-quiet" role="status">{t("github.loading")}</p>}
      </div>
    </> : <div className="gh-empty gh-empty-hint"><span className="gh-empty-icon"><Icon name="pulse" /></span><p>{zh ? "选择一条流水线查看任务。" : "Select a pipeline to see its jobs."}</p></div>} />
  </div>;
}
