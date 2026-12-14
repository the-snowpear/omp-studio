import { useEffect, useRef, type KeyboardEvent } from "react";
import type { SessionBranchGraphNode } from "@omp-studio/studio-protocol";
import { Icon, type IconName } from "../../icons";
import { useI18n } from "../../i18n";
import type { BranchRow } from "./branchModel";

const KIND_ICON: Record<SessionBranchGraphNode["kind"], IconName> = {
  user: "user", assistant: "sparkles", assistantText: "sparkles", thinking: "brain", toolCall: "terminal", ask: "message", compaction: "compact",
};

/** Branches tree: one row per node, active path straight down, other branches indented under their fork. */
export function BranchTree({ rows, selectedId, onSelect, onActivate }: {
  rows: readonly BranchRow[];
  selectedId: string | undefined;
  onSelect: (id: string) => void;
  onActivate: (id: string) => void;
}) {
  const { t } = useI18n();
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(selectedId ?? "")}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  const move = (delta: number) => {
    const index = rows.findIndex(row => row.node.id === selectedId);
    const next = rows[Math.max(0, Math.min(rows.length - 1, (index < 0 ? 0 : index) + delta))];
    if (next) onSelect(next.node.id);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "j") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp" || event.key === "k") { event.preventDefault(); move(-1); }
    else if (event.key === "Home") { event.preventDefault(); move(-rows.length); }
    else if (event.key === "End") { event.preventDefault(); move(rows.length); }
    else if (event.key === "Enter" && selectedId) { event.preventDefault(); onActivate(selectedId); }
  };
  return <div className="bm-tree" role="tree" aria-label={t("r195.branch.tree")} tabIndex={0} ref={listRef} onKeyDown={onKeyDown}
    aria-activedescendant={selectedId ? `bm-node-${selectedId}` : undefined}>
    {rows.map(({ node, depth, forkChild }) => {
      const selected = node.id === selectedId;
      return <div key={node.id} id={`bm-node-${node.id}`} data-node={node.id} role="treeitem" aria-level={depth + 1} aria-selected={selected}
        className={`bm-row${selected ? " selected" : ""}${node.onActivePath ? " active" : ""}${forkChild ? " fork-child" : ""}`}
        style={{ ["--bm-depth" as string]: depth }}
        onClick={() => onSelect(node.id)} onDoubleClick={() => onActivate(node.id)}>
        <span className="bm-rail" aria-hidden />
        <span className={`bm-kind kind-${node.kind}`}><Icon name={KIND_ICON[node.kind]} extra="xs" /></span>
        <span className="bm-label">{node.toolName ?? node.label}</span>
        <span className="bm-preview">{node.preview}</span>
        {node.branchCount > 1 ? <span className="r195-pill purple bm-fork" data-tip={t("r195.branch.forkTip", { count: node.branchCount })}><Icon name="branch" extra="xs" />{node.branchCount}</span> : null}
        {node.ownerSessionId || node.forkedSessionIds?.length ? <span className="r195-pill blue" data-tip={t("r195.branch.forkedSession")}>{t("r195.branch.session")}</span> : null}
        {node.hasAskForm ? <span className="r195-pill amber">{t("r195.branch.ask")}</span> : null}
      </div>;
    })}
  </div>;
}
