import { memo, type CSSProperties } from "react";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import type { DirectoryBodyRow } from "./types";
import type { ActionRow, DirectoryEvents } from "./view";

export function MoreButton({ row, events, open }: { row: ActionRow; events: DirectoryEvents; open: boolean }) {
  const { t } = useI18n();
  const label = t("common.moreActions");
  return <button type="button" className={open ? "icon-btn open" : "icon-btn"} data-tip={label}
    aria-label={label} aria-haspopup="menu" aria-expanded={open}
    onMouseDown={event => event.stopPropagation()} onClick={event => events.menu(event, row)}>
    <Icon name="more" extra="sm" />
  </button>;
}

export function FoldButton({ row, events }: { row: DirectoryBodyRow; events: DirectoryEvents }) {
  const { t } = useI18n();
  if (!row.foldKey || !row.forks) return null;
  const label = row.folded ? t("sidebar.showForks", { count: row.forks }) : t("sidebar.hideForks");
  return <>
    <button type="button" className="t-fold" aria-expanded={!row.folded} aria-label={label} data-tip={label}
      onClick={() => events.fold(row)}><Icon name="chevron-r" extra="sm" /></button>
    {row.folded && <button type="button" className="t-forks" aria-expanded={false}
      aria-label={t("sidebar.forksHidden", { count: row.forks })} data-tip={label} onClick={() => events.fold(row)}>
      <Icon name="fork" extra="sm" />{row.forks}
    </button>}
  </>;
}

/** Deep descendants share the last gutter, leaving space for the title even
 * when the sidebar is at its minimum width. */
export const indent = (depth: number) => Math.min(depth, 3) * 14 + Math.min(Math.max(depth - 3, 0), 3) * 7;
const at = (depth: number) => ({ "--wire-x": `${indent(depth)}px` } as CSSProperties);

export const BranchLines = memo(function BranchLines({ row }: { row: DirectoryBodyRow }) {
  if (!row.depth && !row.hasStemDown) return null;
  return <span className="directory-wires" aria-hidden="true">
    {row.wireColumns.map(({ key, elbow, continues }, column) => (elbow || continues) &&
      <span key={key} data-wire-key={key} data-elbow={elbow || undefined} data-continues={continues || undefined}
        style={{ ...at(column), "--wire-span": `${Math.max(5, indent(column + 1) - indent(column) - 3)}px` } as CSSProperties} />)}
    {row.hasStemDown && <span data-wire-key={row.rowKey} data-stem="" style={at(row.depth)} />}
  </span>;
});
