import type { ReactNode } from "react";
import { Icon } from "../icons";
import { MenuItem } from "../menus";
import { useI18n } from "../i18n";
import type { ForkRow, ForkTreeMemory } from "./forkTree";

/**
 * Plain rows render as they always did. A family gets a wrapper whose lines
 * (sidebar.css「分叉树」) run from the source row down to each fork.
 */
export function renderForkForest<T>(rows: readonly ForkRow<T>[], renderRow: (row: ForkRow<T>) => ReactNode, nested = false): ReactNode[] {
  return rows.map(row => !nested && row.forks === 0 ? renderRow(row) : (
    <div className="fork-family" key={`fork:${row.key}`}>
      {renderRow(row)}
      {row.children.length > 0 ? <div className="fork-kids" role="group">{renderForkForest(row.children, renderRow, true)}</div> : null}
    </div>
  ));
}

/** The mark a source row keeps in its status column: hollow while open, filled while folded. */
export const forkBranch = (row: ForkRow<unknown>) => row.forks === 0 ? undefined : row.folded ? "folded" as const : "open" as const;

/** A row that just moved or appeared flashes once where it landed. */
export const forkArrival = (row: ForkRow<unknown>, arrived: string | undefined) =>
  row.key !== undefined && row.key === arrived ? { "data-fork-arrive": "" } : {};

/** Sits over the row's status column; the column's mark gives way to it on hover. */
export function ForkFoldButton({ row, memory }: { row: ForkRow<unknown>; memory: ForkTreeMemory }) {
  const { t } = useI18n();
  const key = row.key;
  if (row.forks === 0 || key === undefined) return null;
  const label = row.folded ? t("sidebar.showForks", { count: row.forks }) : t("sidebar.hideForks");
  return <>
    <button type="button" className="t-fold" aria-expanded={!row.folded} aria-label={label} data-tip={label} onClick={() => memory.toggleFolded(key, row.folded)}>
      <Icon name="chevron-r" extra="sm" />
    </button>
    {row.folded ? <button type="button" className="t-forks" aria-expanded={false} aria-label={t("sidebar.forksHidden", { count: row.forks })}
      data-tip={label} onClick={() => memory.toggleFolded(key, true)}>
      <Icon name="fork" extra="sm" />{row.forks}
    </button> : null}
  </>;
}

const SOURCE_TITLE_CHARS = 16;

/** The row menu's tree section: fold a family, or take a fork out of it and back. */
export function ForkMenuItems<T>({ row, titleOf, memory, run, standalone = false }: {
  standalone?: boolean;
  row: ForkRow<T>;
  titleOf: (item: T) => string;
  memory: ForkTreeMemory;
  run: (action: () => void) => void;
}) {
  const { t } = useI18n();
  const { key, source } = row;
  if (key === undefined) return null;
  const items: ReactNode[] = [];
  if (row.forks > 0) {
    items.push(<MenuItem key="fold" icon={row.folded ? "chevron-d" : "chevron-u"} onClick={() => run(() => memory.toggleFolded(key, row.folded))}>
      {row.folded ? t("sidebar.showForks", { count: row.forks }) : t("sidebar.hideForks")}
    </MenuItem>);
  }
  if (source) {
    const chars = Array.from(titleOf(source.item));
    const title = chars.length > SOURCE_TITLE_CHARS ? `${chars.slice(0, SOURCE_TITLE_CHARS - 1).join("").trimEnd()}…` : chars.join("");
    items.push(<MenuItem key="move" icon={source.attached ? "arrow-l" : "arrow-r"}
      onClick={() => run(() => source.attached ? memory.detach(key) : memory.reattach(key, source.path))}>
      {t(source.attached ? "sidebar.moveOutOfFork" : "sidebar.moveBackToFork", { title })}
    </MenuItem>);
  }
  return items.length > 0 ? <>{items}{!standalone && <div className="menu-sep" />}</> : null;
}
