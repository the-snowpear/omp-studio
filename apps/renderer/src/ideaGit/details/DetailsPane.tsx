import { useEffect, useMemo, useState, type CSSProperties } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import type { IdeaGitChange, IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { useDockEngine } from "../../dock/DockContext";
import { PanelRegistration } from "../../dock/PanelRegistration";
import type { MenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import type { ClientStateSource } from "../../workbench/types";
import { ActionMenu } from "../actions/ActionMenu";
import { useActions } from "../actions/ActionsContext";
import type { ActionId } from "../actions/operations";
import { BlameView } from "../blame/BlameView";
import { ChangesPane } from "../changes/ChangesPane";
import { commitDateLabel } from "../log/commitDate";
import type { LogSelection } from "../log/logRows";
import { CHANGES_MIN, MESSAGE_DEFAULT, MESSAGE_MIN, type DiffViewerMode } from "../layout";
import { SplitHandle } from "../SplitHandle";
import { currentUnit, unitNames, worktreeName, writableWorktrees } from "../units";
import type { IdeaGitWorkTrees } from "../useIdeaGitWorkTrees";
import { ChangesTree } from "./ChangesTree";
import { changeRows } from "./fileTree";
import { DiffDialog } from "./DiffDialog";
import { readFailure, useIdeaGitBlame, useIdeaGitDetails } from "./useIdeaGitQuery";

const CLOCK_LOCALE = { zh: "zh-CN", en: "en-US" } as const;
const NO_CHANGES: readonly IdeaGitChange[] = [];
/** 针对选中的提交能做的操作；重置会丢提交，所以是危险操作。 */
const COMMIT_ACTIONS: readonly ActionId[] = ["branchCreate", "tagCreate", "checkout", "reset", "cherryPick", "revert", "rebase"];
/** 变更文件树全部展开时的样子：对话框里比较上一个、下一个文件按这个顺序走。 */
const OPEN: ReadonlySet<string> = new Set();

export interface DetailsPaneProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 参与的单元，保持发现顺序：选中提交所属的单元从这里找；没有选中提交时在这里选一个看它的未提交更改。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  /** 选中的提交（单元加提交号）；没有时显示未提交的更改。 */
  readonly selection: LogSelection | undefined;
  /** 右栏「未提交的更改」看的是哪个单元；缺省是当前仓库。 */
  readonly changesUnit: string | undefined;
  readonly onChangesUnit: (key: string) => void;
  /** 未提交的更改落在哪个 worktree 上（单元当前的操作目标，adrs/008）；缺省是单元自己的 `root`。 */
  readonly target: string | undefined;
  readonly onTarget: (root: string) => void;
  /** 选中提交说明的高（px）；下面的变更文件占剩下的。 */
  readonly messageHeight: number;
  readonly onMessageHeight: (px: number) => void;
  /** 差异对话框用并排还是统一查看器；换了自己记着。 */
  readonly viewer: DiffViewerMode;
  readonly onViewer: (mode: DiffViewerMode) => void;
  readonly visible: boolean;
  /** 各个仓库的上游读模型。 */
  readonly workTrees: IdeaGitWorkTrees;
  /** 演示模式没有桌面桥，写操作不开放。 */
  readonly actionsEnabled: boolean;
  /** 一项写操作成功之后：刷新分支树、提交日志和未提交的更改。 */
  readonly onChanged: () => void;
  /** 在归属里点了一行：日志跳到写下它的提交，带着它在哪个单元里。 */
  readonly onSelectCommit: (selection: LogSelection) => void;
  /** 回到未提交的更改：日志里不再选中提交。 */
  readonly onShowChanges: () => void;
}

/** 选中的变更文件，记着它属于哪个提交和单元：差异按它读，换了提交或工作区就不再选中。 */
type Picked = IdeaGitChange & { readonly oid: string; readonly repositoryRoot: string | undefined };

interface UncommittedProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 看的是哪个单元；一个参与的单元都没有时缺省。 */
  readonly unit: IdeaGitRepositoryUnit | undefined;
  /** 参与的单元，保持发现顺序：多于一个时出现仓库选择。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly onChangesUnit: (key: string) => void;
  /** 同上：选中的操作目标 worktree，和换一个。 */
  readonly target: string | undefined;
  readonly onTarget: (root: string) => void;
  readonly visible: boolean;
  readonly workTrees: IdeaGitWorkTrees;
  readonly actionsEnabled: boolean;
  readonly onChanged: () => void;
  readonly onSelectCommit: (selection: LogSelection) => void;
}

/**
 * 没有选中提交时的右栏：某个仓库的未提交更改（adrs/007）。读写都针对选中的操作目标 worktree：
 * 读模型是 `git.repository.get` 带仓库目录，暂存、取消暂存、丢弃、提交和归属也都带着它。
 * 一个单元里能写的 worktree 不止一个时，在上面选（adrs/008）。换了仓库，看了一半的归属作废。
 */
