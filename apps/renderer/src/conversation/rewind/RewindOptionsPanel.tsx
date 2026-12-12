import type { SessionBranchGraphNode, SessionRewindPreview } from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { Switch } from "../../settings/SettingRow";

function SwitchRow(props: { checked: boolean; onChange: (next: boolean) => void; disabled?: boolean; label: string }) {
  return <div className={`bm-switch-row${props.disabled ? " disabled" : ""}`}><span>{props.label}</span><Switch checked={props.checked} onChange={props.onChange} label={props.label} {...(props.disabled ? { disabled: true } : {})} /></div>;
}
import { useI18n } from "../../i18n";
import type { Granularity } from "./branchModel";

export type RewindChoices = {
  granularity: Granularity;
  stopInFlight: boolean;
  summarizeBranch: boolean;
  summaryInstructions: string;
  reopenAsk: boolean;
  restoreFiles: boolean;
};

/** Fine-grained rewind: where to cut, what to do with the dropped branch, and the file plan. */
export function RewindOptionsPanel({ node, granularities, choices, onChange, preview, loading, streaming }: {
  node: SessionBranchGraphNode;
  granularities: readonly Granularity[];
  choices: RewindChoices;
  onChange: (next: RewindChoices) => void;
  preview: SessionRewindPreview | undefined;
  loading: boolean;
  streaming: boolean;
}) {
  const { t } = useI18n();
  const set = <K extends keyof RewindChoices>(key: K, value: RewindChoices[K]) => onChange({ ...choices, [key]: value });
  const restorable = preview?.files.filter(file => file.status === "clean").length ?? 0;
  return <div className="bm-options">
    <label className="r195-field">
      <span>{t("r195.branch.cutAt")}</span>
      <AppSelect className="select" value={choices.granularity} onChange={event => set("granularity", event.target.value as Granularity)} disabled={granularities.length < 2}>
        {granularities.map(value => <option key={value} value={value}>{t(`r195.branch.gran.${value}`)}</option>)}
      </AppSelect>
    </label>
    {granularities.length === 1 && granularities[0] === "turn" ? <p className="muted small">{t("r195.branch.turnOnly")}</p> : null}
    <div className="bm-switches">
      {streaming ? <SwitchRow checked={choices.stopInFlight} onChange={value => set("stopInFlight", value)} label={t("r195.branch.stopInFlight")} /> : null}
      <SwitchRow checked={choices.summarizeBranch} onChange={value => set("summarizeBranch", value)} label={t("r195.branch.summarize")} />
      {node.hasAskForm ? <SwitchRow checked={choices.reopenAsk} onChange={value => set("reopenAsk", value)} label={t("r195.branch.reopenAsk")} /> : null}
      <SwitchRow checked={choices.restoreFiles} onChange={value => set("restoreFiles", value)} disabled={!restorable} label={t("r195.branch.restoreFiles", { count: restorable })} />
    </div>
    {choices.summarizeBranch ? <label className="r195-field">
      <span>{t("r195.branch.summaryInstructions")}</span>
      <textarea className="input" rows={2} value={choices.summaryInstructions} placeholder={t("r195.branch.summaryPlaceholder")} onChange={event => set("summaryInstructions", event.target.value)} />
    </label> : null}
    <div className="bm-impact" role="status" aria-live="polite">
      {loading ? <span className="bm-impact-skeleton" /> : preview ? <>
        <span>{t("r195.branch.drops", { turns: preview.droppedTurns, messages: preview.droppedMessages })}</span>
        {preview.files.length ? <span>{t("r195.branch.files", { count: preview.files.length, conflicts: preview.files.filter(file => file.status === "conflict").length })}</span> : null}
        {preview.hasUntrackedShellCommands ? <span className="bm-warn">{t("r195.branch.untracked")}</span> : null}
        {preview.approximate ? <span className="muted">{t("r195.branch.approximate")}</span> : null}
      </> : null}
    </div>
  </div>;
}
