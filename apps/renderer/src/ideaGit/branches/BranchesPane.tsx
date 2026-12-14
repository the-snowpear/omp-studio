import { useMemo, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { IdeaGitRepositoryUnit } from "../../../../desktop/src/idea-git-shared";
import { AppSelect } from "../../AppSelect";
import { MenuEntries, Popover, type BrowserMenuEntry } from "../../fileBrowser/FileBrowserChrome";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import { useActions, type ActionsApi } from "../actions/ActionsContext";
import { ACTIONS, type ActionId, type ActionTarget, type ActionValues } from "../actions/operations";
import { currentUnit, unitNames } from "../units";
import { branchLabel, buildBranchTree, type BranchGrouping, type BranchLeaf, type BranchOrigin, type BranchTreeNode } from "./branchTree";

/** 关键词只筛叶子；目录、远程、仓库节点留着，只要底下还有匹配的分支、标签。 */
function pruneTree(nodes: readonly BranchTreeNode[], needle: string): readonly BranchTreeNode[] {
  if (needle === "") return nodes;
  const kept: BranchTreeNode[] = [];
  for (const node of nodes) {
    if (node.kind === "leaf") { if (node.name.toLocaleLowerCase().includes(needle)) kept.push(node); continue; }
    const children = pruneTree(node.children, needle);
    if (children.length > 0) kept.push({ ...node, children });
  }
  return kept;
}

interface BranchesPaneProps {
  /** 参与的单元，保持发现顺序。 */
  readonly units: readonly IdeaGitRepositoryUnit[];
  readonly grouping: BranchGrouping;
  readonly onGrouping: (grouping: BranchGrouping) => void;
  /** 提交日志正按哪个引用在筛（`main`、`origin/main`、`v1`）：中间只看它能到达的提交，这一行标出来。 */
  readonly shown: string;
  /** 双击（或对着它按空格）一个分支、远程分支或标签：提交日志换成它能到达的提交。 */
  readonly onShow: (name: string) => void;
}

/** 菜单贴着哪里打开：右键打开的贴着光标；键盘（菜单键、Shift+F10、回车）打开的贴着这一行，关掉后焦点回到它。 */
type MenuWhere = { readonly point: { readonly x: number; readonly y: number } } | { readonly anchor: HTMLElement };

/**
 * 打开着操作菜单的一样东西，和它的菜单：一个分支、远程分支或标签，或者一个标题
 * （本地分支、远程分支、标签这三个分组的标题，或者某个远程那一行）。
 */
interface OpenMenu {
  readonly label: string;
  readonly entries: readonly BrowserMenuEntry[];
  readonly where: MenuWhere;
}

/** 右键的是哪一个引用，落在哪些单元里。 */
interface Picked {
  readonly kind: "local" | "remote" | "tag";
  readonly name: string;
  readonly repositories: readonly BranchOrigin[];
}

/** 打开一行（分支、远程分支、标签）的操作菜单。 */
type OpenRow = (leaf: BranchLeaf, where: MenuWhere) => void;
/** 打开某个远程那一行的操作菜单。 */
type OpenRemote = (remote: string, where: MenuWhere) => void;
/** 打开分组标题的操作菜单。 */
type OpenTitle = (label: string, entries: readonly BrowserMenuEntry[], where: MenuWhere) => void;

type LeafProps = Pick<BranchesPaneProps, "shown" | "onShow">;

interface TreeProps extends LeafProps {
  readonly node: BranchTreeNode;
  readonly depth: number;
  readonly icon: IconName;
  /** 能做写操作时才有：右键（菜单键、回车）打开针对这一行的操作。 */
  readonly openMenu: OpenRow | undefined;
  /** 能做写操作时才有：远程那一行右键（菜单键）打开针对这个远程的操作。 */
  readonly openRemote: OpenRemote | undefined;
}

/** 菜单键或 Shift+F10；`enter` 时回车也算，用在回车没有别的用处的那些行和标题上。 */
const menuKey = (event: ReactKeyboardEvent<HTMLElement>, enter: boolean): boolean =>
  event.key === "ContextMenu" || (event.shiftKey && event.key === "F10") || (enter && event.key === "Enter");

/** 叶子之外的节点都是一个能折叠的标题：文件夹、远程、仓库、目录。 */
const GROUP_ICONS: Record<Exclude<BranchTreeNode["kind"], "leaf">, IconName | undefined> = { folder: undefined, remote: undefined, repository: "worktree", directory: "folder" };

function TreeNode({ node, depth, icon, shown, onShow, openMenu, openRemote }: TreeProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(true);
  // 缩进用的深度不是一个标准的样式属性，所以断言一次。
  const indent = { "--idea-git-depth": depth } as CSSProperties;
  if (node.kind === "leaf") {
    const mark = <><Icon name={icon} /><span className="idea-git-label">{node.label}</span>{node.detail ? <span className="idea-git-detail">{node.detail}</span> : null}</>;
    const state = { "data-current": node.current ? "" : undefined, "data-selected": node.name === shown ? "" : undefined };
    // 演示模式和单独测试时就是普通的一行：能双击看它的提交，没有操作菜单。
    if (openMenu === undefined) return <div className="idea-git-row" {...state} style={indent} onDoubleClick={() => onShow(node.name)}>{mark}</div>;
    const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
      // 菜单键、Shift+F10、回车：打开针对它的操作。空格：和双击一样，提交日志里看它。
      if (menuKey(event, true)) {
        event.preventDefault();
        openMenu(node, { anchor: event.currentTarget });
      } else if (event.key === " ") {
        event.preventDefault();
        onShow(node.name);
      }
    };
    return (
      <div
        className="idea-git-row idea-git-leaf"
        {...state}
        style={indent}
        tabIndex={0}
        title={t("forkExt.ideaGit.branchRowHint")}
        onDoubleClick={() => onShow(node.name)}
        onContextMenu={event => {
          event.preventDefault();
          openMenu(node, { point: { x: event.clientX, y: event.clientY } });
        }}
        onKeyDown={onKeyDown}
      >{mark}</div>
    );
  }
  const label = node.kind === "remote" ? node.remote : node.label;
  const groupIcon = GROUP_ICONS[node.kind];
  // 远程那一行除了折叠，右键还有针对这个远程的操作：抓取它、改它的地址、删掉它。回车和空格留给折叠。
  const remote = node.kind === "remote" && openRemote !== undefined ? openRemote : undefined;
  return (
    <>
      <button
        type="button"
        className="idea-git-row idea-git-folder"
        aria-expanded={open}
        aria-haspopup={remote === undefined ? undefined : "menu"}
        style={indent}
        onClick={() => setOpen(value => !value)}
        onContextMenu={event => {
          if (node.kind !== "remote" || remote === undefined) return;
          event.preventDefault();
          remote(node.remote, { point: { x: event.clientX, y: event.clientY } });
        }}
        onKeyDown={event => {
          if (node.kind !== "remote" || remote === undefined || !menuKey(event, false)) return;
          event.preventDefault();
          remote(node.remote, { anchor: event.currentTarget });
        }}
      >
        <Icon name={open ? "chevron-d" : "chevron-r"} />
        {groupIcon === undefined ? null : <Icon name={groupIcon} />}
        <span className="idea-git-label">{label}</span>
      </button>
      {open ? node.children.map((child, index) => <TreeNode key={`${branchLabel(child)}:${index}`} node={child} depth={depth + 1} icon={icon} shown={shown} onShow={onShow} openMenu={openMenu} openRemote={openRemote} />) : null}
    </>
  );
}

