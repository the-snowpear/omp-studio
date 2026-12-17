import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type PointerEvent } from "react";
import { CHAT_WORKSPACE_ID } from "@omp-studio/client-contract";
import { sessionComposerDraftBook } from "../../composer/draftStore";
import { dragConversation } from "../../conversationWorkspace/drag";
import { prefetchConversationPage } from "../../conversationWorkspace/projectReads";
import { useShellProps } from "../../conversationWorkspace/shellBridge";
import type { SidebarDirectory } from "../../conversationWorkspace/useDirectory";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { motionMs } from "../../motion";
import { sessionSwitchPerformance } from "../../sessionSwitchPerformance";
import { SessionPathRow } from "../SessionPathRow";
import { ConversationDirectoryHub } from "./directoryHub";
import { ConversationThreadRow, DirectoryClock } from "./ConversationThreadRow";
import { DirectoryRowMenu } from "./DirectoryRowMenu";
import { DirectoryTitles } from "./DirectoryTitles";
import { OfflineBannerRow } from "./OfflineBannerRow";
import { ProjectHeaderRow } from "./ProjectHeaderRow";
import { BranchLines, indent } from "./RowControls";
import { DIRECTORY_ROW_HEIGHT, useDirectoryRows } from "./useDirectoryRows";
import type { ProjectDirectoryStore } from "./projectStore";
import type { DirectoryBodyRow, ProjectHeaderRow as Header, UnifiedConversationRow } from "./types";
import type { DirectoryActions, DirectoryEvents, MenuAnchor } from "./view";

type Feedback = { key: string; message: "openTargetHistoryFailed" | "remoteHistoryConnectFailed" | "actionFailed" };
type Props = { directory: SidebarDirectory; actions: DirectoryActions };

function wireKeys(row?: DirectoryBodyRow) {
  return new Set(row ? [...row.wireColumns.map(column => column.key), row.rowKey] : []);
}

function highlight(root: HTMLElement, attribute: string, keys: ReadonlySet<string>) {
  for (const line of root.querySelectorAll<HTMLElement>("[data-wire-key]")) {
    line.toggleAttribute(attribute, keys.has(line.dataset.wireKey!));
  }
}

