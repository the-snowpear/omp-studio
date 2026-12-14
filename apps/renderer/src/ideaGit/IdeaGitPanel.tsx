import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";

import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ClientStateSource } from "../workbench/types";
import { ActionDialog } from "./actions/ActionDialog";
import { ActionsProvider, type ActionsApi } from "./actions/ActionsContext";
import { actionContext, type ActionContext, type ActionId, type ActionRepository, type ActionTarget, type ActionValues } from "./actions/operations";
import { useGitAction } from "./actions/useGitAction";
import { BranchesPane } from "./branches/BranchesPane";
import type { BranchGrouping } from "./branches/branchTree";
import { DetailsPane } from "./details/DetailsPane";
import { filterKey } from "./filters/filterState";
import { FilterBar } from "./filters/FilterBar";
import { useIdeaGitFilters } from "./filters/useIdeaGitFilters";
import { LogPane } from "./log/LogPane";
import type { LogSelection } from "./log/logRows";
import { useIdeaGitLog } from "./log/useIdeaGitLog";
import {
  BRANCHES_DEFAULT, BRANCHES_MIN, DETAILS_DEFAULT, DETAILS_MIN, LOG_MIN, STACKED_BRANCHES_DEFAULT, STACKED_DETAILS_DEFAULT, STACKED_LOG_MIN, STACKED_MIN,
  readIdeaGitLayout, writeIdeaGitLayout, type IdeaGitLayout,
} from "./layout";
import { SplitHandle } from "./SplitHandle";
import { currentUnit, unitNames, writableWorktrees } from "./units";
import { useIdeaGitRepositories, type IdeaGitRepositoriesState } from "./useIdeaGitRepositories";
import { useIdeaGitWorkTrees, type IdeaGitWorkTreeEntry } from "./useIdeaGitWorkTrees";
import "./ideaGit.css";

interface IdeaGitPanelProps {
  readonly client: ClientStateSource;
  readonly workspaceId: WorkspaceId | undefined;
  /** 当前工作区根目录；没有打开工作区时缺省。 */
  readonly repositoryRoot: string | undefined;
  readonly visible: boolean;
}

/** 只属于当前工作区的界面状态：换了工作区就当作没选、没过滤。 */
interface WorkspaceView {
  readonly root: string | undefined;
  /** 选中的提交：单元加提交号。 */
  readonly selection: LogSelection | undefined;
  /** 仓库过滤里没勾的单元。 */
  readonly excluded: ReadonlySet<string>;
  /** 右栏「未提交的更改」看的是哪个单元；缺省是当前仓库。 */
  readonly changesUnit: string | undefined;
  /** 右栏各单元选过的操作目标 worktree；没选过的用它自己的 `root`。 */
  readonly targets: ReadonlyMap<string, string>;
}

const PROGRESS_LABEL: Record<NonNullable<ActionContext["inProgress"]>, string> = { merge: "inProgressMerge", rebase: "inProgressRebase", "cherry-pick": "inProgressCherry", revert: "inProgressRevert" };

const NOTHING: ReadonlySet<string> = new Set();
const NO_TARGETS: ReadonlyMap<string, string> = new Map();

const freshView = (root: string | undefined): WorkspaceView => ({ root, selection: undefined, excluded: NOTHING, changesUnit: undefined, targets: NO_TARGETS });

/**
 * [fork] IdeaGit 面板：最上面是过滤栏（行尾是「刷新」），下面左边分支树、中间提交日志、右边选中提交的详情（没有选中时是未提交的更改）。
 * 没有头一行，也没有标题行：针对分支、标签、提交的操作在它们各自的行上。栏和栏之间能拖动，拖过的大小记在本机。
 * 一个工作区是若干个日志单元（adrs/007）：三个栏都认单元，提交日志是它们交错成的一条时间线；
 * 写操作全部交给上游的写入口（actions/gitExecute.ts），先选目标仓库，成功后分支树、工作区、提交日志一起刷新。
 */
