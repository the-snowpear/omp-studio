import { useEffect, useId, useLayoutEffect, useMemo, useState, type ReactNode, type UIEvent } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { IdeaGitDiff } from "../../../../desktop/src/idea-git-shared";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { useI18n } from "../../i18n";
import type { DiffViewerMode } from "../layout";
import type { DiffModel } from "./diffModel";
import type { DiffLine } from "./parseDiff";
import { readFailure, type IdeaGitQueryRead } from "./useIdeaGitQuery";
import { wordChanges, type TextRanges, type WordChanges } from "./wordDiff";

const LINE_HEIGHT = 20;
/** 超过这么多行才只画看得到的；更少的直接全部画出来（关掉虚拟列表它一行也不画）。 */
const VIRTUAL_AFTER = 300;
const MARK: Record<string, string> = { add: "+", delete: "−", context: "" };
/** 并排视图中间分隔带的宽（px），两边改动的连线画在里面。 */
const DIVIDER_WIDTH = 28;
/** 连线从视野里的第一处起，一次最多画这么多处。 */
const LINK_LIMIT = 400;
/** 并排视图滚到一处差异时，它上下各留的行数（IDEA 的做法）。 */
const GAP_LINES = 2;
const NO_RANGES: TextRanges = [];
const NO_LINKS: readonly never[] = [];

interface DiffViewProps {
  readonly diff: IdeaGitQueryRead<IdeaGitDiff>;
  /** 差异读出来了才有：行、每一处差异、并排的行。 */
  readonly model: DiffModel | undefined;
  /** 并排还是统一。 */
  readonly mode: DiffViewerMode;
  /** 看的是第几处差异；这个文件没有差异时缺省。 */
  readonly current: number | undefined;
  /** 要滚到哪一处差异。点一行只是选中，不滚，所以和 `current` 分开。 */
  readonly scrollTo: number | undefined;
  /** 点了某一行或者中间的连线。 */
  readonly onCurrent: (index: number) => void;
}

interface ViewProps {
  readonly model: DiffModel;
  readonly current: number | undefined;
  readonly scrollTo: number | undefined;
  readonly onCurrent: (index: number) => void;
}

/** 一处差异的第一行、最后一行：给选中的那一处画框用。 */
const edge = (first: boolean, last: boolean): string | undefined => (first && last ? "top bottom" : first ? "top" : last ? "bottom" : undefined);

/** 每一行改动过的词：画到才比，按左边那一行记着。 */
function useWordRanges(model: DiffModel) {
  const cache = useMemo(() => new Map<DiffLine, WordChanges>(), [model]);
  return (line: DiffLine): TextRanges => {
    if (line.kind !== "add" && line.kind !== "delete") return NO_RANGES;
    const other = model.counterpart.get(line);
    if (other === undefined) return NO_RANGES;
    const leftLine = line.kind === "delete" ? line : other;
    const rightLine = line.kind === "delete" ? other : line;
    let ranges = cache.get(leftLine);
    if (ranges === undefined) {
      ranges = wordChanges(leftLine.text, rightLine.text);
      cache.set(leftLine, ranges);
    }
    return line === leftLine ? ranges.left : ranges.right;
  };
}

/** 换了文件时视图重新挂上，焦点原本在差异里的话会丢：接回来，F7 和方向键才接着管用。 */
function useKeepFocus(element: HTMLDivElement | null) {
  const doc = useSurfaceDocument();
  useEffect(() => {
    if (doc.activeElement === doc.body) element?.focus({ preventScroll: true });
  }, [doc, element]);
}

/** 一行的文字；和另一边比着改动过的词底色更深。 */
function LineText({ line, ranges }: { readonly line: DiffLine; readonly ranges: TextRanges }) {
  if (ranges.length === 0) return <>{line.text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of ranges) {
    if (start > at) parts.push(line.text.slice(at, start));
    parts.push(<span key={parts.length} className="idea-git-diff-word" data-kind={line.kind}>{line.text.slice(start, end)}</span>);
    at = end;
  }
  if (at < line.text.length) parts.push(line.text.slice(at));
  return <>{parts}</>;
}

/** 往右滚了以后，短行的底色也要铺到视野的右边缘：把滚过的距离记在这一栏上，行的最小宽度照它加长（见 ideaGit.css）。 */
function trackHorizontalScroll(element: HTMLElement): void {
  element.style.setProperty("--idea-git-scroll-left", `${element.scrollLeft}px`);
}

