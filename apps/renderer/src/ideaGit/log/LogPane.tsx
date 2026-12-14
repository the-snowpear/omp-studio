import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitLogPage, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { commitDateLabel } from "./commitDate";
import { parseDecorations } from "./decorations";
import { GraphCell } from "./GraphCell";
import { laneRoom, restoredScrollTop, ROW_HEIGHT, type LogAnchor } from "./graphGeometry";
import { buildLogRows, type LogSelection } from "./logRows";
import { LOAD_AHEAD } from "./useIdeaGitLog";
import { LOG_COLUMNS, LOG_COLUMN_DEFAULTS, LOG_COLUMN_MIN, type LogColumn, type LogColumnWidths } from "../layout";

export interface LogPaneProps {
  /** 参与的单元，保持发现顺序。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 已经取到的提交。 */
  readonly page: IdeaGitLogPage;
  readonly loadingMore: boolean;
  readonly stalled: boolean;
  readonly loadMore: () => void;
  /** 选中的提交：单元加提交号。 */
  readonly selected: LogSelection | undefined;
  readonly onSelect: (selection: LogSelection) => void;
  /** 拖过之后的列宽；没拖过时按内容的宽窄自适应。 */
  readonly columns?: LogColumnWidths | undefined;
  readonly onColumns?: ((columns: LogColumnWidths | undefined) => void) | undefined;
}

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;

/**
 * [fork] 中栏：提交日志，一条合并了工作区里各个仓库的时间线（adrs/007）。固定行高的虚拟列表。
 * 参与的单元多于一个时带仓库列。每个提交行左边是提交图，右边是提交号、引用、说明、作者、日期。
 */