function UncommittedChanges({ client, workspaceId, unit, units, onChangesUnit, target, onTarget, visible, workTrees, actionsEnabled, onChanged, onSelectCommit }: UncommittedProps) {
  const { t } = useI18n();
  const names = useMemo(() => unitNames(units), [units]);
  const worktrees = useMemo(() => (unit === undefined ? [] : writableWorktrees(unit)), [unit]);
  const [blamed, setBlamed] = useState<string | undefined>(undefined);
  // 选中的操作目标；没选过就是单元自己的 `root`。
  const root = target ?? unit?.root;
  const workTree = root === undefined ? undefined : workTrees.get(root);
  const blame = useIdeaGitBlame(root, blamed, undefined, visible && blamed !== undefined);
  return (
    <div className="idea-git-details idea-git-uncommitted">
      {units.length > 1 || worktrees.length > 1 ? (
        <div className="idea-git-uncommitted-head">
          {units.length > 1 ? (
            <AppSelect className="select" aria-label={t("forkExt.ideaGit.repository")} value={unit?.key ?? ""} onChange={event => onChangesUnit(event.target.value)}>
              {units.map(candidate => <option key={candidate.key} value={candidate.key}>{names.get(candidate.key) ?? candidate.label}</option>)}
            </AppSelect>
          ) : null}
          {worktrees.length > 1 ? (
            <>
              <span className="idea-git-detail idea-git-target-label">{t("forkExt.ideaGit.targetWorktree")}</span>
              <AppSelect className="select" aria-label={t("forkExt.ideaGit.targetWorktree")} value={root} onChange={event => onTarget(event.target.value)}>
                {worktrees.map(worktree => <option key={worktree.root} value={worktree.root}>{worktreeName(worktree.root)}</option>)}
              </AppSelect>
            </>
          ) : null}
        </div>
      ) : null}
      {unit === undefined ? (
        <p className="idea-git-hint" role="status">{t("forkExt.ideaGit.noRepositoryTicked")}</p>
      ) : (
        <>
          {/* 还没读到读模型时先说一声，不显示「工作区是干净的」。 */}
          {workTree?.repository === undefined && workTree?.state === "loading" ? <p className="idea-git-hint" role="status">{t("forkExt.ideaGit.reading")}</p> : null}
          <ChangesPane
            client={client}
            workspaceId={workspaceId}
            repositoryPath={target ?? unit.root}
            repository={workTree?.repository}
            failed={workTree?.state === "failed" ? workTree.error : undefined}
            enabled={actionsEnabled}
            onChanged={onChanged}
            onBlame={setBlamed}
          />
          {blamed === undefined ? null : (
            <BlameView path={blamed} blame={blame} onPickCommit={oid => onSelectCommit({ unit: unit.key, oid })} onClose={() => setBlamed(undefined)} />
          )}
        </>
      )}
    </div>
  );
}

/**
 * [fork] 右栏：选中提交的说明、变更文件和针对它的操作；点文件在 `idea-git-diff` 聚焦浮窗里看它的差异，说明和变更文件之间能拖动。
 * 选中的提交是「单元 + 提交号」：详情、差异都用那个单元的根目录去读（从哪个 worktree 读都一样），操作也只落在那个单元上。
 * 没有选中提交时是未提交的更改，每一行可以点「归属」。
 * 点开的文件记着是哪个提交：换了提交，窗口就关掉。关掉之后树里还选着最后看的那个文件。
 */