export const ConversationDirectory = memo(function ConversationDirectory({ directory, actions }: Props) {
  useLayoutEffect(() => { sessionSwitchPerformance.mark("directory.commit"); });
  const { t, resolvedLanguage } = useI18n();
  const real = directory instanceof ConversationDirectoryHub ? directory : undefined;
  const list = useRef<HTMLDivElement>(null);
  const rows = useSyncExternalStore(directory.subscribe, directory.getRows);
  const time = useSyncExternalStore(directory.subscribeClock, directory.getTime);
  const { memory } = directory;
  const arrived = useSyncExternalStore(memory.subscribe, () => memory.snapshot().arrived);
  const [menu, setMenu] = useState<MenuAnchor>();
  const close = useCallback(() => setMenu(undefined), []);
  const [previewPath, setPreviewPath] = useState<string>();
  const [previewSize, setPreviewSize] = useState<{ key: string; height: number }>();
  const previewNode = useRef<HTMLDivElement | null>(null);
  const [focused, setFocused] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [pending, setPending] = useState<string>();
  const [error, setError] = useState<Feedback>();
  const request = useRef(0);
  const cancelPress = useRef<(() => void) | undefined>(undefined);
  const hovered = useRef<string | undefined>(undefined);
  const { layout, visible, virtual, beginToggle, markScrolling, offset } = useDirectoryRows(list, rows, {
    focused, menu: menu?.target.rowKey, dragging, previewPath,
    previewHeight: previewPath !== undefined && previewSize?.key === previewPath ? previewSize.height : undefined,
    error: error?.key, arrived,
  }, actions.workspace?.sidebarScrollTop ?? 0);

  useEffect(() => () => {
    request.current++;
    cancelPress.current?.();
  }, [directory]);
  useEffect(() => {
    if (!arrived) return;
    const timer = window.setTimeout(() => memory.settle(arrived), motionMs("flash"));
    return () => window.clearTimeout(timer);
  }, [memory, arrived]);

  const wireHover = (key?: string) => {
    const index = key === undefined ? undefined : layout.indices.get(key);
    const row = index === undefined ? undefined : layout.items[index];
    hovered.current = key;
    highlight(list.current!, "data-wire-hot", wireKeys(row?.kind === "thread" || row?.kind === "path" ? row : undefined));
  };
  useLayoutEffect(() => {
    if (!previewPath) {
      setPreviewSize(undefined);
      return;
    }
    const node = previewNode.current;
    if (!node) return;
    const measure = () => {
      const height = Math.ceil(node.getBoundingClientRect().height);
      if (height > DIRECTORY_ROW_HEIGHT) {
        setPreviewSize(current =>
          current?.key === previewPath && current.height === height ? current : { key: previewPath, height },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [previewPath, resolvedLanguage, rows, visible, error?.key]);
  useLayoutEffect(() => {
    const keys = new Set<string>();
    for (const project of directory.getSnapshot()) for (const key of project.activeWireKeys) keys.add(key);
    highlight(list.current!, "data-wire-active", keys);
    if (hovered.current) wireHover(hovered.current);
  }, [directory, visible, rows]);

  const anchorRow = menu && directory.getProject(menu.target.targetId, menu.target.workspaceId)?.getRow(menu.target.rowKey);
  const menuRow = menu && anchorRow && "capabilities" in anchorRow && anchorRow.capabilities === menu.target.capabilities
    && anchorRow.sessionId === menu.target.sessionId && anchorRow.historyId === menu.target.historyId
    && anchorRow.threadId === menu.target.threadId && anchorRow.draftId === menu.target.draftId
    && (anchorRow.kind !== "thread" || anchorRow.lifecycle !== "Archiving") ? anchorRow : undefined;
  useLayoutEffect(() => {
    if (menu && !menuRow) close();
    if (focused && !layout.indices.has(focused)) setFocused(undefined);
    if (previewPath && !layout.indices.has(previewPath)) setPreviewPath(undefined);
    if (error && !layout.indices.has(error.key)) setError(undefined);
  }, [menu, menuRow, close, focused, previewPath, error, layout]);

  const perform = (key: string, work: () => void | Promise<unknown>, message: Feedback["message"], busy: boolean) => {
    const current = ++request.current;
    setError(undefined);
    setPending(busy ? key : undefined);
    const failed = () => { if (current === request.current) setError({ key, message }); };
    try {
      const result = work();
      if (result) void result.catch(failed).finally(() => { if (current === request.current) setPending(undefined); });
      else setPending(undefined);
    } catch { failed(); setPending(undefined); }
  };
  const reconnect = (header: Header, key: string) => {
    if (!real || header.targetId === null) return;
    const id = header.targetId;
    perform(key, () => real.reconnect(id), "remoteHistoryConnectFailed", true);
  };
  const events = useShellProps<DirectoryEvents>({
    invoke(action, target) {
      close();
      setPreviewPath(undefined);
      const opening = action === "open" || action === "switch";
      const cached = target.capabilities.connection !== "connected";
      if (opening && !cached && target.sessionId) directory.markViewed({ ...target, sessionId: target.sessionId });
      perform(target.rowKey, () => actions.run(action, target),
        opening ? "openTargetHistoryFailed" : "actionFailed", cached || (opening && !!target.targetId));
    },
    menu(event, target) {
      event.preventDefault();
      const pointer = event.type === "contextmenu";
      const trigger = event.currentTarget;
      const point = pointer && (event.clientX || event.clientY) ? { x: event.clientX, y: event.clientY } : null;
      setMenu(current => !pointer && current?.target.rowKey === target.rowKey ? undefined : { target, trigger, point });
    },
    toggle(header) {
      const project = directory.getProject(header.targetId, header.workspaceId)!;
      beginToggle(header);
      directory.toggle(project);
    },
    fold(row) {
      if (row.foldKey) memory.toggleFolded(row.foldKey, row.folded);
    },
    previewPath: setPreviewPath,
    press(event, row) {
      if (event.button !== 0) return;
      cancelPress.current?.();
      const { workspace } = actions;
      const { targetId, workspaceId, sessionId, threadId, historyId, draftId, sessionKind, title } = row;
      const client = real?.getTarget(targetId)?.client;
      const controller = new AbortController();
      const owner = event.currentTarget.ownerDocument.defaultView!;
      const { clientX, clientY } = event;
      const finish = () => {
        controller.abort();
        owner.removeEventListener("pointercancel", finish);
        owner.removeEventListener("pointerup", finish);
        owner.removeEventListener("blur", finish);
        owner.removeEventListener("pointermove", move);
        owner.removeEventListener("keydown", escape);
        setDragging(undefined);
        cancelPress.current = undefined;
      };
      const escape = (e: KeyboardEvent) => { if (e.key === "Escape") finish(); };
      const move = (e: globalThis.PointerEvent) => {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6) return;
        controller.abort();
        owner.removeEventListener("pointermove", move);
      };
      cancelPress.current = finish;
      owner.addEventListener("pointercancel", finish);
      owner.addEventListener("pointerup", finish);
      owner.addEventListener("blur", finish);
      owner.addEventListener("pointermove", move);
      owner.addEventListener("keydown", escape);
      if (client && sessionId && row.lifecycle === "Persisted") prefetchConversationPage(client, workspaceId, sessionId, controller.signal);
      if (!workspace) return;
      setDragging(row.rowKey);
      const draft = draftId && sessionComposerDraftBook(real ? targetId : null, !real).getRecord(draftId);
      const ref = { targetId: real ? targetId : null, workspaceId, sessionKind,
        ...(draft && row.lifecycle === "Draft" ? { draftId, noContextFiles: draft.noContextFiles, chatSystemPrompt: draft.chatSystemPrompt } : {}),
        ...(real ? { sessionId, threadId, historyId } : { previewProjectId: workspaceId, previewThreadId: threadId ?? "t0" }) };
      dragConversation(event, workspace, { ref, title }, resolvedLanguage === "zh");
    },
  });

  const over = (event: PointerEvent<HTMLDivElement>) => {
    const key = (event.target as HTMLElement).closest<HTMLElement>("[data-dir-key]")?.dataset.dirKey;
    if (hovered.current !== key) wireHover(key);
  };
  const inspections = new Map<ProjectDirectoryStore, UnifiedConversationRow[]>();
  const content = visible.map(({ index, start, size, key }) => {
    const row = layout.items[index]!;
    const body = row.kind === "path" || row.kind === "thread" ? row : undefined;
    const store = "workspaceId" in row ? directory.getProject(row.targetId, row.workspaceId)! : undefined;
    const snapshot = store?.getSnapshot();
    const header = snapshot?.headerRow;
    const menuOpen = menuRow?.rowKey === key;
    const pendingHere = pending === key;
    const failed = error?.key === key;
    const chat = header?.workspaceId === CHAT_WORKSPACE_ID;
    if (real && store && row.kind === "thread" && row.sessionId && row.capabilities.connection === "connected"
      && virtual.range && index >= virtual.range.startIndex && index <= virtual.range.endIndex) {
      const group = inspections.get(store) ?? [];
      group.push(row);
      inspections.set(store, group);
    }
    function renderItem() {
      switch (row.kind) {
        case "section":
          return <div className="sb-section-head"><h2 id="sbProjectsTitle">{t("shell.projectAndChat")}</h2>
            <div className="sb-head-actions"><button className="icon-btn" type="button" data-tip={t("nav.createProject")}
              aria-label={t("nav.createProject")} onClick={actions.createProject}><Icon name="plus" extra="sm" /></button></div></div>;
        case "no-projects":
          return <div className="directory-empty"><p>{t(actions.loading ? "common.loading" : "home.noRecentProjects")}</p>
            {!actions.loading && <button type="button" className="btn small outline" onClick={actions.pickProject}>
              <Icon name="folder-open" extra="sm" />{t("home.openLocalFolder")}</button>}</div>;
        case "project-head":
          return <ProjectHeaderRow row={row} events={events} running={snapshot!.runningCount} waiting={snapshot!.waitingCount}
            menuOpen={menuOpen} pending={pendingHere} />;
        case "thread":
          return <ConversationThreadRow store={store!} rowKey={row.rowKey} events={events} pending={pendingHere} menuOpen={menuOpen}
            arrived={!!arrived && row.foldKey === arrived} draggable={!!actions.workspace} />;
        case "path":
          return <SessionPathRow row={row} expanded={row.rowKey === previewPath} events={events} menuOpen={menuOpen} />;
        case "offline":
          return <OfflineBannerRow header={header!} pending={pendingHere} onConnect={() => row.connection === "offline-cached"
            ? events.invoke("open", header!) : reconnect(header!, row.rowKey)} />;
        case "more":
          return <button type="button" className="load-more" onClick={() => directory.loadMore(store!)}
            aria-label={t("sidebar.expandMoreLabel", { count: row.remainingFamilies })}>
            <Icon name="chevron-d" extra="sm" /><span>{t("sidebar.expandMore")}</span>
            <span className="lm-count">+{row.remainingFamilies}</span>
          </button>;
        case "status":
          if (row.status === "error") return <div className="sb-history-feedback" role="alert">{t("history.catalogUnavailable")}
            <button type="button" className="btn small outline" onClick={() => void real?.getTarget(row.targetId)?.reconcile(row.workspaceId)}>
              {t("common.retry")}</button></div>;
          return <div className="directory-empty">{t(row.status === "loading" ? "common.loading"
            : row.status === "unavailable" ? "sidebar.projectUnavailable" : "home.noRecentSessions")}</div>;
      }
    }
    const expandedPreview = row.kind === "path" && row.rowKey === previewPath;
    return <div key={key} data-dir-index={index} data-dir-key={key} data-kind={row.kind}
      data-preview-expanded={expandedPreview ? "" : undefined}
      data-workspace={header?.workspaceId} data-host={header?.targetId ?? undefined} data-chat={chat || undefined}
      className="directory-item" style={{
        transform: `translateY(${start}px)`,
        height: size,
        paddingInlineStart: body ? indent(body.depth) : undefined,
      }}>
      {body && <BranchLines row={body} />}
      {row.kind === "path" ? <div className="directory-path-body" ref={expandedPreview ? previewNode : undefined}>
        {renderItem()}
        {failed && <p className="sb-history-feedback" role="alert">{t(`sidebar.${error.message}`, { host: header?.project.badge?.name ?? "" })}</p>}
      </div> : <>
        {renderItem()}
        {failed && <p className="sb-history-feedback" role="alert">{t(`sidebar.${error.message}`, { host: header?.project.badge?.name ?? "" })}</p>}
      </>}
    </div>;
  });

  const chatEnd = visible.findIndex(({ index }) => {
    const item = layout.items[index]!;
    return !("workspaceId" in item) || item.workspaceId !== CHAT_WORKSPACE_ID;
  });
  const chatCount = chatEnd < 0 ? content.length : chatEnd;
  return <DirectoryClock.Provider value={time}>
    <div className="sb-scroll" id="projectList" ref={list} onPointerOver={over} onPointerLeave={() => wireHover()}
      onWheel={markScrolling} onTouchMove={markScrolling}
      onPointerDownCapture={event => { if (event.target === event.currentTarget) markScrolling(); }}
      onKeyDownCapture={event => { if (["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)) markScrolling(); }}
      onFocusCapture={event => setFocused(event.target.closest<HTMLElement>("[data-dir-key]")?.dataset.dirKey)}
      onBlurCapture={() => setFocused(undefined)}
      onScroll={event => {
        const element = event.currentTarget, top = element.scrollTop;
        offset.current = top;
        if (actions.workspace) actions.workspace.sidebarScrollTop = top;
        if (top < parseFloat(element.style.getPropertyValue("--sb-scroll-floor"))) element.style.setProperty("--sb-scroll-floor", `${top}px`);
      }}>
      <div className="sb-directory" style={{ height: virtual.getTotalSize() }}>
        {rows[0]?.workspaceId === CHAT_WORKSPACE_ID && <section id="chatSection" aria-label={t("pureChat.group")}>
          {content.slice(0, chatCount)}
        </section>}
        <section aria-label={t("shell.projectAndChat")}>{content.slice(chatCount)}</section>
      </div>
    </div>
    {[...inspections].map(([store, rows]) => {
      const client = real?.getTarget(store.targetId)?.client;
      return client && <DirectoryTitles key={store.getSnapshot().headerRow.rowKey} store={store} client={client} rows={rows} />;
    })}
    {menu && menuRow && <DirectoryRowMenu anchor={menu} row={menuRow} events={events} memory={memory}
      anchorStart={layout.positions[layout.indices.get(menuRow.rowKey)!]!.start}
      actions={actions} marks={!!directory.getProject(menuRow.targetId, menuRow.workspaceId)?.getSnapshot().headerRow.demoLabel} close={close} />}
  </DirectoryClock.Provider>;
});