export function LogPane({ units, page, loadingMore, stalled, loadMore, selected, onSelect, columns, onColumns = () => undefined }: LogPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const doc = useSurfaceDocument();
  const baseId = useId();
  const headBox = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState<LogColumnWidths | undefined>(undefined);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const rows = useMemo(() => buildLogRows(units, page), [units, page]);
  const keys = useMemo(() => rows.map(row => row.key), [rows]);
  const byKey = useMemo(() => new Map(units.map(unit => [unit.key, unit])), [units]);
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => element, estimateSize: () => ROW_HEIGHT, overscan: 10, getItemKey: (index: number) => keys[index] ?? index });
  const items = virtual.getVirtualItems();
  const first = items[0]?.index ?? 0;
  const last = items[items.length - 1]?.index ?? -1;
  // 参与的单元多于一个时才有仓库列。
  const repositoryColumn = units.length > 1;
  const widths = draft ?? columns;
  // 拖过之后所有列都写死，最后补一段 1fr 吃掉剩下的宽；没拖过时照原来的自适应布局。
  const columnStyle = widths === undefined ? undefined : {
    "--idea-git-log-columns": `${widths.graph}px ${widths.hash}px ${repositoryColumn ? `${widths.repository}px ` : ""}${widths.summary}px ${widths.author}px ${widths.date}px minmax(0, 1fr)`,
  } as CSSProperties;
  const columnLabel = (column: LogColumn): string => t(`forkExt.ideaGit.logColumn.${column}`);
  const measureColumns = (): LogColumnWidths => {
    const result: Record<LogColumn, number> = { ...LOG_COLUMN_DEFAULTS };
    const node = head.current;
    if (node === null) return result;
    for (const column of LOG_COLUMNS) {
      const width = node.querySelector<HTMLElement>(`[data-column="${column}"]`)?.getBoundingClientRect().width;
      if (width !== undefined && width > 0) result[column] = Math.round(width);
    }
    return { ...result };
  };
  /** 每一列右边的那条手柄：拖动改这一列的宽，双击或回车回到自适应。 */
  const resizeColumn = (event: ReactPointerEvent<HTMLSpanElement>, column: LogColumn) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const startX = event.clientX;
    let next = draft ?? columns ?? measureColumns();
    const startWidth = next[column];
    handle.setPointerCapture(event.pointerId);
    handle.classList.add("dragging");
    doc.getSelection()?.removeAllRanges();
    const previousCursor = doc.body.style.cursor;
    const previousSelect = doc.body.style.userSelect;
    doc.body.style.cursor = "col-resize";
    doc.body.style.userSelect = "none";
    const move = (moveEvent: PointerEvent) => {
      moveEvent.preventDefault();
      next = { ...next, [column]: Math.max(LOG_COLUMN_MIN, Math.round(startWidth + moveEvent.clientX - startX)) };
      setDraft(next);
    };
    const up = () => {
      handle.classList.remove("dragging");
      doc.body.style.cursor = previousCursor;
      doc.body.style.userSelect = previousSelect;
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      onColumns(next);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const resetColumns = () => { setDraft(undefined); onColumns(undefined); };
  const keyResize = (event: KeyboardEvent<HTMLSpanElement>, column: LogColumn) => {
    if (event.key === "Enter") { event.preventDefault(); resetColumns(); return; }
    const step = event.key === "ArrowRight" ? 16 : event.key === "ArrowLeft" ? -16 : 0;
    if (step === 0) return;
    event.preventDefault();
    const base = draft ?? columns ?? measureColumns();
    const next = { ...base, [column]: Math.max(LOG_COLUMN_MIN, base[column] + step) };
    setDraft(next);
    onColumns(next);
  };

  // 记住最上面一行是哪一行、离顶部多远。列表被替换（取到更早的提交、刷新）时按行的键把滚动位置放回去：
  // 往前翻页后上面几行的泳道可能变，眼前的那一行不能跟着跳走。
  const anchor = useRef<LogAnchor | undefined>(undefined);
  const remember = () => {
    if (element === null) return;
    const index = Math.min(keys.length - 1, Math.max(0, Math.floor(element.scrollTop / ROW_HEIGHT)));
    anchor.current = { key: keys[index] ?? "", offset: index * ROW_HEIGHT - element.scrollTop, atTop: element.scrollTop <= 0 };
  };
  /** 标题行在滚动区外面：左右滚的时候跟着行一起走，纵向滚的时候留在顶上。 */
  const syncHead = (scroll: HTMLElement) => {
    const box = headBox.current, inner = head.current;
    if (box === null || inner === null) return;
    inner.style.width = `${Math.max(scroll.clientWidth, scroll.scrollWidth)}px`;
    box.scrollLeft = scroll.scrollLeft;
  };
  useLayoutEffect(() => {
    if (element !== null) syncHead(element);
  }, [element, columns, draft, repositoryColumn, rows.length]);
  useEffect(() => { remember(); });
  useLayoutEffect(() => {
    if (element === null) return;
    const top = restoredScrollTop(keys, anchor.current);
    if (top !== undefined && top !== element.scrollTop) element.scrollTop = top;
  }, [keys, element]);

  // 快到底部时取下一批。
  useEffect(() => {
    if (!page.hasMore || loadingMore || stalled || last < rows.length - LOAD_AHEAD) return;
    loadMore();
  }, [page.hasMore, last, rows.length, loadingMore, stalled, loadMore]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    const at = selected === undefined ? -1 : rows.findIndex(row => row.unit === selected.unit && row.commit.oid === selected.oid);
    // 没有选中：从最上面看得见的那一行出发。
    const from = at >= 0 ? at : first;
    const index = Math.min(rows.length - 1, Math.max(0, from + (event.key === "ArrowDown" ? 1 : -1)));
    const row = rows[index];
    if (row === undefined) return;
    onSelect({ unit: row.unit, oid: row.commit.oid });
    virtual.scrollToIndex(index, { align: "auto" });
  };

  if (rows.length === 0) return <div className="empty" role="status"><p>{t("forkExt.ideaGit.noCommits")}</p></div>;

  // 提交图的宽度按画出来的这几行算，和 IDEA 一样：整页里偶尔有一行泳道很多，不给它留着地方。
  // 但最多宽到把右边的文字挤出去为止：过滤以后一个提交可能连出上百条线，说明、作者、日期还得看得见。
  // 自定义属性不在 CSSProperties 的类型里。
  const lanes = Math.min(Math.max(1, ...items.flatMap(item => { const row = rows[item.index]; return row === undefined ? [] : [row.graphRow.through.length + 1]; })), laneRoom(virtual.scrollRect?.width, repositoryColumn));
  const laneStyle = { "--idea-git-lanes": lanes } as CSSProperties;
  const selectedKey = selected === undefined ? undefined : `${selected.unit}:${selected.oid}`;
  const resizeHandle = (column: LogColumn) => (
    <span
      className="idea-git-log-col-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={`${t("forkExt.ideaGit.resizeColumn")} ${columnLabel(column)}`}
      tabIndex={0}
      onPointerDown={event => resizeColumn(event, column)}
      onDoubleClick={resetColumns}
      onKeyDown={event => keyResize(event, column)}
    />
  );
  const columnCell = (column: LogColumn, label: string) => (
    <div className="idea-git-log-col" data-column={column}>
      <span className="idea-git-log-col-label">{label}</span>
      {resizeHandle(column)}
    </div>
  );
  return (
    <div className="idea-git-log" style={{ ...laneStyle, ...columnStyle }}>
      <div ref={headBox} className="idea-git-log-head-scroll">
        <div ref={head} className="idea-git-log-head" data-repository={repositoryColumn ? "" : undefined} role="presentation">
          {columnCell("graph", columnLabel("graph"))}
          {columnCell("hash", columnLabel("hash"))}
          {repositoryColumn ? columnCell("repository", columnLabel("repository")) : null}
          {columnCell("summary", columnLabel("summary"))}
          {columnCell("author", columnLabel("author"))}
          {columnCell("date", columnLabel("date"))}
        </div>
      </div>
      <div
        ref={setElement}
        className="idea-git-log-scroll"
        role="tree"
        aria-label={t("forkExt.ideaGit.commitLog")}
        aria-activedescendant={selectedKey === undefined ? undefined : `${baseId}-${selectedKey}`}
        tabIndex={0}
        onScroll={event => { remember(); syncHead(event.currentTarget); }}
        onKeyDown={onKeyDown}
      >
        <div className="idea-git-log-body" style={{ height: virtual.getTotalSize() }}>
          {items.map(item => {
            const row = rows[item.index];
            if (row === undefined) return null;
            const { commit, unit } = row;
            const refs = byKey.get(unit)?.refs;
            const isSelected = selected?.unit === unit && selected.oid === commit.oid;
            const date = commitDateLabel(commit.authoredAt, CLOCK_LOCALE[resolvedLanguage]);
            return (
              <div
                key={item.key}
                id={`${baseId}-${row.key}`}
                role="treeitem"
                aria-selected={isSelected}
                data-selected={isSelected ? "" : undefined}
                data-repository={repositoryColumn ? "" : undefined}
                className="idea-git-commit"
                style={{ top: item.start }}
                onClick={() => onSelect({ unit, oid: commit.oid })}
              >
                <span className="idea-git-graph-cell"><GraphCell row={row.graphRow} width={lanes} current={refs?.head.oid === commit.oid} /></span>
                <span className="idea-git-hash">{commit.oid.slice(0, 10)}</span>
                {repositoryColumn ? <span className="idea-git-repository" title={row.repositoryLabel}>{row.repositoryLabel}</span> : null}
                <span className="idea-git-summary">
                  <span className="idea-git-refs">
                    {parseDecorations(commit.decorations, refs).map(decoration => (
                      <span key={`${decoration.kind}:${decoration.name}`} className="idea-git-ref" data-kind={decoration.kind}>{decoration.name}</span>
                    ))}
                  </span>
                  <span className="idea-git-subject" title={commit.subject}>{commit.subject}</span>
                </span>
                <span className="idea-git-author">{commit.author}</span>
                <span className="idea-git-date" title={date.title}>{date.label}</span>
              </div>
            );
          })}
        </div>
        {!stalled && !loadingMore ? null : (
          <div className="idea-git-log-foot" role="status">
            {stalled ? (
              <span className="idea-git-log-stalled">
                <span>{t("forkExt.ideaGit.loadMoreFailed")}</span>
                <button type="button" className="btn small outline" onClick={() => loadMore()}>{t("forkExt.ideaGit.retry")}</button>
              </span>
            ) : null}
            {loadingMore ? <span>{t("forkExt.ideaGit.loadingMore")}</span> : null}
          </div>
        )}
      </div>
    </div>
  );
}
