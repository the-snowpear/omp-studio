import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState, type ComponentProps } from "react";

import type { IdeaGitChange, IdeaGitDiff } from "../../../../desktop/src/idea-git-shared";
import { ChangeDelta, DiffDisplayMode, FileStat } from "../../conversation/ChangesPanel";
import { splitDisplayPath } from "../../conversation/toolMeta";
import { useSurfaceDocument } from "../../dock/SurfaceContext";
import { fileTypeOf, iconNameFor, isSensitive } from "../../explorer-types";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { PLATFORM } from "../../platform";
import type { DiffViewerMode } from "../layout";
import { buildDiffModel } from "./diffModel";
import { DiffView } from "./DiffView";
import { useIdeaGitDiff, type IdeaGitQueryRead } from "./useIdeaGitQuery";

type Direction = -1 | 1;
/** 换到另一个文件时从哪一头看起：下一处差异过来的看第一处，上一处过来的看最后一处（IDEA 的 ScrollToPolicy）。 */
type Enter = "first" | "last";

export interface DiffBrowserHandle {
  /** 上一个、下一个差异（F7 / Shift+F7）。 */
  readonly step: (direction: Direction) => void;
  /** 比较上一个、下一个文件（Alt+Shift+←/→）。 */
  readonly goFile: (direction: Direction) => void;
}

interface DiffDialogProps {
  /** 选中提交所属单元的根目录：差异从它读（从哪个 worktree 读都一样）。 */
  readonly repositoryRoot: string | undefined;
  readonly oid: string;
  /** 正在看的文件。 */
  readonly file: IdeaGitChange;
  /** 这个提交的全部变更文件，按树的顺序：比较上一个、下一个文件在它们之间走。 */
  readonly files: readonly IdeaGitChange[];
  /** 换一个文件看：窗口不关。 */
  readonly onFile: (file: IdeaGitChange) => void;
  readonly viewer: DiffViewerMode;
  readonly onViewer: (mode: DiffViewerMode) => void;
  /** 窗口打开着才读；关掉就不再取。 */
  readonly visible: boolean;
}

interface DiffBrowserProps {
  readonly diff: IdeaGitQueryRead<IdeaGitDiff>;
  readonly file: IdeaGitChange;
  readonly files: readonly IdeaGitChange[];
  readonly onFile: (file: IdeaGitChange) => void;
  readonly viewer: DiffViewerMode;
  readonly onViewer: (mode: DiffViewerMode) => void;
}

/** IDEA 默认键位：F7 / Shift+F7 换差异；Alt+Shift+←/→ 换文件（macOS 是 Ctrl+Shift）。 */
type KeyEvent = Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

function stepKey(event: KeyEvent): Direction | undefined {
  if (event.key !== "F7" || event.altKey || event.ctrlKey || event.metaKey) return undefined;
  return event.shiftKey ? -1 : 1;
}

function fileKey(event: KeyEvent, mac: boolean): Direction | undefined {
  const modifier = mac ? event.ctrlKey && !event.altKey : event.altKey && !event.ctrlKey;
  if (!event.shiftKey || !modifier || event.metaKey) return undefined;
  return event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : undefined;
}

/** 这个文件现在能不能看：读出来了、不是二进制、也没因为太大没取到。 */
const ready = (diff: IdeaGitQueryRead<IdeaGitDiff>): boolean => diff.state === "ready" && diff.data !== undefined && !diff.data.truncated && !diff.data.binary;

/** 提交里的变更状态和 Changes 面板用的是同一套标记。 */
type FileStatStatus = ComponentProps<typeof FileStat>["status"];

function treeStatus(status: IdeaGitChange["status"]): FileStatStatus {
  if (status === "added" || status === "modified" || status === "deleted" || status === "renamed") return status;
  if (status === "copied") return "renamed";
  if (status === "unmerged") return "conflicted";
  return undefined;
}

