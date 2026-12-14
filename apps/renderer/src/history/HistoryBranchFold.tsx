import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SessionHistoryEntry, SessionHistoryBranchSummary, SessionId } from "@omp-studio/client-contract";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import "./historyBranchFold.css";

type Branch = SessionHistoryBranchSummary;
type Owners = ReadonlyMap<SessionId, SessionHistoryEntry>;

export function historyMatch(branches: readonly Branch[] | undefined, query: string) {
  return !!query && !!branches?.some(branch => branch.firstPrompt.toLowerCase().includes(query));
}

/** Leave archive rows individually selectable for bulk restore and deletion. */
export function foldHistoryBranches(entries: readonly SessionHistoryEntry[], query: string, archived: boolean, title: (entry: SessionHistoryEntry) => string) {
  const owners = new Map(entries.flatMap(entry => entry.sessionId ? [[entry.sessionId, entry] as const] : []));
  const covered = new Set<SessionId>();
  const matches = (entry: SessionHistoryEntry) => (title(entry) + " " + (entry.summary ?? "")).toLowerCase().includes(query);
  const rows = entries.filter(entry => {
    if (!entry.branches || entry.branches.length < 2 || archived) return matches(entry);
    if (!matches(entry) && !historyMatch(entry.branches, query)) return false;
    for (const branch of entry.branches) {
      if (!branch.sessionId || branch.sessionId === entry.sessionId) continue;
      const child = owners.get(branch.sessionId);
      // Keep a title-only search hit and any restore action directly accessible.
      if (child && child.status !== "archived" && !(query && matches(child))) covered.add(branch.sessionId);
    }
    return true;
  });
  return { owners, rows: rows.filter(entry => !entry.sessionId || !covered.has(entry.sessionId)) };
}

export function useBranchFold(match = "") {
  const id = useId();
  const [manual, setManual] = useState(false);
  const [dismissed, setDismissed] = useState("");
  if (dismissed && dismissed !== match) setDismissed("");
  const open = match ? dismissed !== match : manual;
  const toggle = () => match ? setDismissed(open ? match : "") : setManual(!open);
  return { id, open, toggle };
}

export function HistoryBranchToggle({ count, open, controls, onToggle }: { count: number; open: boolean; controls: string; onToggle: () => void }) {
  const { t } = useI18n();
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowLeft" && open) onToggle();
    else if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      const doc = event.currentTarget.ownerDocument;
      if (!open) onToggle();
      requestAnimationFrame(() => doc.getElementById(controls)?.querySelector<HTMLElement>(".hist-branch")?.focus());
    } else return;
    event.preventDefault();
  };
  return <button type="button" id={controls + "-toggle"} className={"hist-branch-toggle" + (open ? " open" : "")}
    aria-expanded={open} aria-controls={controls} data-tip={t("r195.histBranch.keys")} onKeyDown={keyDown} onClick={onToggle}>
    <Icon name="fork" extra="xs" />{t("r195.histBranch.count", { count })}<Icon name="chevron-r" extra="xs hist-branch-chevron" />
  </button>;
}

// The catalog lists sessions by depth. Reattach a fork to its unique parent
// path when available, otherwise retain its ordinary session parent.
function branchTree(branches: readonly Branch[], owners?: Owners) {
  const children = new Map<Branch, Branch[]>();
  const byId = new Map(branches.map(branch => [branch.branchId, branch]));
  const numbers = new Map(branches.map((branch, index) => [branch, index + 1]));
  const paths = new Map(branches.filter(branch => branch.leafId).map(branch => [JSON.stringify([branch.sessionId, branch.leafId]), branch]));
  const roots: Branch[] = [];
  for (const branch of branches) {
    const owner = branch.sessionId ? owners?.get(branch.sessionId) : undefined;
    const origin = owner && owner.originLeafId && branch.branchId === owner.sessionId
      ? paths.get(JSON.stringify([owner.parentSessionId, owner.originLeafId])) : undefined;
    const parent = origin ?? (branch.parentBranchId ? byId.get(branch.parentBranchId) : undefined);
    if (!parent || parent === branch) roots.push(branch);
    else {
      const list = children.get(parent) ?? [];
      list.push(branch);
      children.set(parent, list);
    }
  }
  return { children, roots, numbers };
}