/** 分组的标题：能做写操作时，右键（菜单键、Shift+F10、回车）给出不针对某个具体引用的操作。 */
function SectionTitle({ icon, label, hint, entries, onOpen }: { readonly icon: IconName; readonly label: string; readonly hint: string; readonly entries: readonly BrowserMenuEntry[] | undefined; readonly onOpen: OpenTitle }) {
  if (entries === undefined) return <h3 className="idea-git-section-title"><Icon name={icon} />{label}</h3>;
  return (
    <h3
      className="idea-git-section-title idea-git-menu-target"
      tabIndex={0}
      aria-haspopup="menu"
      title={hint}
      onContextMenu={event => {
        event.preventDefault();
        onOpen(label, entries, { point: { x: event.clientX, y: event.clientY } });
      }}
      onKeyDown={event => {
        if (!menuKey(event, true)) return;
        event.preventDefault();
        onOpen(label, entries, { anchor: event.currentTarget });
      }}
    ><Icon name={icon} />{label}</h3>
  );
}

/** 针对一个分支、远程分支或标签能做的操作。当前分支不能切换、合并、变基到自己，也不能删。 */
function entriesFor(picked: Picked, remotes: readonly string[], label: (id: ActionId) => string, hint: string, open: ActionsApi["open"]): readonly BrowserMenuEntry[] {
  // 同名的引用在各个仓库里可以指向不同的提交：目标是提交号的操作（在提交上建标签）带上每个仓库自己的提交号（adrs/007）；
  // 按名字做的操作（删标签）只说落在哪些仓库，不带提交号——带了面板会把提交号当成标签名。
  const named: readonly ActionTarget[] = picked.repositories.map(repository => ({ unit: repository.unit }));
  const targets: readonly ActionTarget[] = picked.kind === "tag"
    ? picked.repositories.map(repository => ({ unit: repository.unit, oid: repository.oid }))
    : picked.repositories.map(repository => ({ unit: repository.unit, current: repository.current }));
  const item = (id: ActionId, target = picked.name, blocked = false, aim = targets, values?: ActionValues): BrowserMenuEntry => ({
    label: label(id),
    danger: ACTIONS[id].danger,
    disabled: blocked ? hint : undefined,
    run: values === undefined ? () => open(id, target, aim) : () => open(id, target, aim, values),
  });
  // 任一仓库里它是当前分支，就不能切换、合并、变基到它，也不能删。
  const current = picked.repositories.some(repository => repository.current);
  if (picked.kind === "tag") return [item("tagCreate", picked.repositories[0]?.oid ?? ""), "sep", item("tagDelete", picked.name, false, named)];
  if (picked.kind === "remote") return [item("branchCheckoutRemote"), item("merge", picked.name, current), item("rebase", picked.name, current)];
  // 推送：有上游就推到上游所在的远程；没有上游就推给第一个远程（有 origin 用 origin），并顺手把它设为上游。
  const upstream = picked.repositories.find(repository => repository.upstream !== undefined)?.upstream;
  const remote = upstream?.split("/")[0] || (remotes.includes("origin") ? "origin" : remotes[0]) || "";
  return [
    item("branchSwitch", picked.name, current),
    item("branchCreate"),
    item("merge", picked.name, current),
    item("rebase", picked.name, current),
    item("push", picked.name, false, targets, { remote, branch: picked.name, setUpstream: upstream === undefined }),
    "sep",
    item("branchRename"),
    item("branchDelete", picked.name, current),
  ];
}

