import { usePreviewMode } from "./preview/PreviewContext";
import { useExecutionTarget } from "./workspaces/ExecutionTargets";
import { readTerminalTypography, readXtermTheme, applyTheme } from "./terminalTheme";
import { useAppSettings } from "./settings/appSettings";
import { useTerminalSessions, type TerminalSessions, type TerminalSession as Session, type TerminalScreenHost as Host } from "./terminalSessions";
import { TerminalGraphicView } from "./TerminalGraphicView";
import { TerminalRecordingControls } from "./recordings/TerminalRecordingControls";
import { useSurfaceDocument } from "./dock/SurfaceContext";
import { useTerminalSurfaceMenu } from "./TerminalContextMenu";
import { registerTerminalBrowserLinks } from "./browser/terminalBrowserLinks";
import { useTmuxPanel } from "./tmux/TmuxPanel";
/**
 * Desktop-chrome integrated shell. Uses `window.ompStudioTerminal` when the
 * Electron preload is present; otherwise shows an honest unavailable state.
 * This is not Runtime TUI attach and does not talk to the Host contract.
 */

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { Icon } from "./icons";
import { useI18n } from "./i18n";
import { useHostControl } from "./web/controlState";

/** 每个终端的回滚行数。乘以同时存在的终端数就是本面板的内存底数。 */
const TERMINAL_SCROLLBACK_LINES = 1_000;

export type TerminalPaneHandle = {
  create: () => void;
  available: boolean;
};

