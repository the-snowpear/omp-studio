import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { ResourcePage } from "@omp-studio/studio-protocol";
import { displayLog, type LogDisplay, type LogStyle } from "../files/logDisplay";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_RESOURCE, PREVIEW_RESOURCE_EXAMPLES, readPreviewResource } from "../preview/resourcesPreview";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { Icon, type IconName } from "../icons";
import { WorkspaceEmpty, WorkspacePanel, WorkspaceTabs } from "../workspaces/Workspace";
import { CapabilityEditor } from "./CapabilityEditor";
import { ResourceTextView } from "./ResourceTextView";
import { LocalFilesPane, resourceLanguage } from "./LocalFilesPane";
import { MarkdownText } from "../conversation/markdown";
import "./resources.css";

type ResourceProps = { client: StudioClient; sessionId: string | undefined; available: boolean };
type Scheme = keyof typeof PREVIEW_RESOURCE_EXAMPLES;
const PROTOCOLS: { scheme: Scheme; icon: IconName; title: [string, string]; description: [string, string] }[] = [
  { scheme: "git", icon: "branch", title: ["Git 资源", "Git resources"], description: ["读取当前工作区的 Git 状态、提交、分支和标签。", "Read Git status, commits, branches and tags from the current workspace."] },
  { scheme: "proc", icon: "console", title: ["后台作业", "Background jobs"], description: ["查看当前会话的作业及输出。用 proc://作业名/streams 列出可读的输出流。", "Inspect jobs in this session. Use proc://job-id/streams to list available output streams."] },
  { scheme: "session", icon: "message", title: ["会话历史", "Session history"], description: ["读取当前项目的历史会话列表或指定会话记录。", "Read recent sessions for this project or a specific session transcript."] },
  { scheme: "local", icon: "folder", title: ["会话文件", "Session files"], description: ["读取当前会话的 local:// 文件。需要修改时，请使用「本地文件」页签。", "Read files owned by the current session. To edit an existing text file, use Local files."] },
  { scheme: "omp", icon: "book", title: ["内置文档", "Built-in documentation"], description: ["omp:// 或 omp://docs 读取 Runtime 内置文档索引，不是会话文件目录。", "omp:// or omp://docs reads the Runtime's built-in documentation index, not a session file directory."] },
  { scheme: "attachment", icon: "attach", title: ["会话附件", "Session attachments"], description: ["通过已有的 attachment:// URI 读取当前会话中的图片。这里不枚举附件，请使用对话中已有的地址。", "Read a session image using an existing attachment:// URI. Attachments are not listed here; use an address from the conversation."] },
  { scheme: "conflict", icon: "diff", title: ["已注册冲突", "Registered conflicts"], description: ["读取已注册的 conflict:// 冲突块。地址可带 /ours、/theirs 或 /base；这里不扫描或列举文件冲突。", "Read a registered conflict:// block, optionally with /ours, /theirs or /base. This reader does not scan or list file conflicts."] },
  { scheme: "mr", icon: "branch", title: ["GitLab 合并请求", "GitLab merge requests"], description: ["使用 mr:// 地址读取合并请求、讨论或差异。", "Read merge requests, discussions or diffs by their mr:// URI."] },
];

