import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { IdeaGitDiff } from "../../../../desktop/src/idea-git-shared";
import { DiffLine, type ChangesDiffLine } from "../../conversation/ChangesPanel";
import { ChunkedRows } from "../../conversation/textChunks";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { useI18n } from "../../i18n";
import type { DiffViewerMode } from "../layout";
import type { DiffModel } from "./diffModel";
import type { DiffLine as ParsedDiffLine } from "./parseDiff";
import { readFailure, type IdeaGitQueryRead } from "./useIdeaGitQuery";

/** 这一行在 Changes 面板里的写法：两个行号、+/− 记号、正文。 */
function changesLine(line: ParsedDiffLine): ChangesDiffLine {
  return {
    kind: "row",
    mark: line.kind === "add" ? "+" : line.kind === "delete" ? "-" : " ",
    oldLn: line.oldNumber === undefined ? "" : String(line.oldNumber),
    newLn: line.newNumber === undefined ? "" : String(line.newNumber),
    text: line.text,
  };
}

/** 一处差异的第一行、最后一行：给选中的那一处画框用。 */
const edge = (first: boolean, last: boolean): string | undefined => (first && last ? "top bottom" : first ? "top" : last ? "bottom" : undefined);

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
  /** 点了某一行。 */
  readonly onCurrent: (index: number) => void;
}

/** 换了文件时视图重新挂上，焦点原本在差异里的话会丢：接回来，F7 和方向键才接着管用。 */
function useKeepFocus(element: HTMLDivElement | null) {
  const doc = useSurfaceDocument();
  useEffect(() => {
    if (doc.activeElement === doc.body) element?.focus({ preventScroll: true });
  }, [doc, element]);
}

interface SplitDiffProps {
  readonly model: DiffModel;
  /** 看的是第几处差异。 */
  readonly current: number | undefined;
  /** 要滚到哪一处差异。 */
  readonly scrollTo: number | undefined;
  readonly onCurrent: (index: number) => void;
}

/**
 * [fork] 并排视图照 IDEA 的 SyncScrollSupport：左右两栏是两个独立的滚动框，各自按最长行
 * 排出横向滚动条；滚动一栏时另一栏跟着走，横向、纵向都同步（IDEA 也是两个轴一起同步）。
 * 行还是 Changes 的行结构，只是每栏只画自己这一边：新增在右、删除在左，另一边留空行保持对齐。
 */
function SplitDiff({ model, current, scrollTo, onCurrent }: SplitDiffProps) {
  const doc = useSurfaceDocument();
  const left = useRef<HTMLDivElement | null>(null);
  const right = useRef<HTMLDivElement | null>(null);
  // 正在被用户滚动的栏：另一栏跟着它。程序性同步触发的 scroll 事件不再回传，避免两边
  // 在 scrollLeft 被裁到各自最大值时互相拉扯。
  const source = useRef<"left" | "right" | undefined>(undefined);
  const frame = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (doc.activeElement === doc.body) left.current?.focus({ preventScroll: true });
  }, [doc]);
  useEffect(() => () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
  }, []);

  const link = (side: "left" | "right") => {
    const from = side === "left" ? left.current : right.current;
    const to = side === "left" ? right.current : left.current;
    if (from === null || to === null) return;
    if (source.current !== undefined && source.current !== side) return;
    source.current = side;
    to.scrollTop = from.scrollTop;
    to.scrollLeft = from.scrollLeft;
    if (frame.current === undefined) {
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        source.current = undefined;
      });
    }
  };

  // 把这一处差异滚到视野里：两栏一起，保持行对齐。
  useLayoutEffect(() => {
    const change = scrollTo === undefined ? undefined : model.changes[scrollTo];
    const pane = left.current;
    if (change === undefined || pane === null) return;
    const line = pane.querySelector<HTMLElement>(`[data-change-start="${change.index}"]`);
    const lineTop = line === null ? 0 : line.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
    const top = Math.max(0, lineTop - Math.max(0, (pane.clientHeight - 20) / 2));
    for (const target of [left.current, right.current]) {
      if (target === null) continue;
      if (typeof target.scrollTo === "function") target.scrollTo({ top, behavior: "auto" });
      else target.scrollTop = top;
    }
  }, [scrollTo, model]);

  const renderRow = (side: "left" | "right") => (index: number) => {
    const line = model.lines[index]!;
    if (line.kind === "hunk" || line.kind === "note") {
      return <div key={index} className="diff-head-row" data-kind={line.kind}>{line.text}</div>;
    }
    const change = model.owner[index];
    const picked = change === undefined ? undefined : model.changes[change];
    const shown = side === "left" ? line.kind !== "add" : line.kind !== "delete";
    const number = side === "left" ? line.oldNumber : line.newNumber;
    const cls = line.kind === "add" ? "add" : line.kind === "delete" ? "del" : "";
    return (
      <div
        key={index}
        className={`dl ${cls}`}
        data-kind={line.kind}
        data-current={change !== undefined && change === current ? "" : undefined}
        data-edge={edge(picked !== undefined && index === picked.start, picked !== undefined && index === picked.end - 1)}
        data-change-start={picked !== undefined && index === picked.start ? change : undefined}
        onClick={change === undefined ? undefined : () => onCurrent(change)}
      >
        <span className="ln">{shown && number !== undefined ? number : ""}</span>
        <span className="lc">{shown ? line.text : ""}</span>
      </div>
    );
  };

  return (
    <div className="idea-git-diff-scroll idea-git-diff-split diff-split">
      <div ref={left} className="ch-file-diff idea-git-diff-pane" tabIndex={0} onScroll={() => link("left")}>
        <div className="ch-file-diff-inner">
          <ChunkedRows count={model.lines.length} chunkClassName="cv-chunk-rows" renderRow={renderRow("left")} />
        </div>
      </div>
      <div ref={right} className="ch-file-diff idea-git-diff-pane" tabIndex={0} onScroll={() => link("right")}>
        <div className="ch-file-diff-inner">
          <ChunkedRows count={model.lines.length} chunkClassName="cv-chunk-rows" renderRow={renderRow("right")} />
        </div>
      </div>
    </div>
  );
}

