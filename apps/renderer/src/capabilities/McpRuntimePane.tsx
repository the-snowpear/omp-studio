import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { McpRuntimeStatus, McpAuthResult, McpMountConfig } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewMcpRuntime, applyPreviewMcpAction } from "../preview/runtimeCatalogPreview";
import { CatalogEmpty, CatalogHeading, useRuntimeCatalog, type RuntimeCatalogProps } from "./RuntimeCatalogShared";
import { McpAuthActions } from "./McpAuthActions";
import { McpMountForm } from "./McpMountForm";
import "./mcpRuntime.css";

type Server = McpRuntimeStatus["servers"][number];
type Filter = "all" | "ready" | "pending" | "attention";

function ServerTools({ server, zh }: { server: Server; zh: boolean }) {
  return (
    <div className="runtime-mcp-tools">
      <div className="runtime-mcp-tools-heading">
        <span><Icon name="wrench" extra="xs" />{zh ? "会话工具" : "Session tools"}</span>
        <span>{zh ? "只读提示不代表授权，调用遵循当前审批策略。" : "Read-only hints describe behavior; calls follow your approval policy."}</span>
      </div>
      <div className="runtime-mcp-tool-list">
        {server.toolInfo?.map((tool) => (
          <div className="runtime-mcp-tool" key={tool.name}>
            <Icon name="file-code" extra="xs" />
            <div>
              <code>{tool.mcpToolName}</code>
              {tool.description ? <p>{tool.description}</p> : null}
              <span className="runtime-mcp-tool-identity">{tool.name}</span>
            </div>
            <span className={`runtime-mcp-tool-hint${tool.readOnlyHint === true ? " readonly" : ""}`}>
              <Icon name={tool.readOnlyHint === true ? "eye" : tool.readOnlyHint === false ? "pencil" : "issue"} extra="xs" />
              {tool.readOnlyHint === true ? (zh ? "只读提示" : "Read-only hint") : tool.readOnlyHint === false ? (zh ? "可修改提示" : "Mutable hint") : (zh ? "未声明" : "Unspecified")}
            </span>
          </div>
        ))}
      </div>
      {server.tools > (server.toolInfo?.length ?? 0) ? <p className="runtime-mcp-tools-limit">{zh ? `已显示 ${server.toolInfo?.length ?? 0} / ${server.tools} 个工具` : `Showing ${server.toolInfo?.length ?? 0} of ${server.tools} tools`}</p> : null}
    </div>
  );
}