/**
 * [fork] 差异窗口里跟着文件走的那部分：工具栏、文件头和差异视图。照 IDEA 的 Repository Diff：
 * - 上一个、下一个差异在本文件里走，头尾不绕回去；到了头尾再有上一个、下一个文件时，先提示「再按一次」，再按一次才换文件。
 * - 比较上一个、下一个文件直接换；只有一个文件时这两个按钮不出现，头尾上不能按。
 * - 换了文件：从「比较下一个文件」来的看第一处差异，按差异走过来的是下一处看第一处、上一处看最后一处。
 * 版面沿用 Changes 面板：同样的 `.ch-toolbar`、`.ch-detail-head`、`.dl` 行和分段式查看器，不另起一套 diff 外观。
 */
const DiffBrowser = forwardRef<DiffBrowserHandle, DiffBrowserProps>(function DiffBrowser({ diff, file, files, onFile, viewer, onViewer }, ref) {
  const { t } = useI18n();
  const doc = useSurfaceDocument();
  const model = useMemo(() => (diff.data !== undefined && !diff.data.truncated && !diff.data.binary ? buildDiffModel(diff.data.text) : undefined), [diff.data]);
  const count = model?.changes.length ?? 0;
  const position = files.findIndex(candidate => candidate.path === file.path);
  const [enter, setEnter] = useState<Enter>("first");
  // 按差异走到的那一处、点出来的那一处、「再按一次」所对应的文件：换了文件都不算数。
  const [view, setView] = useState<{ readonly file: string; readonly index: number }>();
  const [selection, setSelection] = useState<{ readonly file: string; readonly index: number }>();
  const [armed, setArmed] = useState<{ readonly file: string; readonly direction: Direction }>();
  const [hinted, setHinted] = useState(false);

  const entered = view?.file === file.path ? view.index : count > 0 ? (enter === "last" ? count - 1 : 0) : undefined;
  const current = selection?.file === file.path ? selection.index : entered;
  const canStep = (direction: Direction): boolean => current !== undefined && (direction < 0 ? current > 0 : current < count - 1);
  const canFile = (direction: Direction): boolean => position >= 0 && (direction < 0 ? position > 0 : position < files.length - 1);
  const armedHere = armed?.file === file.path ? armed.direction : undefined;
  const hint = hinted ? armedHere : undefined;

  const goFile = (direction: Direction, enterAt: Enter = "first") => {
    if (!canFile(direction)) return;
    setEnter(enterAt);
    setHinted(false);
    onFile(files[position + direction]!);
  };
  const step = (direction: Direction) => {
    if (canStep(direction)) {
      setView({ file: file.path, index: current! + direction });
      setSelection(undefined);
      setArmed(undefined);
    } else if (canFile(direction)) {
      if (armedHere === direction) goFile(direction, direction < 0 ? "last" : "first");
      else {
        setArmed({ file: file.path, direction });
        setHinted(true);
      }
    }
  };
  useImperativeHandle(ref, () => ({ step, goFile }));
  // 提示按一下鼠标就没有（IDEA 也是这样）；「再按一次」本身留着，下次按直接换文件。
  useEffect(() => {
    if (hint === undefined) return;
    const hide = () => setHinted(false);
    doc.addEventListener("pointerdown", hide, true);
    return () => doc.removeEventListener("pointerdown", hide, true);
  }, [doc, hint]);

  const mac = PLATFORM === "darwin";
  const fileShortcut = (direction: Direction): string => (mac ? "⌃⇧" : "Alt+Shift+") + (direction < 0 ? "←" : "→");
  const previousDifference = t("forkExt.ideaGit.previousDifference");
  const nextDifference = t("forkExt.ideaGit.nextDifference");
  const previousFile = t("forkExt.ideaGit.previousFile");
  const nextFile = t("forkExt.ideaGit.nextFile");
  const status = !ready(diff) ? ""
    : count === 0 ? t("forkExt.ideaGit.noDifferences")
    : count === 1 ? t("forkExt.ideaGit.oneDifference")
    : t("forkExt.ideaGit.differenceCount", { count });
  const display = splitDisplayPath(file.path);
  const ftype = fileTypeOf(display.name);
  const label = file.oldPath === undefined ? file.path : `${file.oldPath} → ${file.path}`;
  const addition = file.additions ?? 0;
  const deletion = file.deletions ?? 0;

  return (
    <div className="idea-git-diff-window">
      <div className="ch-toolbar idea-git-diff-toolbar" role="toolbar" aria-label={t("forkExt.ideaGit.diffToolbar")}>
        <button type="button" className="icon-btn small" aria-label={previousDifference} data-tip={`${previousDifference} · Shift+F7`} disabled={!canStep(-1) && !canFile(-1)} onClick={() => step(-1)}><Icon name="arrow-u" /></button>
        <button type="button" className="icon-btn small" aria-label={nextDifference} data-tip={`${nextDifference} · F7`} disabled={!canStep(1) && !canFile(1)} onClick={() => step(1)}><Icon name="arrow-d" /></button>
        <span className="idea-git-diff-toolbar-sep" aria-hidden="true" />
        <button type="button" className="icon-btn small" aria-label={previousFile} data-tip={`${previousFile} · ${fileShortcut(-1)}`} disabled={!canFile(-1)} onClick={() => goFile(-1)}><Icon name="arrow-l" /></button>
        <button type="button" className="icon-btn small" aria-label={nextFile} data-tip={`${nextFile} · ${fileShortcut(1)}`} disabled={!canFile(1)} onClick={() => goFile(1)}><Icon name="arrow-r" /></button>
        <span className="idea-git-diff-status" role="status">{status}</span>
        <span className="spacer" />
        <DiffDisplayMode split={viewer === "side"} onSplit={next => onViewer(next ? "side" : "unified")} />
      </div>
      <header className="ch-detail-head idea-git-diff-head" data-ftype={ftype ?? undefined} data-secret={isSensitive(display.name) || undefined}>
        <span className="ch-row-icon" aria-hidden="true"><Icon name={iconNameFor(ftype, display.name)} /></span>
        <span className="ch-detail-title">
          <span className="ch-detail-name" title={label}>{display.name}</span>
          <FileStat status={treeStatus(file.status)} />
          {display.dir ? <span className="ch-detail-dir">{display.dir}</span> : null}
        </span>
        <ChangeDelta add={addition} del={deletion} />
        <span className="spacer" />
        {files.length > 1 ? <span className="ch-detail-position">{position + 1} / {files.length}</span> : null}
      </header>
      <DiffView key={file.path} diff={diff} model={model} mode={viewer} current={current} scrollTo={entered} onCurrent={index => setSelection({ file: file.path, index })} />
      {hint === undefined ? null : (
        <p className="idea-git-diff-hint" role="status" data-side={hint < 0 ? "prev" : "next"}>{t(hint < 0 ? "forkExt.ideaGit.pressAgainPrevious" : "forkExt.ideaGit.pressAgainNext")}</p>
      )}
    </div>
  );
});