function highlight(text: string, query: string) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  return at < 0 ? text : <>{text.slice(0, at)}<mark>{text.slice(at, at + query.length)}</mark>{text.slice(at + query.length)}</>;
}

export function HistoryBranchList({ id, branches, onOpen, owners, query = "", archived = false }: {
  id: string; branches: readonly Branch[]; onOpen: (branch: Branch) => void;
  owners?: Owners; query?: string; archived?: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const tree = useMemo(() => branchTree(branches, owners), [branches, owners]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) => setFolded(before => {
    const next = new Set(before);
    if (!next.delete(key)) next.add(key);
    return next;
  });
  const time = useMemo(() => new Intl.DateTimeFormat(resolvedLanguage === "zh" ? "zh-CN" : "en-US",
    { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }), [resolvedLanguage]);
  const keyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const list = event.currentTarget;
    const items = [...list.querySelectorAll<HTMLButtonElement>(".hist-branch")];
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(".hist-branch");
    if (!button) return;
    const at = items.indexOf(button);
    const expanded = button.getAttribute("aria-expanded");
    const parent = button.closest("ul")?.parentElement?.querySelector<HTMLButtonElement>(":scope > .hist-branch-line > .hist-branch");
    const header = list.ownerDocument.getElementById(id + "-toggle");
    switch (event.key) {
      case "Home": items[0]?.focus(); break;
      case "End": items.at(-1)?.focus(); break;
      case "ArrowUp": (items[at - 1] ?? header)?.focus(); break;
      case "ArrowDown": items[at + 1]?.focus(); break;
      case "ArrowRight":
        if (expanded === "false") toggle(button.dataset.key!);
        else if (expanded) items[at + 1]?.focus();
        break;
      case "ArrowLeft":
        if (expanded === "true") toggle(button.dataset.key!);
        else if (parent) parent.focus();
        else { header?.focus(); header?.click(); }
        break;
      case "Escape": header?.focus(); header?.click(); break;
      case "*": setFolded(new Set()); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };
  const render = (items: readonly Branch[], level: number): ReactNode => items.map(branch => {
    const owner = branch.sessionId ? owners?.get(branch.sessionId) : undefined;
    const inactive = owner ? owner.status === "archived" : archived && !branch.sessionId;
    const title = branch.firstPrompt.trim() || owner?.title || t("r195.histBranch.untitled", { number: tree.numbers.get(branch)! });
    const key = JSON.stringify([branch.sessionId, branch.branchId]);
    const kids = tree.children.get(branch);
    const open = !folded.has(key);
    const point = owner?.sessionId === branch.branchId ? owner.forkPointId : undefined;
    const timestamp = Date.parse(branch.lastActiveAt);
    return <li key={key} role="none">
      <div className="hist-branch-line">
        {kids ? <button type="button" tabIndex={-1} className="hist-branch-fold"
          aria-label={t(open ? "sidebar.hideForks" : "sidebar.showForks", { count: kids.length })}
          aria-expanded={open} onClick={() => toggle(key)}><Icon name="chevron-r" extra="xs" /></button>
          : <span className="hist-branch-rail" aria-hidden />}
        <button type="button" className={"hist-branch" + (branch.isActive ? " active" : "")} role="treeitem" data-key={key}
          aria-level={level} aria-expanded={kids ? open : undefined} aria-disabled={inactive || undefined}
          data-tip={inactive ? t("history.unarchiveFirst") : title} onClick={() => { if (!inactive) onOpen(branch); }}>
          <span className="hist-branch-prompt">{highlight(title, query)}</span>
          {point ? <span className="hist-branch-point" data-tip={t("r195.histBranch.point", { id: point })}><Icon name="fork" extra="xs" />{point.slice(0, 8)}</span> : null}
          {inactive ? <span className="chip gray xs">{t("history.archived")}</span>
            : branch.isActive ? <span className="chip blue xs">{t("r195.histBranch.active")}</span> : null}
          {Number.isFinite(timestamp) ? <time className="hist-branch-time" dateTime={branch.lastActiveAt}>{time.format(timestamp)}</time> : null}
        </button>
      </div>
      {kids && open ? <ul role="group">{render(kids, level + 1)}</ul> : null}
    </li>;
  });
  return <ul className="hist-branches" id={id} role="tree" aria-label={t("r195.histBranch.list")} onKeyDown={keyDown}>
    {render(tree.roots, 1)}
  </ul>;
}