/** 统一视图：一行一行往下排，旧、新行号在左边。 */
function UnifiedView({ model, current, scrollTo, onCurrent }: ViewProps) {
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  const virtual = useVirtualizer({ count: model.lines.length, getScrollElement: () => element, estimateSize: () => LINE_HEIGHT, overscan: 16, getItemKey: (index: number) => index });
  const words = useWordRanges(model);
  useKeepFocus(element);
  // 把这一处差异滚到视野里：它的第一行放在中间（IDEA 的统一视图就是这么做的）。
  useLayoutEffect(() => {
    const change = scrollTo === undefined ? undefined : model.changes[scrollTo];
    if (change === undefined || element === null) return;
    virtual.scrollToOffset(Math.max(0, change.start * LINE_HEIGHT - Math.max(0, (element.clientHeight - LINE_HEIGHT) / 2)));
  }, [scrollTo, model, element, virtual]);

  const virtualized = model.lines.length > VIRTUAL_AFTER;
  const items = virtualized
    ? virtual.getVirtualItems()
    : model.lines.map((_, index) => ({ key: index, index, start: index * LINE_HEIGHT }));
  return (
    <div ref={setElement} className="idea-git-diff-scroll" tabIndex={0} onScroll={event => trackHorizontalScroll(event.currentTarget)}>
      <div className="idea-git-diff-body" style={{ height: virtualized ? virtual.getTotalSize() : model.lines.length * LINE_HEIGHT }}>
        {items.map(item => {
          const index = item.index;
          const line = model.lines[index]!;
          const change = model.owner[index];
          const picked = change === undefined ? undefined : model.changes[change];
          return (
            <div
              key={item.key}
              className="idea-git-diff-line"
              data-kind={line.kind}
              data-current={change !== undefined && change === current ? "" : undefined}
              data-edge={edge(picked !== undefined && index === picked.start, picked !== undefined && index === picked.end - 1)}
              style={{ top: item.start }}
              onClick={change === undefined ? undefined : () => onCurrent(change)}
            >
              <span className="idea-git-diff-no">{line.oldNumber ?? ""}</span>
              <span className="idea-git-diff-no">{line.newNumber ?? ""}</span>
              <span className="idea-git-diff-mark">{MARK[line.kind] ?? ""}</span>
              <span className={line.kind === "hunk" ? "idea-git-diff-text idea-git-diff-hunk" : "idea-git-diff-text"}>
                {line.kind === "add" || line.kind === "delete" ? <LineText line={line} ranges={words(line)} /> : line.text}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * [fork] 并排视图：左边是旧文件，右边是新文件，没改动的行左右对齐，改动的行按位置配对，多出来的那一边空着。
 * 两栏一起上下滚（IDEA 的同步滚动），左右各自滚；中间的分隔带里用线把两边的改动连起来，点线和点行都是选中那一处。
 */
function SideView({ model, current, scrollTo, onCurrent }: ViewProps) {
  const [left, setLeft] = useState<HTMLDivElement | null>(null);
  const [right, setRight] = useState<HTMLDivElement | null>(null);
  const gradient = useId();
  const virtual = useVirtualizer({ count: model.rows.length, getScrollElement: () => left, estimateSize: () => LINE_HEIGHT, overscan: 16, getItemKey: (index: number) => index });
  const words = useWordRanges(model);
  useKeepFocus(left);
  // 把这一处差异滚到视野里（IDEA 的做法）：上面留出大约三分之一的视野，两头各留两行；放不下时只留两行。
  useLayoutEffect(() => {
    const change = scrollTo === undefined ? undefined : model.changes[scrollTo];
    if (change === undefined || left === null) return;
    const top = change.rowStart * LINE_HEIGHT;
    const height = (change.rowEnd - change.rowStart) * LINE_HEIGHT;
    const room = left.clientHeight;
    const gap = GAP_LINES * LINE_HEIGHT;
    const shift = 2 * gap + height <= room ? Math.min(room - gap - height, Math.round(room / 3)) : gap;
    virtual.scrollToOffset(Math.max(0, top - Math.min(shift, top)));
  }, [scrollTo, model, left, virtual]);

  // 列表按左边这一栏排；哪一栏被滚了，另一栏跟着走到同一个位置。左右各滚各的。
  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    trackHorizontalScroll(event.currentTarget);
    const from = event.currentTarget;
    const to = from === left ? right : left;
    if (to !== null && to.scrollTop !== from.scrollTop) to.scrollTop = from.scrollTop;
  };
  const scrollTop = virtual.scrollOffset ?? 0;
  const firstLink = model.changes.findIndex(change => change.rowEnd * LINE_HEIGHT > scrollTop);
  const links = firstLink < 0 ? NO_LINKS : model.changes.slice(firstLink, firstLink + LINK_LIMIT);
  const virtualized = model.rows.length > VIRTUAL_AFTER;
  const items = virtualized
    ? virtual.getVirtualItems()
    : model.rows.map((_, index) => ({ key: index, index, start: index * LINE_HEIGHT }));
  const pane = (side: "left" | "right") => (
    <div ref={side === "left" ? setLeft : setRight} className="idea-git-diff-scroll idea-git-side-pane" tabIndex={0} onScroll={onScroll}>
      <div className="idea-git-diff-body" style={{ height: virtualized ? virtual.getTotalSize() : model.rows.length * LINE_HEIGHT }}>
        {items.map(item => {
          const index = item.index;
          const row = model.rows[index]!;
          const line = row[side];
          const change = row.change;
          const picked = change === undefined ? undefined : model.changes[change];
          return (
            <div
              key={item.key}
              className="idea-git-diff-line"
              data-kind={line?.kind}
              data-gap={row.gap ? "" : undefined}
              data-current={picked !== undefined && change === current ? "" : undefined}
              data-edge={edge(picked !== undefined && index === picked.rowStart, picked !== undefined && index === picked.rowEnd - 1)}
              style={{ top: item.start }}
              onClick={change === undefined ? undefined : () => onCurrent(change)}
            >
              {row.gap ? <span className="idea-git-side-gap" /> : (
                <>
                  <span className="idea-git-diff-no">{line === undefined ? "" : (side === "left" ? line.oldNumber : line.newNumber) ?? ""}</span>
                  {line === undefined ? null : <span className="idea-git-diff-text"><LineText line={line} ranges={words(line)} /></span>}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
  return (
    <div className="idea-git-side">
      {pane("left")}
      <div className="idea-git-side-divider" aria-hidden="true">
        <svg className="idea-git-side-links">
          <defs>
            <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" style={{ stopColor: "var(--red)" }} />
              <stop offset="1" style={{ stopColor: "var(--green)" }} />
            </linearGradient>
          </defs>
          {links.map(change => {
            // 两边的改动从同一行起；哪一边没有行，那一边就收成一个点。
            const top = change.rowStart * LINE_HEIGHT - scrollTop;
            return (
              <polygon
                key={change.index}
                className="idea-git-side-link"
                data-kind={change.kind}
                data-current={change.index === current ? "" : undefined}
                style={change.kind === "changed" ? { stroke: `url("#${gradient}")` } : undefined}
                points={`0,${top} ${DIVIDER_WIDTH},${top} ${DIVIDER_WIDTH},${top + change.added * LINE_HEIGHT} 0,${top + change.removed * LINE_HEIGHT}`}
                onClick={() => onCurrent(change.index)}
              />
            );
          })}
        </svg>
      </div>
      {pane("right")}
    </div>
  );
}

/**
 * [fork] 一个文件的差异：统一视图或者并排视图，按词高亮，选中一处差异时给它画框。
 * 右栏没有别的地方显示文件名，标题由对话框写；读不出差异时只写原因。
 */
export function DiffView({ diff, model, mode, current, scrollTo, onCurrent }: DiffViewProps) {
  const { t } = useI18n();

  let notice: string | undefined;
  if (diff.state === "loading") notice = t("forkExt.ideaGit.reading");
  else if (diff.state === "failed") notice = readFailure(t, diff.error ?? "");
  else if (diff.data === undefined) notice = t("forkExt.ideaGit.selectFile");
  else if (diff.data.truncated) notice = t("forkExt.ideaGit.diffTooLarge");
  else if (diff.data.binary) notice = t("forkExt.ideaGit.binaryDiff");
  else if (model === undefined || model.lines.length === 0) notice = t("forkExt.ideaGit.noTextChanges");

  return (
    <section className="idea-git-diff" aria-label={t("forkExt.ideaGit.diffTitle")}>
      {notice !== undefined
        ? <p className="idea-git-note" role="status">{notice}</p>
        : model === undefined
          ? null
          : mode === "side"
            ? <SideView key="side" model={model} current={current} scrollTo={scrollTo} onCurrent={onCurrent} />
            : <UnifiedView key="unified" model={model} current={current} scrollTo={scrollTo} onCurrent={onCurrent} />}
    </section>
  );
}
