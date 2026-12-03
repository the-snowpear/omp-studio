import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { MODEL_PURPOSES, PURPOSE_ICON, type ModelPurpose } from "./modelPurpose";

export function usePurposeLabel() {
  const { t } = useI18n();
  return (purpose: ModelPurpose) => t(`modelConfig.purposeUi.${purpose}`);
}

/** A small chip naming a model's purpose. Chat is the default and stays quiet unless asked. */
export function PurposeChip({ purpose, showChat = false, count }: { purpose: ModelPurpose; showChat?: boolean; count?: number | undefined }) {
  const label = usePurposeLabel();
  if (purpose === "chat" && !showChat) return null;
  return (
    <span className="mc-purpose-chip" data-purpose={purpose}>
      <Icon name={PURPOSE_ICON[purpose]} extra="sm" />
      <span>{label(purpose)}</span>
      {count === undefined ? null : <span className="mc-purpose-count">{count}</span>}
    </span>
  );
}

type SegValue = ModelPurpose | "";

/**
 * A model's purpose. While it follows its provider (or the catalog) it reads
 * as one quiet line; "set separately" opens the full choice. Picking "follow"
 * again folds it back.
 */
export function PurposeField({
  value,
  inherited,
  followLabel,
  onChange,
  children,
}: {
  /** "" while the model follows; otherwise its own purpose. */
  value: SegValue;
  /** The purpose it gets while following. */
  inherited: ModelPurpose;
  followLabel: string;
  onChange: (next: SegValue) => void;
  /** Notes under the field (role hint, video limit). */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(value !== "");
  const label = usePurposeLabel();
  const choose = (next: SegValue) => { onChange(next); if (!next) setOpen(false); };
  return (
    <div className="field span2 mc-purpose-field">
      <label>{t("modelConfig.purposeUi.label")}</label>
      {open ? (
        <PurposeSeg value={value} onChange={choose} inheritLabel={`${followLabel} · ${label(inherited)}`} />
      ) : (
        <div className="mc-purpose-follow">
          <PurposeChip purpose={inherited} showChat />
          <span className="mc-purpose-follow-text">{followLabel}</span>
          <button type="button" className="btn small outline" onClick={() => setOpen(true)}>{t("modelConfig.purposeUi.setOwnPurpose")}</button>
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Radio group of purposes. `inheritLabel` adds a leading "inherit" option
 * (value ""), used by overrides where no `kind:` means the catalog's own.
 * Arrow keys move the selection, as in any radio group.
 */
export function PurposeSeg({
  value,
  onChange,
  inheritLabel,
  purposes = MODEL_PURPOSES,
  ariaLabel,
  disabled,
}: {
  value: SegValue;
  onChange: (next: SegValue) => void;
  inheritLabel?: string;
  purposes?: readonly ModelPurpose[];
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const label = usePurposeLabel();
  const options: SegValue[] = inheritLabel === undefined ? [...purposes] : ["", ...purposes];
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const onKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next]!);
    refs.current[next]?.focus();
  };
  return (
    <div className="mc-purpose-seg" role="radiogroup" aria-label={ariaLabel ?? t("modelConfig.purposeUi.label")}>
      {options.map((option, index) => {
        const on = option === value;
        return (
          <button
            key={option || "inherit"}
            ref={node => { refs.current[index] = node; }}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (!options.includes(value) && index === 0) ? 0 : -1}
            className={on ? "is-on" : undefined}
            data-purpose={option || "inherit"}
            disabled={disabled}
            onClick={() => onChange(option)}
            onKeyDown={event => onKey(event, index)}
          >
            {option ? <Icon name={PURPOSE_ICON[option]} extra="sm" /> : <Icon name="link" extra="sm" />}
            <span>{option ? label(option) : inheritLabel}</span>
          </button>
        );
      })}
    </div>
  );
}