/**
 * [fork] 一个文件的差异，用 Changes 面板的同一套行结构（`.ch-file-diff`、`.diff-head-row`、`.dl`）。
 * 统一视图一行一行往下排；左右对照是两个各自滚动的栏（见 `SplitDiff`）。选中一处差异时给它画框，
 * 差异导航靠 `data-change-start` 找到该滚到的那一行。
 */
export function DiffView({ diff, model, mode, current, scrollTo, onCurrent }: DiffViewProps) {
  const { t } = useI18n();
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  useKeepFocus(element);
  // 把这一处差异滚到视野里：它的第一行放在中间。
  useLayoutEffect(() => {
    const change = scrollTo === undefined ? undefined : model?.changes[scrollTo];
    if (change === undefined || element === null) return;
    const line = element.querySelector<HTMLElement>(`[data-change-start="${change.index}"]`);
    const lineTop = line === null ? 0 : line.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    const top = Math.max(0, lineTop - Math.max(0, (element.clientHeight - 20) / 2));
    if (typeof element.scrollTo === "function") element.scrollTo({ top, behavior: "auto" });
    else element.scrollTop = top;
  }, [scrollTo, model, element]);
  let notice: string | undefined;
  if (diff.state === "loading") notice = t("forkExt.ideaGit.reading");
  else if (diff.state === "failed") notice = readFailure(t, diff.error ?? "");
  else if (diff.data === undefined) notice = t("forkExt.ideaGit.selectFile");
  else if (diff.data.truncated) notice = t("forkExt.ideaGit.diffTooLarge");
  else if (diff.data.binary) notice = t("forkExt.ideaGit.binaryDiff");
  else if (model === undefined || model.lines.length === 0) notice = t("forkExt.ideaGit.noTextChanges");

  if (notice !== undefined) return <section className="idea-git-diff" aria-label={t("forkExt.ideaGit.diffTitle")}><p className="idea-git-note" role="status">{notice}</p></section>;
  if (model === undefined) return null;
  return (
    <section className="idea-git-diff idea-git-diff-view" aria-label={t("forkExt.ideaGit.diffTitle")}>
      {mode === "side" ? (
        <SplitDiff model={model} current={current} scrollTo={scrollTo} onCurrent={onCurrent} />
      ) : (
        <div ref={setElement} className="idea-git-diff-scroll ch-file-diff" tabIndex={0}>
          <div className="ch-file-diff-inner">
            <ChunkedRows
              count={model.lines.length}
              chunkClassName="cv-chunk-rows"
              renderRow={index => {
                const line = model.lines[index]!;
                if (line.kind === "hunk" || line.kind === "note") {
                  return <div key={index} className="diff-head-row" data-kind={line.kind}>{line.text}</div>;
                }
                const change = model.owner[index];
                const picked = change === undefined ? undefined : model.changes[change];
                return (
                  <DiffLine
                    key={index}
                    line={changesLine(line)}
                    split={false}
                    kind={line.kind}
                    current={change !== undefined && change === current}
                    edge={edge(picked !== undefined && index === picked.start, picked !== undefined && index === picked.end - 1)}
                    changeStart={picked !== undefined && index === picked.start ? change : undefined}
                    onClick={change === undefined ? undefined : () => onCurrent(change)}
                  />
                );
              }}
            />
          </div>
        </div>
      )}
    </section>
  );
}
