import { ArchiveTranscriptInspector, ArchiveActivityPane, initialArchiveTranscriptPreferences } from "./ArchiveExplorer";
import { AppSelect } from "../AppSelect";
import { useEffect, useRef, useState } from "react";
import type {
  ClientBootstrap,
  StudioClient,
  CommandInput,
} from "@omp-studio/client-contract";
import type {
  ArchiveResultMap,
  NativeArchiveSession,
  NativeArchiveText,
  NativeArchiveDetail,
 NativeArchiveSearchHit,
} from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import {
  previewArchiveSessions,
  previewArchiveTexts,
  previewArchiveDetail,
} from "../preview/archivePreview";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { WorkspaceEmpty, WorkspaceStatus } from "../workspaces/Workspace";
import { Icon } from "../icons";
import type { CSSProperties } from "react";
import "./archive.css";
type View = "sessions" | "recaps" | "prompts" | "activity";
export interface NativeHistoryContext {
  sessionId?: string | undefined;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}
export function NativeArchivePane({
  client,
  context,
  active,
  canOpen,
  onOpen,
}: {
  client?: StudioClient | undefined;
  context?: NativeHistoryContext | undefined;
  active: boolean;
  canOpen(sessionId: string): boolean;
  onOpen(sessionId: string): void;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [view, setView] = useState<View>("sessions"),
    [scope, setScope] = useState<"workspace" | "all">("workspace");
  const [query, setQuery] = useState(""),
    [search, setSearch] = useState(""),
    [refresh, setRefresh] = useState(0);
  const [sessions, setSessions] = useState<Array<NativeArchiveSession & Partial<Pick<NativeArchiveSearchHit, "matches">>>>([]),
    [texts, setTexts] = useState<NativeArchiveText[]>([]);
  const [detail, setDetail] = useState<NativeArchiveDetail>(),
    [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false),
    [detailBusy, setDetailBusy] = useState(false),
    [error, setError] = useState(""),
    [detailError, setDetailError] = useState("");
  const [truncated, setTruncated] = useState(false);
  const [transcriptPreferences, setTranscriptPreferences] = useState(initialArchiveTranscriptPreferences);
  const epoch = useRef(0),
    detailEpoch = useRef(0),
    previousContext = useRef("");
  const kind =
    view === "sessions"
      ? "archive.sessions.list"
      : view === "recaps"
        ? "archive.recaps.list"
        : "archive.prompts.search";
  const cap = (id: string) =>
    context?.capabilities?.capabilities.some(
      (row) => row.id === id && row.grade !== "unavailable",
    ) === true;
  const enabled =
    preview ||
    !!(client && context?.sessionId && context.available && cap(kind));
  const inspectEnabled = preview || cap("archive.session.inspect");
  async function read<K extends keyof ArchiveResultMap>(
    name: K,
    input: CommandInput<K>,
  ): Promise<ArchiveResultMap[K]> {
    const handle = await client!.command(name, input);
    return (
      await waitReceipt<{ result: ArchiveResultMap[K] }>(
        client!,
        handle.requestId,
      )
    ).result;
  }
  useEffect(() => {
    const current = ++epoch.current;
    detailEpoch.current++;
    setBusy(false);
    setDetailBusy(false);
    setError("");
    setDetailError("");
    if (!active || !enabled || view === "activity") return;
    setBusy(true);
    const key = [context?.sessionId, scope, preview].join(":");
    if (previousContext.current !== key) {
      setDetail(undefined);
      setSelected("");
      previousContext.current = key;
    }
    const load = async () => {
      try {
        const args = { sessionId: context?.sessionId ?? "", scope };
        if (preview) {
          setSessions(previewArchiveSessions(zh).filter(row => !search || `${row.title} ${row.recap ?? ""}`.toLowerCase().includes(search.toLowerCase())));
          setTexts(previewArchiveTexts(view, search, zh));
          setTruncated(false);
          return;
        }
        if (view === "sessions") {
          const result = search ? await client!.query("archive.search", { ...args, query: search }) : await read("archive.sessions.list", args);
          if (current !== epoch.current) return;
          setSessions(result.rows);
          setTruncated(result.truncated);
        } else {
          const result =
            view === "recaps"
              ? await read("archive.recaps.list", args)
              : await read("archive.prompts.search", {
                  ...args,
                  query: search,
                });
          if (current !== epoch.current) return;
          setTexts(result.rows);
          setTruncated(result.truncated);
        }
      } catch (cause) {
        if (current === epoch.current)
          setError(
            hostErrorMessage(
              cause,
              zh ? "历史查询失败" : "History query failed",
            ),
          );
      } finally {
        if (current === epoch.current) setBusy(false);
      }
    };
    void load();
    return () => {
      epoch.current++;
      detailEpoch.current++;
    };
  }, [
    client,
    context?.sessionId,
    active,
    enabled,
    view,
    scope,
    search,
    refresh,
    preview,
    zh,
  ]);
  async function inspect(id: string) {
    const current = ++detailEpoch.current;
    setSelected(id);
    setDetail(undefined);
    setDetailError("");
    setDetailBusy(true);
    try {
      const result = preview
        ? previewArchiveDetail(id, zh)
        : await read("archive.session.inspect", {
            sessionId: context!.sessionId!,
            targetSessionId: id,
          });
      if (current === detailEpoch.current) setDetail(result);
    } catch (cause) {
      if (current === detailEpoch.current)
        setDetailError(
          hostErrorMessage(
            cause,
            zh ? "会话详情不可用" : "Session details unavailable",
          ),
        );
    } finally {
      if (current === detailEpoch.current) setDetailBusy(false);
    }
  }
  useEffect(() => { if (selected && active && inspectEnabled) void inspect(selected); }, [zh, preview, context?.sessionId]);
  const stamp = (date: string) =>
    new Date(date).toLocaleString(zh ? "zh-CN" : "en-US");
  const shortStamp = (date: string) =>
    new Date(date).toLocaleString(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const span = (from: string, to: string) => {
    const minutes = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 60_000));
    if (!Number.isFinite(minutes)) return "—";
    if (minutes < 60) return zh ? `${minutes} 分钟` : `${minutes} min`;
    const hours = minutes / 60;
    if (hours < 48) return zh ? `${hours.toFixed(hours < 10 ? 1 : 0)} 小时` : `${hours.toFixed(hours < 10 ? 1 : 0)} h`;
    return zh ? `${Math.round(hours / 24)} 天` : `${Math.round(hours / 24)} d`;
  };
  const statusTone = (state?: string) =>
    !state ? "neutral" : ["failed", "error", "interrupted"].includes(state) ? "error" : ["completed", "complete"].includes(state) ? "success" : ["running", "active"].includes(state) ? "active" : "neutral";
  const order = (index: number) => ({ "--i": Math.min(index, 8) }) as CSSProperties;
  const searchLabel = view === "sessions" ? (zh ? "全文搜索" : "Full-text search") : (zh ? "搜索提示词" : "Search prompts");
  const count = view === "sessions" ? sessions.length : texts.length;
  const renderText = (row: NativeArchiveText, index: number) => (
    <article key={index} className="archive-text-row" style={order(index)}>
      <div className="archive-meta">
        <Icon name={view === "recaps" ? "history" : "message"} />
        <time dateTime={row.at}>{stamp(row.at)}</time>
        {scope === "all" && row.project ? <span className="archive-tag">{row.project}</span> : null}
        {row.uses !== undefined ? (
          <span className="archive-uses">
            {zh ? "使用" : "Used"} {row.uses}
          </span>
        ) : null}
      </div>
      <p>{row.text}</p>
      {row.truncated ? (
        <small>
          {zh ? "内容较长，显示摘要" : "Long content; showing an excerpt"}
        </small>
      ) : null}
      {row.sessionId ? (
        <details>
          <summary>{zh ? "会话标识" : "Session identity"}</summary>
          <code>{row.sessionId}</code>
        </details>
      ) : null}
    </article>
  );
  const loadingList = (
    <div className="archive-loading" role="status">
      <span className="archive-loading-label"><span className="ax-spinner" aria-hidden="true" />{zh ? "读取中…" : "Loading…"}</span>
      {[0, 1, 2].map(index => <span className="archive-skeleton" key={index} style={order(index)} aria-hidden="true"><i /><i /><i /></span>)}
    </div>
  );
  return (
    <section
      className="native-archive"
      aria-label={zh ? "原生历史查询" : "Native history"}
    >
      <header className="archive-head">
        <div>
          <h2>
            Archive / Recap{" "}
            {view !== "activity" && enabled && !busy && !error ? (
              <span className="archive-count">{zh ? `共 ${count} 条` : `${count} ${count === 1 ? "entry" : "entries"}`}</span>
            ) : null}
            {preview && marks ? (
              <span className="chip gray xs">{zh ? "演示" : "Demo"}</span>
            ) : null}
          </h2>
          <p>
            {zh
              ? "查询 OMP 保存的会话、空闲回顾和提示词历史。结果保留原始会话身份。"
              : "Browse native sessions, idle recaps and prompt history with their original session identities."}
          </p>
        </div>
      </header>
      <form
        className="archive-toolbar"
        onSubmit={(event) => {
          event.preventDefault();
          setSearch(query.trim());
          setRefresh((v) => v + 1);
        }}
      >
        <label className="archive-field">
          <span className="archive-field-label">{zh ? "内容" : "Content"}</span>
          <AppSelect
            className="select"
            value={view}
            onChange={(event) => setView(event.target.value as View)}
          >
            <option value="sessions">{zh ? "会话" : "Sessions"}</option>
            <option value="recaps">{zh ? "回顾" : "Recaps"}</option>
            <option value="prompts">{zh ? "提示词" : "Prompts"}</option>
            <option value="activity">{zh ? "调用与统计" : "Calls and statistics"}</option>
          </AppSelect>
        </label>
        <label className="archive-field">
          <span className="archive-field-label">{zh ? "范围" : "Scope"}</span>
          <AppSelect
            className="select"
            value={scope}
            onChange={(event) =>
              setScope(event.target.value as "workspace" | "all")
            }
          >
            <option value="workspace">
              {zh ? "当前工作区" : "Current workspace"}
            </option>
            <option value="all">{zh ? "全部工作区" : "All workspaces"}</option>
          </AppSelect>
        </label>
        {view === "prompts" || view === "sessions" ? (
          <label className="archive-search">
            <Icon name="search" />
            <span className="sr-only">{searchLabel}</span>
            <input
              className="input"
              type="search"
              maxLength={256}
              placeholder={view === "sessions" ? (zh ? "搜索标题、回顾与消息全文…" : "Search titles, recaps and messages…") : (zh ? "搜索提示词…" : "Search prompts…")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        ) : <span className="archive-toolbar-spacer" aria-hidden="true" />}
        <button className="btn outline archive-refresh" disabled={!enabled || busy}>
          <Icon name={view === "prompts" ? "search" : "refresh"} />
          {view === "prompts"
            ? zh
              ? "搜索"
              : "Search"
            : zh
              ? "刷新"
              : "Refresh"}
        </button>
      </form>
      {view === "activity" ? (
        <ArchiveActivityPane client={client} sessionId={context?.sessionId} active={active} available={context?.available === true} scope={scope} />
      ) : !enabled ? (
        <div className="archive-empty archive-empty-wide">
          <WorkspaceEmpty
            icon="archive"
            title={zh ? "原生历史暂不可用" : "Native history unavailable"}
          >
            {context?.available
              ? zh
                ? "当前 Runtime 尚未提供此查询能力。"
                : "This Runtime does not support this query."
              : zh
                ? "连接 Runtime 后可读取已保存的历史。"
                : "Connect the Runtime to read saved history."}
          </WorkspaceEmpty>
        </div>
      ) : error ? (
        <p role="alert" className="archive-error">
          <Icon name="alert-c" />
          {error}
        </p>
      ) : busy ? (
        loadingList
      ) : (
        <div className="archive-columns">
          <div className="archive-results">
            {view === "sessions" ? (
              sessions.length ? (
                sessions.map((row, index) => (
                  <button
                    type="button"
                    className={
                      "archive-session" +
                      (selected === row.id ? " selected" : "")
                    }
                    data-tone={statusTone(row.status)}
                    style={order(index)}
                    aria-pressed={selected === row.id}
                    disabled={!inspectEnabled}
                    key={row.id}
                    onClick={() => void inspect(row.id)}
                  >
                    <span className="archive-session-icon" aria-hidden="true"><Icon name="message" /></span>
                    <span className="archive-session-main">
                      <span className="archive-session-top">
                        <strong>{row.title || row.id}</strong>
                        {row.status ? <WorkspaceStatus state={row.status} /> : null}
                      </span>
                      <span className="archive-meta">
                        <span className="archive-tag">{row.project}</span>
                        <span className="archive-meta-item"><Icon name="clock" /><time dateTime={row.modified}>{shortStamp(row.modified)}</time></span>
                        <span className="archive-meta-item"><Icon name="message" />{row.messages}{" "}
                          {zh ? "条消息" : "messages"}</span>
                      </span>
                      {row.recap ? (
                        <span className="archive-excerpt">{row.recap}</span>
                      ) : null}
                      {row.matches?.map((match, index) => <span className="archive-excerpt archive-match" key={index}>{match.text}</span>)}
                      {row.truncated ? (
                        <small>
                          {zh ? "长内容已截断" : "Long content is truncated"}
                        </small>
                      ) : null}
                    </span>
                  </button>
                ))
              ) : (
                <div className="archive-empty">
                  <WorkspaceEmpty
                    icon="archive"
                    title={zh ? "没有可读取的会话" : "No readable sessions"}
                  >
                    {search ? (zh ? "换个关键词，或切换到全部工作区再试。" : "Try other words, or switch to all workspaces.") : null}
                  </WorkspaceEmpty>
                </div>
              )
            ) : texts.length ? (
              <div className="archive-texts">{texts.map(renderText)}</div>
            ) : (
              <div className="archive-empty">
                <WorkspaceEmpty
                  icon="search"
                  title={zh ? "暂无匹配的历史" : "No matching history"}
                />
              </div>
            )}
            {truncated ? (
              <p className="archive-truncated tiny muted">
                <Icon name="info" />
                {zh
                  ? "仅显示最近 20 项。缩小范围或搜索提示词可定位其他记录。"
                  : "Showing the latest 20 entries. Narrow the scope or search prompts to find other records."}
              </p>
            ) : null}
          </div>
          {view === "sessions" ? (
            <aside className="archive-detail" data-state={detailBusy ? "loading" : detailError ? "error" : detail ? "ready" : "empty"}>
              <div className="archive-detail-body" key={selected || "none"}>
              {detailBusy ? (
                <div className="archive-detail-loading" role="status">
                  <span className="archive-loading-label"><span className="ax-spinner" aria-hidden="true" />{zh ? "读取会话详情…" : "Loading session details…"}</span>
                  <span className="archive-skeleton" aria-hidden="true"><i /><i /><i /></span>
                </div>
              ) : detailError ? (
                <p role="alert" className="archive-error">
                  <Icon name="alert-c" />
                  {detailError}
                </p>
              ) : detail ? (
                <>
                  <header className="archive-recap-head" data-tone={statusTone(detail.session.status)}>
                    <span className="archive-recap-eyebrow">
                      <Icon name="history" />
                      {zh ? "会话回顾" : "Session recap"}
                      {detail.session.status ? <WorkspaceStatus state={detail.session.status} /> : null}
                    </span>
                    <h3>{detail.session.title}</h3>
                    <span className="archive-meta">
                      <span className="archive-tag">{detail.session.project}</span>
                      <span className="archive-meta-item"><Icon name="clock" /><time dateTime={detail.session.modified}>{stamp(detail.session.modified)}</time></span>
                    </span>
                  </header>
                  <dl className="archive-stats-row">
                    <div style={order(0)}><dt>{zh ? "消息" : "Messages"}</dt><dd>{detail.session.messages}</dd></div>
                    <div style={order(1)}><dt>{zh ? "跨度" : "Span"}</dt><dd>{span(detail.session.created, detail.session.modified)}</dd></div>
                    <div style={order(2)}><dt>{zh ? "回顾" : "Recaps"}</dt><dd>{detail.recaps.length}</dd></div>
                    <div style={order(3)}><dt>{zh ? "提示词" : "Prompts"}</dt><dd>{detail.prompts.length}</dd></div>
                  </dl>
                  {detail.session.recap ? (
                    <blockquote className="archive-summary">
                      <span className="archive-summary-label"><Icon name="sparkles" />{zh ? "最新回顾" : "Latest recap"}</span>
                      <p>{detail.session.recap}</p>
                    </blockquote>
                  ) : null}
                  <div className="archive-actions">
                    <button
                      className="btn primary"
                      disabled={!preview && !canOpen(detail.session.id)}
                      onClick={() => {
                        if (!preview) onOpen(detail.session.id);
                      }}
                    >
                      <Icon name="external" />
                      {preview && marks
                        ? zh
                          ? "演示会话"
                          : "Demo session"
                        : zh
                          ? "打开会话"
                          : "Open session"}
                    </button>
                    <details className="archive-identity">
                      <summary>{zh ? "会话详情" : "Session details"}</summary>
                      <dl>
                        <dt>{zh ? "完整 ID" : "Full ID"}</dt>
                        <dd><code>{detail.session.id}</code></dd>
                        <dt>{zh ? "创建时间" : "Created"}</dt>
                        <dd>{stamp(detail.session.created)}</dd>
                      </dl>
                    </details>
                  </div>
                  {!preview && !canOpen(detail.session.id) ? (
                    <p className="archive-hint tiny muted">
                      <Icon name="info" />
                      {zh
                        ? "当前 Studio 会话目录尚未收录此记录；刷新历史目录后再打开。"
                        : "This entry is not in the current Studio catalog. Refresh the catalog before opening."}
                    </p>
                  ) : null}
                  <ArchiveTranscriptInspector client={client} sessionId={context?.sessionId} targetSessionId={detail.session.id} preferences={transcriptPreferences} onPreferencesChange={setTranscriptPreferences} />
                  <section className="archive-timeline">
                    <h4><Icon name="history" />{zh ? "空闲回顾" : "Idle recaps"}<span className="archive-count">{detail.recaps.length}</span></h4>
                    {detail.recaps.length ? (
                      detail.recaps.map(renderText)
                    ) : (
                      <p className="archive-none muted tiny">
                        {zh ? "没有已保存的回顾" : "No saved recaps"}
                      </p>
                    )}
                  </section>
                  <section className="archive-timeline">
                    <h4><Icon name="message" />{zh ? "近期提示词" : "Recent prompts"}<span className="archive-count">{detail.prompts.length}</span></h4>
                    {detail.prompts.map(renderText)}
                  </section>
                  {detail.truncated ? (
                    <p className="tiny muted">
                      {zh
                        ? "详情显示最近记录及文本摘要。"
                        : "Details show recent entries and text excerpts."}
                    </p>
                  ) : null}
                </>
              ) : (
                <div className="archive-pick">
                  <span className="archive-pick-icon" aria-hidden="true"><Icon name="archive" /></span>
                  <strong>{zh ? "选择会话查看详情" : "Select a session for details"}</strong>
                  <p>{zh ? "从左侧选择一条记录，查看它的回顾、统计、原始对话与近期提示词。" : "Pick a record on the left to see its recap, stats, transcript and recent prompts."}</p>
                  <ul className="archive-pick-list" aria-hidden="true">
                    <li><Icon name="sparkles" />{zh ? "最新回顾" : "Latest recap"}</li>
                    <li><Icon name="chart" />{zh ? "消息与跨度" : "Messages and span"}</li>
                    <li><Icon name="doc" />{zh ? "对话记录" : "Transcript"}</li>
                  </ul>
                </div>
              )}
              </div>
            </aside>
          ) : null}
        </div>
      )}
    </section>
  );
}
