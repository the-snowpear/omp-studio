import { useId } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";

type ImageBudget = number | "off";

export function ImageBudgetField({ value, draft, busy, onChange, onSave }: {
  value: ImageBudget | undefined;
  draft: string | null;
  busy: boolean;
  onChange: (draft: string | null) => void;
  onSave: (value: ImageBudget | null) => void;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  const saved = String(value ?? "");
  const text = (draft ?? saved).trim();
  const limit = text === "" ? null : text === "off" ? "off" : Number(text);
  const invalid = typeof limit === "number" && (!/^[1-9]\d*$/.test(text) || !Number.isSafeInteger(limit));
  return <form className="mc-image-budget" onSubmit={event => {
    event.preventDefault();
    if (!busy && !invalid && draft !== null) onSave(limit);
  }}>
    <Icon name="image" />
    <div>
      <label htmlFor={id}>{zh ? "每次请求的默认图片上限" : "Default image limit per request"}</label>
      <div id={`${id}-hint`} className="muted small">
        {zh ? "模型和目录均未指定上限时生效。输入 off 禁用，留空恢复默认值。" : "Applies when the model and catalog set no limit. Enter off to disable or clear to reset."}
      </div>
      {invalid ? <div role="alert">{zh ? "请输入正整数、off 或留空。" : "Enter a positive integer, off, or leave blank."}</div> : null}
    </div>
    <input id={id} className="input mono" placeholder={zh ? "默认" : "Default"} value={draft ?? saved} disabled={busy}
      aria-describedby={`${id}-hint`} aria-invalid={invalid} onChange={event => onChange(event.target.value === saved ? null : event.target.value)} />
    <button className="btn small outline" type="submit" disabled={busy || invalid || draft === null}>{t("common.save")}</button>
  </form>;
}