/** 标题上的一项操作：不针对某个具体引用，`targets` 是它可能落在的单元。 */
function groupItem(open: ActionsApi["open"], id: ActionId, label: string, targets: readonly ActionTarget[], target = "", values?: ActionValues): BrowserMenuEntry {
  return {
    label,
    danger: ACTIONS[id].danger,
    run: values === undefined ? () => open(id, target, targets) : () => open(id, target, targets, values),
  };
}

/** 三个分组的标题上不针对某个具体引用的操作：候选是参与的单元。 */
function titleEntries(open: ActionsApi["open"], label: (id: ActionId) => string, targets: readonly ActionTarget[]): Record<"local" | "remote" | "tags", readonly BrowserMenuEntry[]> {
  const item = (id: ActionId): BrowserMenuEntry => groupItem(open, id, label(id), targets);
  return {
    local: [item("branchCreate"), "sep", item("stashPush"), item("stashApply"), item("stashDrop")],
    remote: [item("fetch"), item("pull"), "sep", item("remoteAdd")],
    tags: [item("tagCreate")],
  };
}

/** 某个远程那一行上的操作：抓取它、改它的地址、删掉它。 */
function remoteEntries(open: ActionsApi["open"], remote: string, label: (id: ActionId) => string, fetchLabel: string, targets: readonly ActionTarget[]): readonly BrowserMenuEntry[] {
  return [
    { label: fetchLabel, danger: false, run: () => open("fetch", remote, targets, { remote }) },
    groupItem(open, "remoteSetUrl", label("remoteSetUrl"), targets, remote),
    groupItem(open, "remoteRemove", label("remoteRemove"), targets, remote),
  ];
}

