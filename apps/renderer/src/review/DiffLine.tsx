import type { ReactNode } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";

export type ChangesDiffLine =
  | { readonly kind: "row"; readonly mark: "+" | "-" | " "; readonly oldLn: string; readonly newLn: string; readonly text: string }
  | { readonly kind: "collapse"; readonly label: string };
export type ReviewRow = ChangesDiffLine | { readonly kind: "header"; readonly text: string };

export function DiffLine({ line, split, before, after }: { line: ChangesDiffLine; split: boolean; before?: ReactNode; after?: ReactNode }) {
  if (line.kind === "collapse") {
    return <div className="dl collapse"><Icon name="chevron-ud" extra="sm" /> {line.label}</div>;
  }
  const cls = line.mark === "+" ? "add" : line.mark === "-" ? "del" : "";
  const mark = line.mark === "+" ? "+" : line.mark === "-" ? "−" : " ";
  if (split) {
    const left = line.mark !== "+"
      ? <div className="half"><span className="ln">{line.oldLn}</span><span className="lc">{before ?? line.text}</span></div>
      : <div className="half"><span className="ln" /><span className="lc" /></div>;
    const right = line.mark !== "-"
      ? <div className="half"><span className="ln">{line.newLn}</span><span className="lc">{after ?? line.text}</span></div>
      : <div className="half"><span className="ln" /><span className="lc" /></div>;
    return <div className={`dl ${cls}`}>{left}{right}</div>;
  }
  return (
    <div className={`dl ${cls}`}>
      <span className="ln">{line.oldLn}</span>
      <span className="ln">{line.newLn}</span>
      <span className="dm" aria-hidden="true">{mark}</span>
      <span className="lc">{(line.mark === "-" ? before : after) ?? line.text}</span>
    </div>
  );
}

export function DiffDisplayMode({ split, onSplit }: { split: boolean; onSplit: (next: boolean) => void }) {
  const { t } = useI18n();
  return <span className="seg" role="radiogroup" aria-label={t("changes.diffDisplayMode")}>
    <button type="button" role="radio" aria-checked={!split} aria-label={t("changes.unifiedDiff")} data-tip={t("changes.unified")} className={split ? "" : "active"} onClick={() => onSplit(false)}>
      <Icon name="rows" extra="sm" />
    </button>
    <button type="button" role="radio" aria-checked={split} aria-label={t("changes.splitDiff")} data-tip={t("changes.split")} className={split ? "active" : ""} onClick={() => onSplit(true)}>
      <Icon name="columns" extra="sm" />
    </button>
  </span>;
}