export function ResourcesPane({ client, sessionId, available }: ResourceProps) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const tabsId = useId();
  const [tab, setTab] = useState<"local" | "uri">("local");
  return <section className="resources-workspace" aria-label={zh ? "资源工作区" : "Resources workspace"}>
    <header className="resources-heading"><div><div className="resources-heading-title"><Icon name="folder-open" /><h2>{zh ? "资源" : "Resources"}</h2>{preview && marks ? <span className="resources-demo">{zh ? "演示" : "Demo"}</span> : null}</div><p>{zh ? "整理会话文件，按地址查看文档、附件与冲突。" : "Work with session files and read documentation, attachments and conflicts by URI."}</p></div>{!preview && sessionId ? <div className="resources-session"><Icon name="message" /><span>{zh ? "会话" : "Session"}</span><code data-tip={sessionId}>{sessionId}</code></div> : null}</header>
    <WorkspaceTabs<"local" | "uri"> id={tabsId} label={zh ? "资源视图" : "Resource views"} value={tab} onChange={setTab} items={[{ id: "local", label: zh ? "本地文件" : "Local files", icon: "file-code" }, { id: "uri", label: zh ? "按 URI 读取" : "Read by URI", icon: "book" }]} />
    <WorkspacePanel id={tabsId} name="local" active={tab === "local"}><LocalFilesPane client={client} sessionId={sessionId} available={available} /></WorkspacePanel>
    <WorkspacePanel id={tabsId} name="uri" active={tab === "uri"}><ResourceReader client={client} sessionId={sessionId} available={available} /></WorkspacePanel>
  </section>;
}