export function IdeaGitPanel({ client, workspaceId, repositoryRoot, visible }: IdeaGitPanelProps) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  // `changed` 通道点名了单元（外面的提交、切分支、暂存）：未提交的更改跟着重读。工作区的读模型在下面才建，先占一个位置。
  const invalidateRef = useRef<() => void>(() => undefined);
  const changed = useCallback(() => invalidateRef.current(), []);
  const repositories = useIdeaGitRepositories(client, workspaceId, repositoryRoot, visible, changed);
  const action = useGitAction(client, workspaceId);
  const filter = useIdeaGitFilters();
  // 分支怎么分组、各栏拖成多宽是使用者的偏好，换工作区也留着。
  const [branchGrouping, setBranchGrouping] = useState<BranchGrouping>("none");
  const [layout, setLayout] = useState<IdeaGitLayout>(readIdeaGitLayout);
  const resize = useCallback((patch: Partial<IdeaGitLayout>) => setLayout(previous => {
    const next = { ...previous, ...patch };
    writeIdeaGitLayout(next);
    return next;
  }), []);
  const [view, setView] = useState<WorkspaceView>(() => freshView(repositoryRoot));
  // 换了工作区就是换了一批仓库：上一个工作区里选中的提交、过滤都不带过去。
  const ui = view.root === repositoryRoot ? view : freshView(repositoryRoot);
  const update = useCallback((patch: Partial<WorkspaceView>) => setView(previous => ({ ...(previous.root === repositoryRoot ? previous : freshView(repositoryRoot)), ...patch })), [repositoryRoot]);

  const units = repositories.units;
  // 参与的单元：仓库过滤里勾中的那些，保持发现顺序。日志和分支面板只看它们。
  const participating = useMemo(() => units.filter(unit => !ui.excluded.has(unit.key)), [units, ui.excluded]);
  const byKey = useMemo(() => new Map(participating.map(unit => [unit.key, unit])), [participating]);
  const names = useMemo(() => unitNames(units), [units]);
  const current = useMemo(() => currentUnit(participating), [participating]);
  // 选中的提交只属于选出它的那个单元；那个单元已经不参与了（被仓库过滤筛掉）就当作没选。
  const selected = ui.selection !== undefined && byKey.has(ui.selection.unit) ? ui.selection : undefined;
  // 右栏「未提交的更改」看的是哪个单元：选了的那个，没有就当前仓库。读写都落在它当前的操作目标 worktree 上。
  const changesUnit = (ui.changesUnit === undefined ? undefined : byKey.get(ui.changesUnit)) ?? current;
  const changesTarget = changesUnit === undefined ? undefined : ui.targets.get(changesUnit.key) ?? changesUnit.root;

  const unitRefs = useMemo(() => participating.map(unit => ({ key: unit.key, root: unit.root, commonDir: unit.commonDir })), [participating]);
  const fingerprints = useMemo(() => Object.fromEntries(participating.map(unit => [unit.key, unit.refs.fingerprint])), [participating]);
  // 日志跟着参与的单元和它们的指纹走；应答说有单元变了就让发现重读它们的引用。
  const log = useIdeaGitLog({ workspaceRoot: repositoryRoot, units: unitRefs, fingerprints, filters: filter.filters, visible, onStale: repositories.reread });
  const commitCount = log.result?.page.commits.length ?? 0;
  const hasMore = log.result?.page.hasMore ?? false;

  // 各个入口打开操作时只说它落在哪些单元上；这里把单元换成候选仓库：操作默认落在单元自己的 `root`，
  // 它里面能写的 worktree 不止一个时，对话框里可以换（adrs/008）。`values` 是输入框里先填好的值。
  const { open: openAction } = action;
  const open = useCallback((id: ActionId, target: string, targets: readonly ActionTarget[], values?: ActionValues) => {
    openAction(id, target, targets.flatMap(entry => {
      const unit = byKey.get(entry.unit);
      if (unit === undefined) return [];
      const worktrees = writableWorktrees(unit).map(worktree => worktree.root);
      // 目标是提交号，而这个单元里它是另一个提交：这个仓库带上自己的提交号。
      return [{
        key: unit.key,
        root: unit.root,
        label: names.get(unit.key) ?? unit.label,
        preferred: entry.current === true,
        ...(worktrees.length > 1 ? { worktrees } : {}),
        ...(entry.oid !== undefined && entry.oid !== target ? { target: entry.oid } : {}),
      }];
    }), values);
  }, [openAction, byKey, names]);
  const api = useMemo<ActionsApi>(() => ({ open, enabled: !preview }), [open, preview]);
  // 对话框打开时给所有候选仓库读上游的读模型：版本号和进行中的操作从它来；它里面能写的不止一个 worktree 时（adrs/008）
  // 每个都读，对话框里可以换操作目标。右栏看未提交更改的那个 worktree 也一样。
  const repositoryPaths = useMemo(() => [...new Set([
    ...(changesTarget === undefined ? [] : [changesTarget]),
    ...(action.dialog?.repositories ?? []).flatMap(repository => [repository.root, ...(repository.worktrees ?? [])]),
  ])], [changesTarget, action.dialog]);
  const workTrees = useIdeaGitWorkTrees(client, workspaceId, repositoryPaths, visible);
  const states = useMemo<ReadonlyMap<string, IdeaGitWorkTreeEntry> | undefined>(() => {
    const repositories = action.dialog?.repositories;
    return repositories === undefined ? undefined : new Map(repositories.map(repository => [repository.key, workTrees.get(repository.root)]));
  }, [action.dialog, workTrees]);
  const contextOf = (repository: ActionRepository): ActionContext => actionContext(byKey.get(repository.key)?.refs, workTrees.get(repository.root).repository);

  const { reload: reloadRepositories } = repositories;
  const { reload: reloadLog } = log;
  const { invalidate } = workTrees;
  useEffect(() => { invalidateRef.current = invalidate; }, [invalidate]);
  // 手动刷新：发现、提交日志、未提交的更改一起重读。
  const refresh = () => { reloadRepositories(); reloadLog(); invalidate(); };
  // 写操作之后（做成的、停在半路的都算）：重读日志和未提交的更改（硬性要求 17）。发现不用重做：做成的命令完成时上游已经发过
  // `git.repository.changed`，发现跟着重做了一次；没做成的命令不改引用，日志的应答会点名变了的单元。
  const afterWrite = useCallback(() => { reloadLog(); invalidate(); }, [reloadLog, invalidate]);
  // 在归属里点了一行：右栏换成那个提交；它不在已经取到的日志里（更早，或者被筛掉了）就按提交号筛出来。
  const jumpTo = (selection: LogSelection) => {
    update({ selection });
    const loaded = log.result?.page.commits.some(commit => commit.oid === selection.oid && unitRefs[commit.repository]?.key === selection.unit) ?? false;
    if (!loaded) { filter.clear(); filter.set("text", selection.oid.slice(0, 12)); }
  };

  const message: Record<IdeaGitRepositoriesState, string> = {
    idle: t("forkExt.ideaGit.noRepositories"),
    ready: t("forkExt.ideaGit.noRepositories"),
    loading: t("forkExt.ideaGit.loading"),
    failed: t("forkExt.ideaGit.loadFailed", { message: repositories.error ?? "" }),
    unavailable: t("forkExt.ideaGit.unavailable"),
  };
  const emptyLog = filter.active ? t("forkExt.ideaGit.noMatches") : t("forkExt.ideaGit.noCommits");
  // 一个仓库都没勾：日志不读，直接说没勾仓库。
  const logMessage = participating.length === 0 ? t("forkExt.ideaGit.noRepositoryTicked")
    : log.state === "failed" ? t("forkExt.ideaGit.logFailed", { message: log.error ?? "" })
    : log.state === "ready" ? emptyLog : t("forkExt.ideaGit.loading");
  // 进行中的操作（合并、变基……）和「继续」「中止」都按右栏当前选中的仓库。
  const progress = changesTarget === undefined ? undefined : workTrees.get(changesTarget).repository?.operation;
  // 各栏的大小和最小值交给样式：手柄拖到最小值就停。自定义属性不在 CSSProperties 的类型里。
  const bodyStyle = {
    "--idea-git-branches": `${layout.branches}px`,
    "--idea-git-branches-min": `${BRANCHES_MIN}px`,
    "--idea-git-log-min": `${LOG_MIN}px`,
    "--idea-git-log-stacked-min": `${STACKED_LOG_MIN}px`,
    "--idea-git-details": `${layout.details}px`,
    "--idea-git-details-min": `${DETAILS_MIN}px`,
    "--idea-git-stacked-branches": `${layout.stackedBranches}px`,
    "--idea-git-stacked-details": `${layout.stackedDetails}px`,
    "--idea-git-stacked-min": `${STACKED_MIN}px`,
  } as CSSProperties;
  // 过滤栏的末尾：演示标记（演示模式下）和「刷新」。没有仓库可列时这一段自己占一行，发现失败了还能重试。
  const tools = (
    <span className="idea-git-filter-tools">
      {preview && marks ? <span className="idea-git-demo">{t("common.demo")}</span> : null}
      <button type="button" className="btn small ghost" onClick={refresh} disabled={repositories.state === "loading" || repositories.state === "unavailable"}>
        {t("forkExt.ideaGit.refresh")}
      </button>
    </span>
  );
  return (
    <ActionsProvider api={api}>
      <div className="idea-git">
        {units.length > 0 ? (
          <>
            <FilterBar
              discovered={units}
              names={names}
              excluded={ui.excluded}
              units={participating}
              values={filter.values}
              active={filter.active || ui.excluded.size > 0}
              count={commitCount}
              hasMore={hasMore}
              onSet={filter.set}
              onParticipating={checkedKeys => update({ excluded: new Set(units.filter(unit => !checkedKeys.includes(unit.key)).map(unit => unit.key)) })}
              onClear={() => { filter.clear(); update({ excluded: NOTHING }); }}
              tools={tools}
            />
            {/* 发现没有找全时说一声。 */}
            {repositories.truncated ? <p className="idea-git-scan" role="status">{t("forkExt.ideaGit.scanTruncated")}</p> : null}
            {repositories.skipped > 0 ? <p className="idea-git-scan" role="status">{t("forkExt.ideaGit.scanSkipped", { count: repositories.skipped })}</p> : null}
            {repositories.state === "failed" && repositories.error !== undefined ? <p className="idea-git-scan" role="alert">{message.failed}</p> : null}
            {progress === undefined ? null : (
              <div className="idea-git-progress" role="status">
                <span>{t(`forkExt.ideaGit.${PROGRESS_LABEL[progress]}`)}</span>
                {preview || changesUnit === undefined ? null : (
                  <span className="idea-git-progress-tools">
                    <button type="button" className="btn small outline" onClick={() => open("continueOp", "", [{ unit: changesUnit.key }])}>{t("forkExt.ideaGit.actions.continueOp")}</button>
                    <button type="button" className="btn small outline" onClick={() => open("abortOp", "", [{ unit: changesUnit.key }])}>{t("forkExt.ideaGit.actions.abortOp")}</button>
                  </span>
                )}
              </div>
            )}
            {action.notice === undefined ? null : (
              <p className="idea-git-notice" role="status">
                <span>{action.notice}</span>
                <button type="button" className="btn small ghost" onClick={action.dismissNotice}>{t("forkExt.ideaGit.dismiss")}</button>
              </p>
            )}
            {/* 换了工作区：三栏里的滚动位置、选中的文件、看了一半的差异都作废。 */}
            <div key={repositoryRoot ?? ""} className="idea-git-body" style={bodyStyle}>
              <BranchesPane
                units={participating}
                grouping={branchGrouping}
                onGrouping={setBranchGrouping}
                shown={filter.values.branch}
                onShow={name => filter.set("branch", name)}
              />
              <SplitHandle
                axis="auto"
                side="before"
                reset={{ x: BRANCHES_DEFAULT, y: STACKED_BRANCHES_DEFAULT }}
                label={t("forkExt.ideaGit.resizeBranches")}
                onResize={(px, along) => resize(along === "x" ? { branches: px } : { stackedBranches: px })}
              />
              {log.result !== undefined && commitCount > 0
                // 换了过滤器、换了参与的仓库就换一个列表：滚动位置回到顶部。
                ? <LogPane
                  key={`${filterKey(filter.filters)}:${[...ui.excluded].sort().join(",")}`}
                  units={participating}
                  page={log.result.page}
                  loadingMore={log.loadingMore}
                  stalled={log.stalled}
                  loadMore={log.loadMore}
                  selected={selected}
                  onSelect={selection => update({ selection })}
                  columns={layout.columns}
                  onColumns={columns => resize({ columns })}
                />
                : <div className="empty" role="status"><p>{logMessage}</p></div>}
              <SplitHandle
                axis="auto"
                side="after"
                reset={{ x: DETAILS_DEFAULT, y: STACKED_DETAILS_DEFAULT }}
                label={t("forkExt.ideaGit.resizeDetails")}
                onResize={(px, along) => resize(along === "x" ? { details: px } : { stackedDetails: px })}
              />
              <DetailsPane
                client={client}
                workspaceId={workspaceId}
                units={participating}
                selection={selected}
                changesUnit={changesUnit?.key}
                onChangesUnit={key => update({ changesUnit: key })}
                target={changesTarget}
                onTarget={root => { if (changesUnit !== undefined) update({ targets: new Map(ui.targets).set(changesUnit.key, root) }); }}
                messageHeight={layout.message}
                onMessageHeight={px => resize({ message: px })}
                viewer={layout.viewer}
                onViewer={viewer => resize({ viewer })}
                visible={visible}
                workTrees={workTrees}
                actionsEnabled={!preview}
                onChanged={afterWrite}
                onSelectCommit={jumpTo}
                onShowChanges={() => update({ selection: undefined })}
              />
            </div>
          </>
        ) : (
          <>
            <div className="idea-git-filters">{tools}</div>
            <div className="empty" role="status"><p>{message[repositories.state]}</p></div>
          </>
        )}
        {action.dialog === undefined ? null : (
          <ActionDialog
            key={`${action.dialog.spec.id}:${action.dialog.target}:${action.dialog.repositories.map(repository => repository.key).join(",")}`}
            request={action.dialog}
            running={action.running}
            results={action.results}
            states={states}
            onCancel={action.close}
            onConfirm={(values, repositories) => { void action.confirm(values, repositories, contextOf, afterWrite); }}
          />
        )}
      </div>
    </ActionsProvider>
  );
}