function ServerRow({ server, paneId, zh, props, preview, authAvailable, onComplete, enableOriginal, onRestart, onUnmount }: {
  server: Server;
  paneId: string;
  zh: boolean;
  props: RuntimeCatalogProps;
  preview: boolean;
  authAvailable: boolean;
  onComplete(result: McpAuthResult): void;
  enableOriginal(): Promise<void>;
  onRestart?: (() => Promise<void>) | undefined;
  onUnmount(): Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [unmounting, setUnmounting] = useState(false);
  const [actionError, setActionError] = useState("");
  const availability = server.availability ?? ({ ready: "connected", pending: "connecting", failed: "error", disconnected: "inactive" } as const)[server.state];
  const { t } = useI18n();
  const availabilityLabel = t(`mcpRuntime.availability.${availability}`);
  const excluded = availability === "disallowed" || availability === "platform_skipped";
  const hasTools = !!server.toolInfo?.length;
  const source = server.source;
  const sourceLabel = source ? [source.providerName, source.level === "project" ? (zh ? "项目" : "Project") : source.level === "user" ? (zh ? "用户" : "User") : (zh ? "内置" : "Native")].join(" · ") : "";
  const toolsId = `${paneId}-tools`;
  const challenge = server.authChallenge && server.authChallenge.status !== "authorized" ? server.authChallenge : undefined;
  return (
    <article className={`runtime-mcp-server state-${server.state}${open && hasTools ? " expanded" : ""}`} aria-label={server.name}>
      <div className="runtime-mcp-identity">
        <span className="runtime-mcp-server-icon"><Icon name={server.transport === "stdio" ? "terminal" : "server"} /></span>
        <div>
          <strong>{server.name}</strong>
          {server.scope === "dynamic" ? <span className="runtime-mcp-scope">{t("mcpRuntime.dynamicMount")}</span> : null}
          {server.transport || sourceLabel ? <span className="runtime-mcp-source">{server.transport ? <code>{server.transport.toUpperCase()}</code> : null}{sourceLabel ? <span>{sourceLabel}</span> : null}</span> : null}
        </div>
      </div>
      <span className={`runtime-mcp-state state-${server.state}`}><span className={server.state === "pending" ? "dot pulse" : undefined} aria-hidden="true" />{availabilityLabel}</span>
      <button type="button" className="runtime-mcp-tool-toggle" disabled={!hasTools}
        aria-label={zh ? `查看 ${server.name} 的工具` : `View tools for ${server.name}`}
        aria-expanded={hasTools ? open : undefined} aria-controls={hasTools ? toolsId : undefined}
        onClick={() => setOpen(!open)}>
        <strong>{server.tools}</strong><span>{zh ? "个工具" : "tools"}</span>{hasTools ? <Icon name="chevron-d" extra="xs" /> : null}
      </button>
      {!excluded && (preview || authAvailable || onRestart) ? <McpAuthActions client={props.client} sessionId={props.sessionId} name={server.name}
        available={props.available} preview={preview} zh={zh} onReconnect={onRestart} authSupported={(preview || authAvailable) && server.transport !== "stdio" && server.scope !== "dynamic"} previewScope={server.source?.level === "project" ? "project" : "user"} challenge={server.authChallenge} onComplete={onComplete} /> : <span className="runtime-mcp-actions-unavailable">{zh ? "连接操作不可用" : "Connection actions unavailable"}</span>}
      {server.scope === "dynamic" ? <div className="runtime-mcp-mount-actions">
        <button type="button" className="btn small danger" disabled={unmounting || (!preview && !props.available)}
          aria-label={t("mcpRuntime.unmountServer", { name: server.name })} onClick={async () => {
            setUnmounting(true);
            setActionError("");
            try { await onUnmount(); }
            catch (cause) { setActionError(hostErrorMessage(cause, t("mcpRuntime.unmountFailed"))); }
            finally { setUnmounting(false); }
          }}>{t(unmounting ? "mcpRuntime.unmounting" : "mcpRuntime.unmount")}</button>
      </div> : null}
      {actionError ? <p role="alert" className="runtime-mcp-failure">{actionError}</p> : null}
      {server.replacedByBuiltin || server.evalNamespaceUri || server.runtime || challenge ? <div className="runtime-mcp-notes">
        {challenge ? <div className="runtime-mcp-note is-auth">
          <Icon name="lock" extra="sm" />
          <span className="runtime-mcp-note-copy">
            <b>{challenge.authChallenge.kind === "insufficient_scope" ? (zh ? "需要补充授权范围" : "Additional scopes required") : (zh ? "凭据需要重新授权" : "Credential requires re-authorization")}</b>
            <small>{zh ? "点击「重新授权」完成浏览器授权，服务器随后自动重连。" : "Choose Re-authorize to finish in the browser; the server reconnects afterwards."}</small>
          </span>
          {challenge.requiredScopes.length ? <span className="runtime-mcp-scopes">{challenge.requiredScopes.map(scope => <code key={scope}>{scope}</code>)}</span> : null}
        </div> : null}
        {server.replacedByBuiltin ? <div className="runtime-mcp-note is-replaced">
          <Icon name="layers" extra="sm" />
          <span className="runtime-mcp-note-copy">
            <b>{zh ? "已由内置实现接管" : "Replaced by built-in"}<code>{server.replacedByBuiltin}</code></b>
            <small>{zh ? "工具调用走内置实现；需要原版服务时可以重新启用。" : "Tool calls use the built-in implementation. Re-enable the original server if you need it."}</small>
          </span>
          <button type="button" className="btn small outline" disabled={enabling} onClick={async () => { setEnabling(true); try { await enableOriginal(); } finally { setEnabling(false); } }}>{enabling ? (zh ? "启用中…" : "Enabling…") : (zh ? "启用原版连接" : "Enable original connection")}</button>
        </div> : null}
        {server.evalNamespaceUri ? <div className="runtime-mcp-note">
          <Icon name="code" extra="sm" />
          <span className="runtime-mcp-note-copy"><b>{zh ? "Eval 命名空间" : "Eval namespace"}</b></span>
          <code className="runtime-mcp-note-uri">{server.evalNamespaceUri}</code>
        </div> : null}
        {server.runtime ? <div className="runtime-mcp-note is-runtime" data-state={server.runtime.state}><Icon name={server.runtime.era === "modern" ? "network" : "server"} extra="sm" /><span className="runtime-mcp-note-copy"><b>{server.runtime.era === "modern" ? (zh ? "支持共享的连接" : "Shareable connection") : (zh ? "会话独立连接" : "Session-bound connection")}</b><small>{server.runtime.pid === undefined ? "" : `PID ${server.runtime.pid} · `}{zh ? `${server.runtime.links} 个会话绑定` : `${server.runtime.links} session bindings`} · {({ idle: zh ? "空闲" : "Idle", starting: zh ? "启动中" : "Starting", running: zh ? "运行中" : "Running", failed: zh ? "失败" : "Failed" })[server.runtime.state]}</small></span></div> : null}
      </div> : null}
      {server.runtime?.exit?.stderr ? <p className="runtime-mcp-failure"><Icon name="alert-c" extra="xs" /><span>{server.runtime.exit.stderr}</span></p> : null}
      {server.error ? <p className="runtime-mcp-failure"><Icon name="alert-c" extra="xs" /><span>{server.error}</span></p> : null}
      {open && hasTools ? <div id={toolsId} className="runtime-mcp-tools-region"><ServerTools server={server} zh={zh} /></div> : null}
    </article>
  );
}

export function McpRuntimePane(props: RuntimeCatalogProps & { authAvailable?: boolean; dynamicAvailable?: boolean; restartAvailable?: boolean }) {
  const { client, sessionId, available, visible = true, authAvailable = false, dynamicAvailable = false, restartAvailable = false } = props;
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const paneId = useId();
  const [status, setStatus] = useState<McpRuntimeStatus>();
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshRevision, setRefreshRevision] = useState(0);
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [mountOpen, setMountOpen] = useState(false);
  const [mounting, setMounting] = useState(false);
  const [mountError, setMountError] = useState<string | { key: string; params?: { name: string } }>("");
  const generation = useRef(0);
  useEffect(() => { generation.current++; setMountOpen(false); setMounting(false); setMountError(""); return () => { generation.current++; }; }, [client, sessionId, preview]);
  const invoke = useRuntimeCatalog(client, sessionId);
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const hasLoadedRef = useRef(false);
  const lastRevisionRef = useRef(refreshRevision);
  const statusLanguage = useRef(resolvedLanguage);

  useEffect(() => {
    hasLoadedRef.current = false;
    setStatus(preview ? getPreviewMcpRuntime(zhRef.current) : undefined);
    setError("");
    setRefreshing(false);
    setFilter("all");
    setSearch("");
  }, [preview, sessionId, available, client]);

  useEffect(() => {
    if (preview) setStatus(current => {
      const localized = getPreviewMcpRuntime(zh);
      if (!current) return localized;
      return { ...current, servers: current.servers.map(server => {
        const fixture = localized.servers.find(row => row.name === server.name);
        if (!fixture) return server;
        return { ...server, ...(server.error && fixture.error ? { error: fixture.error } : {}), ...(server.tools === fixture.tools && fixture.toolInfo ? { toolInfo: fixture.toolInfo } : {}) };
      }) };
    });
  }, [preview, zh]);

  useEffect(() => {
    if (preview || !available || !sessionId || !visible) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const manualRefresh = lastRevisionRef.current !== refreshRevision;
    lastRevisionRef.current = refreshRevision;
    // Enum-only rows translate in place. Text supplied by the Runtime and
    // in-flight reads need a fresh request in the new language.
    const relabel = statusLanguage.current !== resolvedLanguage && !manualRefresh && hasLoadedRef.current && !refreshing && !error
      && status && !status.servers.some(row => row.error || row.toolInfo?.some(tool => tool.description));
    statusLanguage.current = resolvedLanguage;
    let showSpinner = !hasLoadedRef.current || manualRefresh;
    const poll = async () => {
      clearTimer();
      if (!active || document.hidden) return;
      let keepPolling = true;
      try {
        if (showSpinner) setRefreshing(true);
        const value = await invoke("mcp.runtime.status", { sessionId });
        if (active) {
          hasLoadedRef.current = true;
          setStatus(value);
          setError("");
          keepPolling = true;
        }
      } catch (cause) {
        if (active) setError(hostErrorMessage(cause, zhRef.current ? "读取会话连接失败" : "Could not read session connections"));
      } finally {
        showSpinner = false;
        if (active) {
          setRefreshing(false);
          if (keepPolling && !document.hidden) {
            timer = setTimeout(() => void poll(), 4000);
          }
        }
      }
    };
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else void poll();
    };
    if (relabel) timer = setTimeout(() => void poll(), 4000);
    else void poll();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [invoke, preview, sessionId, available, visible, refreshRevision, resolvedLanguage]);

  const onComplete = (result: McpAuthResult) => {
    if (preview) setStatus((current) => current ? applyPreviewMcpAction(current, result, zh) : current);
    else setRefreshRevision((value) => value + 1);
  };
  const mount = async (name: string, config: McpMountConfig) => {
    const epoch = generation.current;
    setMounting(true); setMountError("");
    try {
      if (preview) {
        const mountName = name.trim();
        if (!mountName) { setMountError({ key: "mcpRuntime.nameRequired" }); return; }
        if (status?.servers.some(row => row.name === mountName)) { setMountError({ key: "mcpRuntime.nameDuplicate", params: { name: mountName } }); return; }
        setStatus(current => current && ({ ...current, total: current.total + 1, servers: [...current.servers, { name: mountName, scope: "dynamic", availability: "connected", state: "ready", transport: config.type, tools: 0 }] }));
      }
      else await invoke("mcp.runtime.mount", { sessionId: sessionId!, name, config });
      if (epoch === generation.current) { setMountOpen(false); if (!preview) setRefreshRevision(value => value + 1); }
    } catch (cause) { if (epoch === generation.current) setMountError(hostErrorMessage(cause, t("mcpRuntime.mountFailed"))); }
    finally { if (epoch === generation.current) setMounting(false); }
  };
  const serverAction = async (server: Server, action: "restart" | "unmount") => {
    const epoch = generation.current;
    if (preview) {
      setStatus(current => {
        if (!current) return current;
        if (action === "unmount") {
          return { ...current, total: current.total - 1, servers: current.servers.filter(row => row.name !== server.name) };
        }
        const servers = current.servers.map(row => {
          if (row.name !== server.name) return row;
          const { error: _error, ...restarted } = row;
          return { ...restarted, state: "ready" as const, availability: "connected" as const };
        });
        return { ...current, servers };
      });
    } else {
      await invoke(action === "restart" ? "mcp.runtime.restart" : "mcp.runtime.unmount", { sessionId: sessionId!, name: server.name });
      if (epoch === generation.current) setRefreshRevision(value => value + 1);
    }
  };
  const canRead = preview || (available && !!sessionId);
  const canMount = preview || (canRead && dynamicAvailable && status?.available === true);
  const servers = status?.available ? status.servers : [];
  const ready = servers.filter((server) => server.state === "ready").length;
  const pending = servers.filter((server) => server.state === "pending").length;
  const attention = servers.length - ready - pending;
  const toolCount = servers.reduce((sum, server) => sum + server.tools, 0);
  const filtered = servers.filter((server) => {
    const matchesState = filter === "all" || (filter === "attention" ? server.state === "failed" || server.state === "disconnected" : server.state === filter);
    const text = [server.name, server.source?.providerName, ...(server.toolInfo?.map((tool) => `${tool.name} ${tool.mcpToolName} ${tool.description ?? ""}`) ?? [])].join(" ").toLowerCase();
    return matchesState && text.includes(search.trim().toLowerCase());
  });
  const overall = !status?.available ? (zh ? "状态未知" : "Readiness unknown") : status.ready ? (zh ? "全部就绪" : "All ready") : status.settled ? (zh ? "存在不可用连接" : "Some connections unavailable") : (zh ? "仍在等待" : "Still waiting");

  return (
    <section className="runtime-catalog-pane runtime-mcp-pane" lang={zh ? "zh-CN" : "en"} aria-label={zh ? "Runtime MCP 就绪状态" : "Runtime MCP readiness"}>
      <CatalogHeading title={zh ? "会话连接" : "Session connections"} scope={zh ? "MCP · 当前 Runtime" : "MCP · Current Runtime"}
        demo={preview && marks ? (zh ? "演示" : "Demo") : undefined}
        description={zh ? "查看当前会话的实际连接、工具就绪状态与授权。" : "Live connections, tool readiness, and authorization in this session."}
        actions={<><button type="button" className="btn small primary" disabled={!canMount} onClick={() => { setMountError(""); setMountOpen(true); }}>{t("mcpRuntime.openMount")}</button><button type="button" className="btn small outline" disabled={!canRead || refreshing} onClick={() => preview ? setStatus((current) => current ?? getPreviewMcpRuntime(zh)) : setRefreshRevision((value) => value + 1)}><Icon name="refresh" extra="xs" />{refreshing ? (zh ? "刷新中…" : "Refreshing…") : (zh ? "刷新连接状态" : "Refresh connections")}</button></>} />
      {mountOpen ? <McpMountForm busy={mounting} error={typeof mountError === "string" ? mountError : t(mountError.key, mountError.params)} demo={preview && marks} onMount={mount} onCancel={() => setMountOpen(false)} /> : null}
      {error ? <p className="runtime-catalog-notice error" role="alert"><Icon name="alert-c" extra="xs" /><span>{error}{status ? (zh ? " · 下方保留上次读取的状态。" : " · The last observed status is shown below.") : ""}</span></p> : null}
      {status?.available ? <>
        <div className="runtime-mcp-overview">
          <div className="runtime-mcp-overview-title"><span className={`runtime-mcp-state ${error ? "state-disconnected" : status.ready ? "state-ready" : status.settled ? "state-failed" : "state-pending"}`}><span aria-hidden="true" />{error ? (zh ? "等待刷新" : "Awaiting refresh") : overall}</span><span className="runtime-mcp-startup"><Icon name="clock" extra="xs" />{zh ? "启动等待" : "Startup wait"}<code>{status.startupTimeoutMs === 0 ? (zh ? "等待全部连接" : "Wait for all") : `${status.startupTimeoutMs} ms`}</code></span></div>
          <p className="runtime-mcp-sharing" data-shared={status.shared || undefined}><Icon name="network" extra="xs" />{status.shared === undefined ? (zh ? "共享策略未知" : "Sharing policy unknown") : status.shared ? (zh ? "已启用共享 MCP" : "Shared MCP enabled") : (zh ? "使用私有 MCP 连接" : "Private MCP connections")}{status.idleStopMinutes === undefined ? "" : zh ? ` · 空闲 ${status.idleStopMinutes} 分钟后停止` : ` · Stop after ${status.idleStopMinutes} idle minutes`}</p>
          <div className="runtime-mcp-metrics">
            <div className="runtime-mcp-metric"><strong>{ready}<small> / {servers.length}</small></strong><span>{zh ? "已就绪服务器" : "Servers ready"}</span></div>
            <div className="runtime-mcp-metric"><strong>{toolCount}</strong><span>{zh ? "已加载工具" : "Loaded tools"}</span></div>
            <div className="runtime-mcp-metric pending"><strong>{pending}</strong><span>{zh ? "正在连接" : "Connecting"}</span></div>
            <div className="runtime-mcp-metric attention"><strong>{attention}</strong><span>{zh ? "需要关注" : "Needs attention"}</span></div>
          </div>
          {servers.length ? <div className="runtime-mcp-readiness-track" aria-hidden="true">{([["ready", ready], ["pending", pending], ["attention", attention]] as const).map(([state, count]) => <span key={state} className={`state-${state}`} style={{ "--server-share": `${count / servers.length * 100}%` } as CSSProperties} />)}</div> : null}
        </div>
        <div className="runtime-mcp-toolbar">
          <div className="runtime-catalog-filters" aria-label={zh ? "连接状态筛选" : "Filter connection state"}>{([["all", zh ? "全部" : "All", servers.length], ["ready", zh ? "已就绪" : "Ready", ready], ["pending", zh ? "连接中" : "Connecting", pending], ["attention", zh ? "需关注" : "Attention", attention]] as const).map(([value, label, count]) => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label}<span>{count}</span></button>)}</div>
          <div className="runtime-catalog-search"><Icon name="search" extra="xs" /><input type="search" aria-label={zh ? "筛选会话服务器或工具" : "Filter session servers or tools"} placeholder={zh ? "搜索服务器或工具…" : "Search servers or tools…"} value={search} onChange={(event) => setSearch(event.target.value)} /></div>
        </div>
        {filtered.length ? <div className="runtime-mcp-rows">
          <div className="runtime-mcp-columns" aria-hidden="true"><span>{zh ? "服务器 / 连接方式" : "Server / transport"}</span><span>{zh ? "会话状态" : "Session status"}</span><span>{zh ? "工具" : "Tools"}</span><span>{zh ? "连接操作" : "Connection actions"}</span></div>
          {filtered.map((server, index) => <ServerRow key={`${preview ? "preview" : sessionId}-${server.name}`} server={server} paneId={`${paneId}-${index}`} zh={zh} props={props} preview={preview} authAvailable={authAvailable} onComplete={onComplete} onRestart={restartAvailable || preview ? () => serverAction(server, "restart") : undefined} onUnmount={() => serverAction(server, "unmount")} enableOriginal={async () => {
            if (preview) {
              setStatus(old => old && ({ ...old, servers: old.servers.map(row => { if (row.name !== server.name) return row; const { replacedByBuiltin, ...original } = row; return { ...original, state: "ready" }; }) }));
              return;
            }
            try {
              const handle = await client.command("mcp.setEnabled", { name: server.name, enabled: true, scope: server.source?.level === "project" ? "project" : "user" });
              await waitReceipt(client, handle.requestId);
              setRefreshRevision(value => value + 1);
            } catch (cause) { setError(hostErrorMessage(cause, zh ? "未能启用原版连接" : "Could not enable original connection")); }
          }} />)}
        </div> : <CatalogEmpty icon="plug" title={servers.length ? (zh ? "没有匹配的连接" : "No matching connections") : (zh ? "当前会话没有 MCP 服务器" : "No MCP servers in this session")}>{servers.length ? (zh ? "调整状态筛选或搜索关键词。" : "Try another status filter or search term.") : (zh ? "添加服务器配置后，在新会话中加载。" : "Add a server configuration, then load it in a new session.")}</CatalogEmpty>}
        <footer className="runtime-catalog-footnote"><Icon name="pulse" extra="xs" /><span>{zh ? "会话状态自动更新。服务器配置页的连接测试是独立探测。" : "Session status updates automatically. Configuration tests are separate probes."}</span>{status.total > servers.length ? <span>{zh ? `显示 ${servers.length} / ${status.total} 个服务器` : `Showing ${servers.length} of ${status.total} servers`}</span> : null}</footer>
      </> : <CatalogEmpty icon={canRead && !status ? "pulse" : "plug"} title={status ? (zh ? "本会话未启用 MCP" : "MCP is not active in this session") : canRead ? (error ? (zh ? "连接状态暂不可用" : "Connection status unavailable") : (zh ? "读取会话连接…" : "Reading session connections…")) : (zh ? "连接活动会话后可用" : "Connect an active session")}>{status ? (zh ? "MCP 可能尚未初始化或已禁用。服务器配置仍可在另一页签管理。" : "MCP may be disabled or uninitialized. Server configurations are available in the other tab.") : canRead ? (zh ? "读取当前 Runtime 的实际工具就绪状态。" : "Read the actual tool readiness from the current Runtime.") : (zh ? "连接后可查看实际状态，并重新授权或重连服务器。" : "Read live status, re-authorize, or reconnect servers once a session is connected.")}</CatalogEmpty>}
    </section>
  );
}