export function ResourceReader({ client, sessionId, available, initialUri }: ResourceProps & { initialUri?: string }) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const addressId = useId();
  const [uri, setUri] = useState(preview ? PREVIEW_RESOURCE.uri : "local://");
  const [loaded, setLoaded] = useState<{ page: ResourcePage; log: LogDisplay | undefined }>();
  const page = loaded?.page;
  const [previousOffsets, setPreviousOffsets] = useState<number[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [checking, setChecking] = useState(false);
  const [supported, setSupported] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  const lock = useRef(false);
  const logStyles = useRef(new Map<number, LogStyle>());
  const protocol = PROTOCOLS.find(item => uri.trim().startsWith(`${item.scheme}://`));
  const hasTarget = !!protocol && (protocol.scheme === "proc" || protocol.scheme === "omp" || protocol.scheme === "mr" || protocol.scheme === "git" || protocol.scheme === "session" || uri.trim().length > protocol.scheme.length + 3);
  const targetUri = initialUri ?? uri;
  const resourceScheme = targetUri.split(":", 1)[0]?.toLowerCase();
  const mergeRequest = resourceScheme === "mr";
  const internalDocument = mergeRequest || resourceScheme === "git" || resourceScheme === "session"
    || resourceScheme === "omp" || /^local:\/\/.+\.(?:md|markdown)$/iu.test(targetUri);
  const definition = PROTOCOLS.find(item => item.scheme === resourceScheme);
  const output = resourceScheme === "artifact" || /^local:\/\/.+\.log$/iu.test(targetUri);
  const internalLabel = resourceScheme === "git" ? (zh ? "Git 资源" : "Git resource")
    : resourceScheme === "session" ? (zh ? "会话记录" : "Session transcript")
      : mergeRequest ? (zh ? "GitLab 合并请求" : "GitLab merge request")
        : output || !definition ? (zh ? "资源输出" : "Resource output") : definition.title[zh ? 0 : 1];

  useEffect(() => {
    const generation = ++epoch.current;
    lock.current = false;
    logStyles.current.clear();
    setUri(preview ? PREVIEW_RESOURCE.uri : "local://"); setLoaded(undefined); setPreviousOffsets([]); setRecent([]); setError(""); setBusy(false); setSupported(preview);
    setChecking(!preview && available && !!sessionId);
    if (!preview && available && sessionId) void client.query("capabilities.get", {}).then(value => {
      if (generation === epoch.current) setSupported(value.capabilities.some(cap => cap.id === "resource.read" && cap.grade !== "unavailable"));
    }).catch(cause => {
      if (generation === epoch.current) setError(hostErrorMessage(cause, zh ? "无法检查资源读取能力" : "Could not check resource support"));
    }).finally(() => { if (generation === epoch.current) setChecking(false); });
    return () => { epoch.current++; };
  }, [client, sessionId, available, preview]);

  useEffect(() => {
    if (supported && initialUri) { setUri(initialUri); void read(initialUri); }
  }, [initialUri, supported, preview && internalDocument ? resolvedLanguage : ""]);

  async function read(targetUri: string, cursor?: { offset: number; version: string; previous: number[] }) {
    if (lock.current || !supported || !targetUri.trim()) return;
    const generation = epoch.current;
    lock.current = true; setBusy(true); setError("");
    try {
      let result: ResourcePage;
      if (preview) result = readPreviewResource(targetUri.trim(), cursor?.offset, cursor?.version, zh);
      else {
        if (!available || !sessionId) throw new Error(zh ? "请先连接活动会话" : "Connect an active session first");
        const handle = await client.command("resource.read", { sessionId, uri: targetUri.trim(), ...(cursor ? { offset: cursor.offset, version: cursor.version } : {}) });
        result = (await waitReceipt<{ result: ResourcePage }>(client, handle.requestId)).result;
      }
      if (generation !== epoch.current) return;
      if (!cursor) logStyles.current.clear();
      const log = initialUri && (output || resourceScheme === "proc") && !result.image ? displayLog(result.text, logStyles.current.get(result.offset)) : undefined;
      if (log && result.nextOffset !== undefined) logStyles.current.set(result.nextOffset, log.endStyle);
      setLoaded({ page: result, log }); setPreviousOffsets(cursor?.previous ?? []);
      setRecent(current => [result.uri, ...current.filter(item => item !== result.uri)].slice(0, 12));
    } catch (cause) {
      if (generation === epoch.current) setError(hostErrorMessage(cause, zh ? "资源读取失败，请检查地址或重新读取" : "Could not read the resource. Check the URI or read it again."));
    } finally {
      // An earlier session must never unlock a request owned by the new session.
      if (generation === epoch.current) { lock.current = false; setBusy(false); }
    }
  }

  const unavailable = !preview && !sessionId ? (zh ? "选择活动会话后即可读取资源。" : "Choose an active session to read resources.")
    : !preview && !available ? (zh ? "Runtime 未连接，请连接后重试。" : "The Runtime is disconnected. Connect it and try again.")
    : zh ? "当前 Runtime 未提供资源查看能力。" : "Resource viewing is not available in this Runtime.";

  let empty: ReactNode;
  if (initialUri) {
    const loading = checking || busy;
    empty = !error && <WorkspaceEmpty icon={mergeRequest || resourceScheme === "git" ? "branch" : resourceScheme === "session" ? "message" : "console"} title={loading
      ? (mergeRequest ? (zh ? "正在读取合并请求" : "Loading merge request") : resourceScheme === "session" ? (zh ? "正在读取会话" : "Loading session") : resourceScheme === "git" ? (zh ? "正在读取 Git 信息" : "Loading Git details") : output ? (zh ? "正在读取日志" : "Loading log") : (zh ? "正在读取资源" : "Loading resource"))
      : (mergeRequest ? (zh ? "合并请求暂不可用" : "Merge request unavailable") : resourceScheme === "session" ? (zh ? "会话暂不可用" : "Session unavailable") : resourceScheme === "git" ? (zh ? "Git 资源暂不可用" : "Git resource unavailable") : output ? (zh ? "日志暂不可用" : "Log unavailable") : (zh ? "资源暂不可用" : "Resource unavailable"))}>
      {loading ? initialUri : unavailable}
    </WorkspaceEmpty>;
  } else {
    empty = <WorkspaceEmpty icon="book" title={checking ? (zh ? "正在检查读取能力" : "Checking resource support") : !supported ? (zh ? "资源读取暂不可用" : "Resource reader unavailable") : (zh ? "从一个资源地址开始" : "Start with a resource URI")}>
      {checking ? (zh ? "正在连接当前会话。" : "Connecting to the current session.") : !supported ? unavailable : (zh ? "选择协议，输入已有 URI，然后读取内容。附件和冲突按已知地址访问，不会自动列举。" : "Choose a protocol, enter an existing URI, and read its contents. Attachments and conflicts are accessed by known addresses, not listed automatically.")}
    </WorkspaceEmpty>;
  }

  // A one-page internal document needs no pager; its range moves into the footer.
  const paged = !!page && (previousOffsets.length > 0 || page.nextOffset !== undefined);
  const pageLabel = page ? `${zh ? `第 ${previousOffsets.length + 1} 页` : `Page ${previousOffsets.length + 1}`} · ${page.total ? page.offset + 1 : 0}-${page.nextOffset ?? page.total} / ${page.total}${page.truncated && page.nextOffset === undefined ? (zh ? " · 内容已截断" : " · Truncated") : ""}` : "";
  const schemeIcon: IconName = mergeRequest ? "pull-request" : output ? "console" : definition?.icon ?? "file";

  const content = <>
    {error && <div className="resources-notice is-error" role="alert"><Icon name="alert-c" /><div>
      <strong>{zh ? "未能读取资源" : "Resource could not be read"}</strong><p>{error}</p>
      {page && <p>{zh ? "已读取内容仍保留。如版本已变更，请重新读取。" : "The previously loaded content is preserved. Read it again if its version has changed."}</p>}
    </div></div>}
    {page ? <div className="resources-reader-content">
      {!initialUri && <header className="resources-document-head">
        <div><div className="resources-document-title"><Icon name={page.image ? "image" : "file-code"} /><h3>{zh ? "资源内容" : "Resource content"}</h3><span className="resources-state">{zh ? "只读" : "Read-only"}</span></div><code className="resources-uri">{page.uri}</code></div>
        <button type="button" className="btn ghost" disabled={busy || !supported} onClick={() => void read(page.uri)}><Icon name="refresh" />{zh ? "重新读取" : "Read again"}</button>
      </header>}
      {page.image && <figure className="resources-image"><img alt={page.uri} src={`data:${page.image.mimeType};base64,${page.image.data}`} /></figure>}
      {(page.text || !page.image) && (initialUri
        ? internalDocument ? <article className="resources-internal-doc" key={`${page.uri}:${page.offset}`}><MarkdownText preset="resource-viewer" text={page.text} /></article> : <ResourceTextView key={page.offset} uri={page.uri} text={page.text} log={loaded?.log} label={zh ? "资源正文" : "Resource content"} readOnly />
        : <CapabilityEditor value={page.text} label={zh ? "资源正文" : "Resource content"} language={resourceLanguage(page.uri)} readOnly className="resources-text-editor" />)}
      {!initialUri || paged ? <div className="resources-pagination" style={{ "--progress": page.total ? `${Math.round(((page.nextOffset ?? page.total) / page.total) * 100)}%` : "0%" } as CSSProperties}>
        <span>{pageLabel}</span>
        <button type="button" className="btn ghost" disabled={busy || !supported || !previousOffsets.length} onClick={() => {
          const offset = previousOffsets.at(-1);
          if (offset !== undefined) void read(page.uri, { offset, version: page.version, previous: previousOffsets.slice(0, -1) });
        }}><Icon name="chevron-l" />{zh ? "上一页" : "Previous page"}</button>
        <button type="button" className="btn ghost" disabled={busy || !supported || page.nextOffset === undefined} onClick={() => {
          if (page.nextOffset !== undefined) void read(page.uri, { offset: page.nextOffset, version: page.version, previous: [...previousOffsets, page.offset] });
        }}>{zh ? "下一页" : "Next page"}<Icon name="chevron-r" /></button>
      </div> : null}
      <footer className="resources-document-foot">
        {initialUri && <span className="resources-foot-chip"><Icon name="lock" extra="xs" />{zh ? "只读" : "Read-only"}</span>}
        <span className="resources-foot-chip">{page.image?.mimeType ?? "UTF-8"}</span>
        {initialUri && !paged ? <span className="resources-foot-chip">{pageLabel}</span> : null}
        <span className="resources-foot-chip">{zh ? "版本" : "Version"} <code data-tip={page.version}>{page.version.slice(0, 8)}</code></span>
      </footer>
    </div> : empty}
  </>;

  if (initialUri) return <section className="resources-reader resources-window resources-log" aria-label={internalLabel} aria-busy={checking || busy}>
    <header className="resources-log-header" data-scheme={output ? "log" : resourceScheme}>
      <span className="resources-log-icon" aria-hidden="true"><Icon name={schemeIcon} /></span>
      <div><span className="resources-log-label">{internalLabel}</span><h3>{initialUri}</h3></div>
      {preview && marks && <span className="resources-demo">{zh ? "演示" : "Demo"}</span>}
      <button type="button" className="btn ghost" disabled={checking || busy || !supported} onClick={() => void read(initialUri)}><Icon name="refresh" />{zh ? "重新读取" : "Read again"}</button>
    </header>
    <div className="resources-document">{content}</div>
  </section>;

  return <div className="resources-reader">
    <div className="resources-protocols" aria-label={zh ? "协议快捷入口" : "Protocol shortcuts"}>{PROTOCOLS.map(item => <button type="button" className="resources-protocol" key={item.scheme} aria-pressed={protocol?.scheme === item.scheme} onClick={() => setUri(preview ? PREVIEW_RESOURCE_EXAMPLES[item.scheme] : `${item.scheme}://`)}><Icon name={item.icon} />{item.scheme}://</button>)}</div>
    <div className="resources-split">
      <aside className="resources-sidebar resources-recent"><header className="resources-sidebar-head"><h3>{zh ? "本会话最近访问" : "Recently read in this session"}</h3><Icon name="history" /></header><nav className="resources-file-list" aria-label={zh ? "最近访问的资源" : "Recently read resources"}>{recent.map(value => <button type="button" className={`resources-file${page?.uri === value ? " is-selected" : ""}`} key={value} disabled={busy || !supported} aria-current={page?.uri === value ? "true" : undefined} data-tip={value} onClick={() => { setUri(value); void read(value); }}><Icon name={PROTOCOLS.find(item => value.startsWith(`${item.scheme}://`))?.icon ?? "file"} /><span className="resources-file-info"><strong>{value}</strong><span>{zh ? "已成功读取" : "Read successfully"}</span></span></button>)}{!recent.length ? <p className="resources-list-empty">{zh ? "成功读取的资源会出现在这里。仅保留本次打开面板期间的访问记录。" : "Successfully read resources appear here, for as long as this panel stays open."}</p> : null}</nav><div className="resources-protocol-help"><strong>{protocol?.title[zh ? 0 : 1] ?? (zh ? `支持 ${PROTOCOLS.length} 种资源协议` : `${PROTOCOLS.length} resource protocols`)}</strong><p>{protocol?.description[zh ? 0 : 1] ?? (zh ? `使用以下协议地址：${PROTOCOLS.map(item => `${item.scheme}://`).join("、")}。` : `Use a URI with one of these protocols: ${PROTOCOLS.map(item => `${item.scheme}://`).join(", ")}.`)}</p>{preview && marks ? <p>{zh ? "演示数据仅在当前界面内读取，不访问 Host。" : "Demo resources stay in this interface and never reach the Host."}</p> : null}</div></aside>
      <div className="resources-document" aria-busy={busy || checking}>
        <form className="resources-address" onSubmit={event => { event.preventDefault(); if (hasTarget) void read(uri); }}><label htmlFor={addressId}>{zh ? "资源 URI" : "Resource URI"}</label><div className="resources-address-row"><input id={addressId} className="input" value={uri} spellCheck={false} onChange={event => setUri(event.target.value)} placeholder="local://notes.md" /><button className="btn primary" aria-label={zh ? "读取" : "Read"} disabled={busy || checking || !supported || !hasTarget}><Icon name="eye" />{busy ? (zh ? "读取中…" : "Reading…") : (zh ? "读取" : "Read")}</button></div><p>{zh ? "只读查看 · 分页始终绑定已读取的地址和版本" : "Read-only · pages stay bound to the loaded URI and version"}</p></form>
        {content}
      </div>
    </div>
  </div>;
}