export const TerminalPane = forwardRef<TerminalPaneHandle, { visible: boolean; workspaceId?: string | undefined; sessionId?: string | undefined; conversationId?: string | undefined }>(function TerminalPane(
  { visible, workspaceId, sessionId, conversationId },
  ref,
) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const api = globalThis.ompStudioTerminal;
  const executionTarget = useExecutionTarget();
  const { preview } = usePreviewMode();
  const targetId = preview ? null : executionTarget.id;
  const hostControl = useHostControl();
  const { store, sessions: allSessions, restoring, graphics, graphicsErrors, notices, controlMode } = useTerminalSessions();
  const ownerKey = JSON.stringify([targetId, workspaceId ?? null, conversationId ?? sessionId ?? null]);
  const sessions = allSessions.filter(session => session.kind !== "tmux-pane" && session.targetId === targetId && (conversationId
    ? session.conversationId === conversationId || !session.conversationId && !!api?.persistent && session.workspaceId === workspaceId && session.sessionId === sessionId
    : session.workspaceId === workspaceId && session.sessionId === sessionId));
  const [activeId, setActiveId] = useState<string | null>(() => store.activeIds.get(ownerKey) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const bootstrapped = useRef(sessions.length > 0);
  const createLock = useRef(false);
  const targetStatus = executionTarget.inventory.statuses.find(status => status.id === executionTarget.id);
  const canCreate = targetId ? (targetStatus?.state === "connected" && !targetStatus.operation) : hostControl;
  const selectSession = (id: string): void => { store.activeIds.set(ownerKey, id); setActiveId(id); };
  const tmuxPanel = useTmuxPanel({ targetId, workspaceId, ownerKey, connected: canCreate, cwd: sessions[0]?.cwd ?? executionTarget.inventory.profiles.find(profile => profile.id === targetId)?.lastDirectory ?? "", activeId, select: selectSession, visible, onError: setError });
  useEffect(() => { setActiveId(store.activeIds.get(ownerKey) ?? sessions[0]?.id ?? null); bootstrapped.current = sessions.length > 0; }, [ownerKey, allSessions, store]);

  const createSession = useCallback(async () => {
    if (!api || createLock.current || !canCreate) return;
    createLock.current = true;
    bootstrapped.current = true;
    setCreating(true);
    setError(null);
    try { setActiveId(await store.create(targetId, workspaceId, sessionId, conversationId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { createLock.current = false; setCreating(false); }
  }, [api, store, workspaceId, sessionId, targetId, conversationId, canCreate]);

  useImperativeHandle(ref, () => ({ create: () => { void createSession(); }, available: api !== undefined && canCreate }), [api, canCreate, createSession]);
  useEffect(() => {
    if (!api || bootstrapped.current || !visible || !canCreate || (!targetId && restoring)) return;
    bootstrapped.current = true;
    void createSession();
  }, [api, visible, canCreate, createSession, targetId, restoring]);

  if (!api && !preview) {
    return (
      <div className="empty">
        <Icon name="terminal" extra="lg" />
        <p>{t("terminal.desktopOnly")}</p>
        <p className="muted small">{t("terminal.desktopOnlyDetail")}</p>
      </div>
    );
  }

  const active = sessions.find((session) => session.id === activeId) ?? sessions[0] ?? null;

  return (
    <div className="term-layout">
      <div className="term-list" role="listbox" aria-label={t("terminal.listAria")}>
        {sessions.map((session) => {
          const selected = !tmuxPanel.selected && session.id === active?.id;
          return (
            <div
              key={session.id}
              className={`term-item${selected ? " active" : ""}${session.status === "ended" ? " ended" : ""}`}
              role="option"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              onClick={() => selectSession(session.id)}
            >
              <span className="ti-icon" aria-hidden="true">
                <Icon name="terminal" extra="sm" />
              </span>
              <span className="ti-main">
                <span className="ti-name ellipsis">{session.name}</span>
                <span className="ti-sub">{session.status === "ended" ? t("terminal.statusEnded") : t("terminal.statusRunning")}</span>
              </span>
              <span className="ti-badge gray">
                YOU<span className="sr-only"> {t("terminal.userCreated")}</span>
              </span>
              <button className="icon-btn small" type="button" aria-label={zh ? `关闭终端 ${session.name}` : `Close terminal ${session.name}`} onClick={event => { event.stopPropagation(); void store.remove(session.id).catch(cause => setError(String(cause))); }}><Icon name="x" extra="sm" /></button>
            </div>
          );
        })}
        {tmuxPanel.list}
        <button className="term-new" type="button" disabled={!api || creating || !canCreate} onClick={() => void createSession()}>
          <Icon name="plus" extra="sm" />
          {t("terminal.newTerminal")}
        </button>
        {tmuxPanel.entry}
      </div>
      <div className="term-view">
        {tmuxPanel.selected ? <>{tmuxPanel.toolbar}{error ? <p className="tmux-banner" role="alert">{error}</p> : null}</> : active ? (
          <>
            <div className="term-cwd">
              <Icon name="folder" extra="sm" />
              <span className="ellipsis">{active.cwd}</span>
              {active.status === "ended" ? (
                <span className="chip gray xs" style={{ marginLeft: "auto" }}>
                  {t("terminal.statusEnded")}
                </span>
              ) : (
                <span className="chip green xs" style={{ marginLeft: "auto" }}>
                  {active.name}
                </span>
              )}
            </div>
            {active.targetId ? <p className="muted small">{zh ? "SSH 终端暂不支持本机录制；关闭标签会结束该终端。" : "Local recording is not supported on SSH terminals; closing this tab ends the session."}</p> : api ? <TerminalRecordingControls key={active.id} api={api} id={active.id} visible={visible} ended={active.status === "ended"} workspaceId={active.workspaceId} sessionId={active.sessionId} /> : null}
            {error ? <p role="alert" className="muted small">{error}</p> : null}
            {notices[active.id] ? <p role="status" className="muted small">{notices[active.id] === "host-replay-truncated" ? (zh ? "已显示最近的终端输出，较早输出已移出回放缓存。" : "Showing recent terminal output. Earlier output has left the replay buffer.") : notices[active.id]}</p> : null}
            {controlMode[active.id] && api ? <div role="status" className="muted small">
              <p>{t("terminal.tmux.controlNotice")}</p>
              <button type="button" className="btn" onClick={() => void api.write(active.id, "\n").catch(cause => setError(String(cause)))}>{t("terminal.tmux.exitControl")}</button>
            </div> : null}
            {(graphics[active.id]?.length || graphicsErrors[active.id]) ? <div style={{ maxHeight: 240, overflow: "auto" }} aria-label={zh ? "终端图片" : "Terminal images"}>
              {graphics[active.id]?.map((image, index) => <TerminalGraphicView key={index} image={image} />)}
              {graphicsErrors[active.id] ? <p role="status">{graphicsErrors[active.id]}</p> : null}
            </div> : null}
            {api ? (
              <div className="term-screens">
                {sessions.map((session) => (
                  <XtermScreen
                    key={session.id}
                    session={session}
                    api={api}
                    hosts={store.hosts}
                    store={store}
                    active={visible && session.id === active.id}
                  />
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <div className="empty">
            <Icon name="terminal" extra="lg" />
            <p>{creating ? t("terminal.starting") : t("terminal.noSessions")}</p>
            {error ? <p className="muted small">{error}</p> : <p className="muted small">{t("terminal.clickToStart")}</p>}
          </div>
        )}
        {tmuxPanel.screens}
      </div>
      {tmuxPanel.dialogs}
    </div>
  );
});

function XtermScreen({
  session,
  api,
  hosts,
  store,
  active,
}: {
  session: Session;
  api: NonNullable<typeof globalThis.ompStudioTerminal>;
  hosts: Map<string, Host>;
  store: TerminalSessions;
  active: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const hoveredLink = useRef<string | null>(null);
  const document = useSurfaceDocument();
  const { settings } = useAppSettings();
  const controlling = useHostControl();
  const writable = session.targetId !== null || !api.persistent || controlling;
  const reported = useRef<{ host: Host; cols: number; rows: number } | null>(null);
  const reportSize = (host: Host) => {
    if (!writable) { reported.current = null; return; }
    const { cols, rows } = host.term;
    const last = reported.current;
    if (last?.host === host && last.cols === cols && last.rows === rows) return;
    const size = reported.current = { host, cols, rows };
    void api.resize(session.id, cols, rows).catch(() => { if (reported.current === size) reported.current = null; });
  };
  const { onContextMenu, bindTerminal, menu } = useTerminalSurfaceMenu({
    getTerminal: () => hosts.get(session.id)?.term,
    hoveredLink,
    behavior: settings.terminalRightClickBehavior,
    writable,
    ended: session.status === "ended",
    visible: active,
  });

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    let host = hosts.get(session.id);
    if (host === undefined) {
      const term = new Terminal({
        convertEol: true,
        disableStdin: session.status === "ended",
        cursorBlink: session.status !== "ended",
        ...readTerminalTypography(),
        lineHeight: 1.3,
        theme: readXtermTheme(),
        allowProposedApi: false,
        // xterm 的默认值也是 1000，写出来是为了让这条上限有据可查：回滚缓冲乘以
        // 同时存在的终端数就是这个面板的内存底数。
        scrollback: TERMINAL_SCROLLBACK_LINES,
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(node);
      term.onData((data) => {
        void api.write(session.id, data).catch(() => {});
      });
      host = { term, fit };
    } else if (termParentMissing(host.term, node)) {
      node.appendChild(host.term.element ?? node);
      // xterm's public open() updates its browser-window services after adoption.
      host.term.open(node);
    }
    // Register the host and hand over the backlog that arrived while it was
    // missing: the store writes it in order and credits Main per written batch
    // (it deliberately does not acknowledge queued-but-unwritten output).
    store.attachHost(session.id, host);

    host.term.options.disableStdin = session.status === "ended" || !writable;
    host.term.options.cursorBlink = session.status !== "ended" && writable;
    const unbindShortcuts = bindTerminal(host.term);
    const links = registerTerminalBrowserLinks(host.term, url => { hoveredLink.current = url; });
    const observer = new MutationObserver(() => applyTheme(host.term));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    return () => {
      observer.disconnect();
      links.dispose();
      unbindShortcuts();
    };
  }, [api, hosts, store, session.id, session.status, document, writable, bindTerminal]);

  useEffect(() => {
    const host = hosts.get(session.id);
    if (!host) return;
    applyTheme(host.term);
    const node = containerRef.current;
    let disposed = false;
    const fit = () => {
      if (disposed || !active || !node || node.clientWidth === 0 || node.clientHeight === 0) return;
      host.fit?.fit();
      reportSize(host);
    };
    const frame = requestAnimationFrame(fit);
    void document.fonts?.ready.then(fit);
    return () => { disposed = true; cancelAnimationFrame(frame); };
  }, [active, api, hosts, session.id, settings.terminalFontFamily, settings.terminalFontSize, document, writable]);

  useEffect(() => {
    const host = hosts.get(session.id);
    const node = containerRef.current;
    if (!host || !node || !active) return;
    const sync = (): void => {
      try {
        host.fit?.fit();
        reportSize(host);
      } catch {
        // Fit can throw while the panel is mid-collapse.
      }
    };
    const frame = requestAnimationFrame(() => { sync(); host.term.focus(); });
    let resizeFrame = 0;
    const ro = new ResizeObserver(() => {
      if (resizeFrame) cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(sync);
    });
    ro.observe(node);
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(resizeFrame);
      ro.disconnect();
    };
  }, [active, api, hosts, session.id, writable]);

  return <><div className="term-xterm" ref={containerRef} hidden={!active} onContextMenu={onContextMenu} />{menu}</>;
}

function termParentMissing(term: Terminal, node: HTMLDivElement): boolean {
  return term.element !== undefined && term.element !== null && term.element.parentElement !== node;
}
