import { createContext, memo, useCallback, useContext, useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { SessionTitleMark } from "../../history/SessionTitleMark";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { MOTION_EASE, MOTION_MS, motionReduced } from "../../motion";
import { previewSessionTitle } from "../../preview/sessionTitlePreview";
import { sessionSwitchPerformance } from "../../sessionSwitchPerformance";
import { ThreadSpin } from "../ThreadSpin";
import { ThreadTrailingSlot } from "../ThreadTrailingSlot";
import { relativeThreadTime, resolveThreadTrailingState, trailingHoverMode, type ThreadTrailingState } from "../threadTrailing";
import type { ProjectDirectoryStore } from "./projectStore";
import { FoldButton, MoreButton } from "./RowControls";
import type { RowKey, UnifiedConversationRow } from "./types";
import type { DirectoryEvents } from "./view";

export const DirectoryClock = createContext(0);

function TimeSlot({ activeAt }: { activeAt: number }) {
  const { resolvedLanguage } = useI18n();
  const now = useContext(DirectoryClock);
  return <ThreadTrailingSlot state={{ kind: "time", label: relativeThreadTime(activeAt, resolvedLanguage === "zh", now) }} />;
}

function TrailingSlot({ state, activeAt }: { state: ThreadTrailingState; activeAt: number }) {
  const slot = useRef<HTMLSpanElement>(null);
  const previous = useRef(state.kind);
  useLayoutEffect(() => {
    const returning = previous.current === "completed" && state.kind === "time";
    previous.current = state.kind;
    if (!returning || motionReduced()) return;
    const fade = slot.current?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: MOTION_MS.base, easing: MOTION_EASE.out });
    return () => fade?.cancel();
  }, [state.kind]);
  return <span className="directory-trailing" data-status={state.kind} ref={slot}>
    {state.kind === "time" ? <TimeSlot activeAt={activeAt} /> : <ThreadTrailingSlot state={state} />}
  </span>;
}

function TitleMark({ row, store }: { row: UnifiedConversationRow; store: ProjectDirectoryStore }) {
  const subscribe = useCallback((notify: () => void) => store.subscribeRow(row.rowKey, notify), [store, row.rowKey]);
  const mark = useSyncExternalStore(subscribe, () => row.sessionId ? store.getTitleMark(row.sessionId) : undefined);
  const metadata = row.capabilities.source === "preview" ? previewSessionTitle(row.threadId ?? "", row.title) : mark;
  return <SessionTitleMark row={metadata} title={row.title} />;
}

export const ConversationThreadRow = memo(function ConversationThreadRow({ store, rowKey, events, pending, menuOpen, arrived, draggable }: {
  store: ProjectDirectoryStore; rowKey: RowKey; events: DirectoryEvents;
  pending: boolean; menuOpen: boolean; arrived: boolean; draggable: boolean;
}) {
  const { t } = useI18n();
  const subscribe = useCallback((notify: () => void) => store.subscribeRow(rowKey, notify), [store, rowKey]);
  const row = useSyncExternalStore(subscribe, () => store.getRow(rowKey));
  useLayoutEffect(() => { sessionSwitchPerformance.mark("directory.thread.commit"); });
  if (row?.kind !== "thread") return null;
  const { title, active, running, completed, wait, errored, lifecycle } = row;
  const archiving = lifecycle === "Archiving";
  const draft = lifecycle === "Draft";
  const cached = row.capabilities.connection === "offline-cached";
  const actions = !archiving && !cached;
  const status = resolveThreadTrailingState({
    wait, running, completed, archiving, unsentNewChat: draft, hasDraft: row.hasDraft,
  });
  const trailing = status.kind === "none" && row.historyId ? { kind: "time" as const, label: "" } : status;
  const description = cached ? t("sidebar.cachedReadOnly") : row.source ? t("sidebar.forkedFrom", { title: row.source.title }) : undefined;
  return <div className={["thread-row", wait && "has-wait", completed && "has-completed", errored && "has-error",
      archiving && "is-archiving", row.leaving && "is-leaving"].filter(Boolean).join(" ")}
    data-trailing-hover={trailingHoverMode(trailing)} data-menu-open={menuOpen || undefined}
    data-fork-arrive={arrived ? "" : undefined} data-cached={cached || undefined}
    data-lifecycle={lifecycle} data-status={trailing.kind} data-read-motion={!motionReduced() || undefined}
    onContextMenu={event => archiving ? event.preventDefault() : events.menu(event, row)}>
    {!archiving && <FoldButton row={row} events={events} />}
    <button className={active ? "thread active" : "thread"} type="button" aria-current={active ? "page" : undefined}
      aria-label={draft || !row.historyId ? title : undefined} aria-description={description}
      data-tip={cached ? description : undefined} disabled={archiving} aria-busy={archiving || pending || undefined}
      data-window-drag={actions && draggable ? "" : undefined}
      onPointerDown={event => { if (actions) events.press(event, row); }}
      onClick={() => { if (!pending) events.invoke("open", row); }}>
      <ThreadSpin running={running && !archiving && !cached} errored={errored} branch={row.forks ? row.folded ? "folded" : "open" : undefined} />
      {row.pinned && <span className="t-pin" role="img" aria-label={t("history.pinned")}><Icon name="pin" extra="sm" /></span>}
      <TitleMark row={row} store={store} />
      <span className="t-title"><span className="t-scroll">{title}</span></span>
      {pending ? <span className="spinner" role="status" aria-label={t("common.connecting")} />
        : <TrailingSlot state={trailing} activeAt={row.activeAt} />}
    </button>
    {actions && <span className="t-actions">
      <MoreButton row={row} events={events} open={menuOpen} />
      {!draft && (row.sessionId || row.threadId) && <button type="button" className="icon-btn" data-tip={t("history.archiveSession")}
        aria-label={t("history.archiveSession")} onClick={() => events.invoke("archive", row)}><Icon name="archive" extra="sm" /></button>}
    </span>}
  </div>;
});