/**
 * [fork] 选中提交里一个文件的差异。窗口由停靠层给（`idea-git-diff` 面板是聚焦浮窗，带原生标题栏、
 * 拖动、缩放、Esc 关闭和焦点循环），这里只放内容。工具栏照 IDEA 的 Repository Diff（见 DiffBrowser）；
 * 差异跟着窗口读，关掉就不再取。
 */
export function DiffDialog({ repositoryRoot, oid, file, files, onFile, viewer, onViewer, visible }: DiffDialogProps) {
  const doc = useSurfaceDocument();
  const browser = useRef<DiffBrowserHandle>(null);
  const diff = useIdeaGitDiff(repositoryRoot, oid, file.path, file.oldPath, visible);
  // 快捷键挂在窗口所在的文档上：标题栏的按钮拿焦点时也要管用。
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const step = stepKey(event);
      const goFile = fileKey(event, PLATFORM === "darwin");
      if (step !== undefined) { event.preventDefault(); browser.current?.step(step); }
      if (goFile !== undefined) { event.preventDefault(); browser.current?.goFile(goFile); }
    };
    doc.addEventListener("keydown", onKey, true);
    return () => doc.removeEventListener("keydown", onKey, true);
  }, [doc]);

  return <DiffBrowser ref={browser} diff={diff} file={file} files={files} onFile={onFile} viewer={viewer} onViewer={onViewer} />;
}