/**
 * [fork] 左栏：本地分支、按远程分组的远程分支、标签，若干个日志单元的引用叠在一起（adrs/007）。
 * 不分组时同名的分支是一个节点，带着它在哪些仓库里；也可以按仓库、按目录分组。分组方式在标题旁选。
 * 当前分支高亮；分离 HEAD 每个单元各占一行。双击一行，中间的提交日志换成它能到达的提交；
 * 右键一行给出针对它的操作；右键分组的标题给出不针对某个具体引用的操作（新建分支、贮藏、抓取、拉取、远程管理），
 * 右键某个远程那一行给出只对它的抓取、改地址和删除（演示模式没有桌面桥，都不开放）。操作先选目标仓库。
 */
export function BranchesPane({ units, grouping, onGrouping, shown, onShow }: BranchesPaneProps) {
  const { t } = useI18n();
  const actions = useActions();
  // 演示模式没有桌面桥，写操作一律不开放。
  const writable = actions?.enabled === true ? actions : undefined;
  const tree = useMemo(() => buildBranchTree(units, grouping), [units, grouping]);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLocaleLowerCase();
  const shownTree = useMemo(() => needle === "" ? tree : {
    local: pruneTree(tree.local, needle),
    remote: pruneTree(tree.remote, needle),
    tags: pruneTree(tree.tags, needle),
  }, [tree, needle]);
  const names = useMemo(() => unitNames(units), [units]);
  // 推送时默认用哪个远程：各单元的远程，按发现的顺序。
  const remotes = useMemo(() => [...new Set(units.flatMap(unit => unit.refs.remotes))], [units]);
  const [menu, setMenu] = useState<OpenMenu | undefined>(undefined);
  const labelOf = (id: ActionId): string => t(`forkExt.ideaGit.actions.${id}`);
  const menuFor = (kind: Picked["kind"]): OpenRow | undefined => (writable === undefined
    ? undefined
    : (leaf, where) => setMenu({
      label: leaf.name,
      where,
      entries: entriesFor({ kind, name: leaf.name, repositories: leaf.repositories }, remotes, labelOf, t("forkExt.ideaGit.currentBranchHint"), writable.open),
    }));
  const pick = menuFor("local");
  const remotePick = menuFor("remote");
  const tagPick = menuFor("tag");
  // 标题上的操作：候选是参与的单元，某个远程的操作只列有这个远程的单元；当前仓库默认勾上（adrs/007），在所有参与的单元里找。
  const current = useMemo(() => currentUnit(units), [units]);
  const targetsOf = (members: readonly IdeaGitRepositoryUnit[]): readonly ActionTarget[] => members.map(unit => ({ unit: unit.key, current: unit.key === current?.key }));
  const titles = writable === undefined ? undefined : titleEntries(writable.open, labelOf, targetsOf(units));
  const openRemote: OpenRemote | undefined = writable === undefined
    ? undefined
    : (remote, where) => setMenu({
      label: remote,
      where,
      entries: remoteEntries(writable.open, remote, labelOf, t("forkExt.ideaGit.fetchRemote", { remote }), targetsOf(units.filter(unit => unit.refs.remotes.includes(remote)))),
    });
  const openTitle: OpenTitle = (label, entries, where) => setMenu({ label, entries, where });
  const titleHint = t("forkExt.ideaGit.groupMenuHint");
  const leafProps = { shown, onShow };
  const detached = units.filter(unit => unit.refs.head.oid !== undefined && unit.refs.head.branch === undefined);
  // 一个仓库都没勾：三个分组都没有意义（它们标题上的操作也没有地方落），只说没勾仓库。
  if (units.length === 0) {
    return (
      <div className="idea-git-branches">
        <div className="idea-git-pane-head"><span className="idea-git-title">{t("forkExt.ideaGit.branchesTitle")}</span></div>
        <p className="idea-git-hint">{t("forkExt.ideaGit.noRepositoryTicked")}</p>
      </div>
    );
  }
  return (
    <div className="idea-git-branches">
      <div className="idea-git-pane-head">
        <span className="idea-git-title">{t("forkExt.ideaGit.branchesTitle")}</span>
        <input
          type="search"
          className="input idea-git-filter-branches"
          value={query}
          aria-label={t("forkExt.ideaGit.filterBranches")}
          placeholder={t("forkExt.ideaGit.filterBranches")}
          onChange={event => setQuery(event.target.value)}
        />
        {units.length > 1 ? (
          <AppSelect className="select" aria-label={t("forkExt.ideaGit.groupingTitle")} value={grouping} onChange={event => onGrouping(event.target.value as BranchGrouping)}>
            <option value="none">{t("forkExt.ideaGit.groupingNone")}</option>
            <option value="repository">{t("forkExt.ideaGit.groupingRepository")}</option>
            <option value="directory">{t("forkExt.ideaGit.groupingDirectory")}</option>
          </AppSelect>
        ) : null}
      </div>
      <section className="idea-git-section">
        <SectionTitle icon="branch" label={t("forkExt.ideaGit.localBranches")} hint={titleHint} entries={titles?.local} onOpen={openTitle} />
        {detached.map(unit => (
          <div key={unit.key} className="idea-git-row" data-current="">
            <Icon name="history" />
            {/* 几个单元时写明是哪个仓库的 HEAD。 */}
            <span className="idea-git-label">{units.length > 1 ? `${names.get(unit.key) ?? unit.label} · ` : ""}{t("forkExt.ideaGit.detachedHead")}</span>
            <span className="idea-git-detail">{unit.refs.head.oid?.slice(0, 7)}</span>
          </div>
        ))}
        {shownTree.local.length > 0
          ? shownTree.local.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="branch" {...leafProps} openMenu={pick} openRemote={openRemote} />)
          : <p className="idea-git-hint">{needle !== "" ? t("forkExt.ideaGit.noBranchMatches") : units.every(unit => unit.refs.head.oid === undefined) ? t("forkExt.ideaGit.noCommits") : t("forkExt.ideaGit.noBranches")}</p>}
      </section>
      {/* 一个远程都没有时这一组也留着：「添加远程」从这里进。 */}
      <section className="idea-git-section">
        <SectionTitle icon="globe" label={t("forkExt.ideaGit.remoteBranches")} hint={titleHint} entries={titles?.remote} onOpen={openTitle} />
        {shownTree.remote.length > 0
          ? shownTree.remote.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="branch" {...leafProps} openMenu={remotePick} openRemote={openRemote} />)
          : <p className="idea-git-hint">{needle !== "" ? t("forkExt.ideaGit.noBranchMatches") : t("forkExt.ideaGit.noRemotes")}</p>}
      </section>
      <section className="idea-git-section">
        <SectionTitle icon="tag" label={t("forkExt.ideaGit.tags")} hint={titleHint} entries={titles?.tags} onOpen={openTitle} />
        {shownTree.tags.length > 0
          ? shownTree.tags.map((node, index) => <TreeNode key={`${branchLabel(node)}:${index}`} node={node} depth={0} icon="tag" {...leafProps} openMenu={tagPick} openRemote={openRemote} />)
          : <p className="idea-git-hint">{needle !== "" ? t("forkExt.ideaGit.noBranchMatches") : t("forkExt.ideaGit.noTags")}</p>}
      </section>
      {menu === undefined ? null : (
        <Popover {...("point" in menu.where ? { point: menu.where.point } : { anchor: menu.where.anchor })} onClose={() => setMenu(undefined)} label={menu.label}>
          <MenuEntries entries={menu.entries} onClose={() => setMenu(undefined)} />
        </Popover>
      )}
    </div>
  );
}