export function DetailsPane({ client, workspaceId, units, selection, changesUnit, onChangesUnit, target, onTarget, messageHeight, onMessageHeight, viewer, onViewer, visible, workTrees, actionsEnabled, onChanged, onSelectCommit, onShowChanges }: DetailsPaneProps) {
  const { t, resolvedLanguage } = useI18n();
  const actions = useActions();
  const { store } = useDockEngine();
  const names = useMemo(() => unitNames(units), [units]);
  // 选中的提交所属的单元；它已经不参与了（被仓库过滤筛掉）就当作没有选中。
  const selectedUnit = selection?.unit;
  const selected = selectedUnit === undefined ? undefined : units.find(unit => unit.key === selectedUnit);
  const oid = selected === undefined ? undefined : selection?.oid;
  const repositoryRoot = selected?.root;
  const details = useIdeaGitDetails(repositoryRoot, oid, visible);
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const [viewing, setViewing] = useState<Picked | undefined>(undefined);
  const pickedHere = picked !== undefined && picked.oid === oid ? picked : undefined;
  const change = viewing !== undefined && viewing.oid === oid ? viewing : undefined;
  // 换了提交或工作区：窗口里的差异已经不属于它，关掉（和换文件不同，换文件窗口不关）。
  useEffect(() => {
    if (viewing === undefined) return;
    if (viewing.oid === oid && viewing.repositoryRoot === repositoryRoot) return;
    setViewing(undefined);
    store.dispatch({ type: "hide", panels: ["idea-git-diff"] });
  }, [oid, repositoryRoot, store, viewing]);
  // 这个提交的全部变更文件，按树的顺序：窗口里比较上一个、下一个文件在它们之间走。
  const files = useMemo(() => (details.data === undefined ? NO_CHANGES : changeRows(details.data.changes, OPEN).flatMap(row => (row.change === undefined ? [] : [row.change]))), [details.data]);
  // 未提交的更改看哪个仓库：选了的那个，没有就当前仓库。
  const changes = (changesUnit === undefined ? undefined : units.find(unit => unit.key === changesUnit)) ?? currentUnit(units);

  if (selected === undefined) {
    return (
      <UncommittedChanges
        key={changes?.key ?? ""}
        client={client}
        workspaceId={workspaceId}
        unit={changes}
        units={units}
        onChangesUnit={onChangesUnit}
        target={target}
        onTarget={onTarget}
        visible={visible}
        workTrees={workTrees}
        actionsEnabled={actionsEnabled}
        onChanged={onChanged}
        onSelectCommit={onSelectCommit}
      />
    );
  }

  const data = details.data;
  const when = data === undefined ? "" : commitDateLabel(data.authoredAt, CLOCK_LOCALE[resolvedLanguage]).title;
  // 提交行上的操作只落在提交所属的那个单元上。
  const commitActions: readonly MenuEntry[] = COMMIT_ACTIONS.map(id => ({ label: t(`forkExt.ideaGit.actions.${id}`), danger: id === "reset", run: () => { if (data !== undefined) actions?.open(id, data.oid, [{ unit: selected.key }]); } }));
  return (
    // 提交说明的高和最小值交给样式：拖它下面的手柄改，拖到最小值就停。自定义属性不在 CSSProperties 的类型里。
    <div className="idea-git-details" style={{ "--idea-git-message": `${messageHeight}px`, "--idea-git-message-min": `${MESSAGE_MIN}px` } as CSSProperties}>
      {data === undefined ? (
        <p className="idea-git-hint" role="status">
          {details.state === "failed" ? readFailure(t, details.error ?? "") : t("forkExt.ideaGit.reading")}
        </p>
      ) : (
        <>
          <header className="idea-git-details-head">
            {/* 参与的单元多于一个时写明这个提交属于哪个仓库。 */}
            {units.length > 1 ? <div className="idea-git-details-repository"><Icon name="worktree" /><span className="idea-git-ellipsis" title={selected.path}>{names.get(selected.key) ?? selected.label}</span></div> : null}
            <div className="idea-git-details-meta">
              <span className="idea-git-hash">{data.oid.slice(0, 10)}</span>
              <span title={data.authorEmail}>{data.author}</span>
              <span title={`${when}（作者 ${data.author} <${data.authorEmail}>，提交者 ${data.committer} ${data.committedAt}）`}>{when}</span>
              {actions === undefined ? null : <ActionMenu className="btn small ghost" label={t("forkExt.ideaGit.commitActions")} entries={commitActions} />}
              <button type="button" className="btn small ghost" onClick={onShowChanges}>{t("forkExt.ideaGit.workTree")}</button>
            </div>
          </header>
          <pre className="idea-git-details-message" title={data.message}>{data.message}</pre>
          <SplitHandle axis="y" side="before" reset={{ y: MESSAGE_DEFAULT }} label={t("forkExt.ideaGit.resizeMessage")} onResize={onMessageHeight} />
        </>
      )}
      <section className="idea-git-changes" aria-label={t("forkExt.ideaGit.changes")} style={{ minHeight: CHANGES_MIN }}>
        <h3 className="idea-git-section-title">
          {t("forkExt.ideaGit.changes")}
          {data === undefined ? null : <span className="idea-git-detail">{data.changes.length}</span>}
        </h3>
        {data === undefined ? null : (
          <ChangesTree
            changes={data.changes.length > 0 ? data.changes : NO_CHANGES}
            selected={pickedHere?.path}
            onSelect={entry => {
              const next = { ...entry, oid: data.oid, repositoryRoot };
              setPicked(next);
              setViewing(next);
              store.dispatch({ type: "open", panel: "idea-git-diff" });
            }}
          />
        )}
      </section>
      <PanelRegistration panels={{
        "idea-git-diff": visibility => change === undefined ? null : (
          <DiffDialog
            repositoryRoot={change.repositoryRoot}
            oid={change.oid}
            file={change}
            files={files}
            // 在窗口里换了文件：树里选中的也跟着换，关掉之后选的就是最后看的那个。
            onFile={next => { const moved = { ...next, oid: change.oid, repositoryRoot: change.repositoryRoot }; setPicked(moved); setViewing(moved); }}
            viewer={viewer}
            onViewer={onViewer}
            visible={visibility.visible}
          />
        ),
      }} />
    </div>
  );
}
