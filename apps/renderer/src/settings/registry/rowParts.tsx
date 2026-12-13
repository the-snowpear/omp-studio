/**
 * Shared pieces of the runtime setting rows (registry, feature and legacy
 * runtime rows): the copyable config key, a compact input that applies inline,
 * and a value editor that folds out under the row for list / JSON values.
 *
 * These only change how a value is presented and edited; every save still goes
 * through the row's own callback, with the same arguments it always had.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Icon, type IconName } from "../../icons";

const COPIED_MS = 1600;

/** The config key, under the description: mono, quiet, copies on click. */
export function KeyChip({ id, zh }: { id: string; zh: boolean }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = () => {
    void navigator.clipboard?.writeText(id).then(() => {
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), COPIED_MS);
    }, () => {});
  };
  return <button type="button" className={`rs-key${copied ? " is-copied" : ""}`} onClick={copy}
    data-tip={copied ? (zh ? "已复制" : "Copied") : (zh ? "复制配置键" : "Copy config key")}
    aria-label={`${zh ? "复制配置键" : "Copy config key"} ${id}`}>
    <code>{id}</code>
    <span className="rs-key-icon" aria-hidden="true"><Icon name={copied ? "check" : "copy"} /></span>
  </button>;
}

/** A short status line under the row: effective value, restart, read-only. */
export function RowNote({ tone = "neutral", icon, children, role }: { tone?: "neutral" | "info" | "warn" | "danger" | "accent"; icon?: IconName; children: ReactNode; role?: "alert" | "note" | undefined }) {
  return <span className="rs-note" data-tone={tone} role={role}>
    {icon ? <Icon name={icon} /> : <i aria-hidden="true" />}
    <span>{children}</span>
  </span>;
}

/**
 * A text / number input with its apply button inside the field. The button
 * appears only while the draft differs from the saved value; Enter applies and
 * Escape reverts. The wrapper keeps the `feature-number` class the rows have
 * always used.
 */
export function InlineApplyInput({ label, value, onChange, dirty, canApply, onApply, onRevert, applyLabel, disabled, type = "text", min, max, step, placeholder, secret, invalid }: {
  label: string; value: string; onChange(next: string): void; dirty: boolean; canApply: boolean;
  onApply(): void; onRevert(): void; applyLabel: string; disabled?: boolean | undefined;
  type?: "text" | "number"; min?: number | undefined; max?: number | undefined; step?: number | undefined;
  placeholder?: string | undefined; secret?: boolean | undefined; invalid?: boolean | undefined;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && dirty && canApply && !disabled) { event.preventDefault(); onApply(); }
    else if (event.key === "Escape" && dirty) { event.preventDefault(); onRevert(); }
  };
  return <div className="feature-number rs-inline" data-dirty={dirty || undefined}>
    <input className={`input${type === "number" ? " is-number" : ""}`} aria-label={label} disabled={disabled}
      type={secret ? "password" : type} {...(secret ? { autoComplete: "new-password" } : {})}
      min={min} max={max} step={step} placeholder={placeholder} value={value} aria-invalid={invalid || undefined}
      onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} />
    <button type="button" className="btn small primary rs-inline-apply" tabIndex={dirty ? 0 : -1}
      disabled={disabled || !canApply} onClick={onApply}>{applyLabel}</button>
  </div>;
}

/** Summary of a list / JSON value for the closed editor's toggle. */
export function valueSummary(raw: string, kind: "lines" | "json", zh: boolean): { text: string; empty: boolean } {
  if (kind === "lines") {
    const lines = raw.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    return lines.length
      ? { text: lines.length === 1 ? lines[0]! : zh ? `${lines.length} 项` : `${lines.length} items`, empty: false }
      : { text: zh ? "未设置" : "Not set", empty: true };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.length
      ? { text: parsed.length === 1 && typeof parsed[0] !== "object" ? String(parsed[0]) : zh ? `${parsed.length} 项` : `${parsed.length} items`, empty: false }
      : { text: zh ? "空列表" : "Empty list", empty: true };
    if (parsed && typeof parsed === "object") {
      const count = Object.keys(parsed).length;
      return count ? { text: zh ? `${count} 个键` : `${count} ${count === 1 ? "key" : "keys"}`, empty: false } : { text: zh ? "空对象" : "Empty object", empty: true };
    }
    if (parsed === null || raw.trim() === "") return { text: zh ? "未设置" : "Not set", empty: true };
    return { text: String(parsed), empty: false };
  } catch {
    return { text: zh ? "JSON 待修正" : "Invalid JSON", empty: false };
  }
}

/**
 * The fold-out editor of a list / JSON row. `useFoldEditor` owns open/closed;
 * the toggle sits in the control column and the block spans the row below it.
 * A dirty draft or an error keeps the editor open, so a draft is never hidden.
 */
export function useFoldEditor(dirty: boolean, error: boolean) {
  const [open, setOpen] = useState(false);
  const id = useId();
  useEffect(() => { if (dirty || error) setOpen(true); }, [dirty, error]);
  return { open, id, toggle: () => setOpen(value => !value || dirty || error) };
}

export function FoldToggle({ fold, summary, zh, disabled }: { fold: ReturnType<typeof useFoldEditor>; summary: { text: string; empty: boolean }; zh: boolean; disabled?: boolean | undefined }) {
  return <button type="button" className="rs-fold-toggle" aria-expanded={fold.open} aria-controls={fold.id} onClick={fold.toggle} data-empty={summary.empty || undefined} data-disabled={disabled || undefined}>
    <span className="rs-fold-summary">{summary.text}</span>
    <span className="rs-fold-action">{fold.open ? (zh ? "收起" : "Close") : disabled ? (zh ? "查看" : "View") : (zh ? "编辑" : "Edit")}</span>
    <Icon name="chevron-d" extra="rs-fold-chevron" />
  </button>;
}

export function FoldEditor({ fold, label, value, onChange, dirty, onApply, onRevert, applyLabel, disabled, canApply = true, kind, error, placeholder, zh, hint }: {
  fold: ReturnType<typeof useFoldEditor>; label: string; value: string; onChange(next: string): void; dirty: boolean;
  onApply(): void; onRevert(): void; applyLabel: string; disabled?: boolean | undefined; canApply?: boolean | undefined;
  kind: "lines" | "json"; error?: string | undefined; placeholder?: string | undefined; zh: boolean; hint?: ReactNode;
}) {
  const lines = Math.min(14, Math.max(3, value.split("\n").length + 1));
  const draftInvalid = kind === "json" && dirty && !error && (() => { try { JSON.parse(value); return false; } catch { return true; } })();
  return <div className="rs-fold" id={fold.id} data-open={fold.open || undefined} inert={fold.open ? undefined : true}>
    <div className="rs-fold-inner">
      <div className="rs-editor" data-dirty={dirty || undefined} data-invalid={error ? true : undefined}>
        <textarea className="input mono" rows={lines} aria-label={label} value={value} disabled={disabled}
          placeholder={placeholder} spellCheck={false} aria-invalid={error ? true : undefined} onChange={event => onChange(event.target.value)} />
        <div className="rs-editor-bar">
          <span className="rs-editor-hint">
            {error ? <span className="rs-editor-error" role="alert"><Icon name="alert-c" />{error}</span>
              : draftInvalid ? <span className="rs-editor-dirty" data-tone="warn"><i aria-hidden="true" />{zh ? "JSON 尚未有效，应用前请修正" : "JSON is not valid yet; fix it before applying"}</span>
              : dirty ? <span className="rs-editor-dirty"><i aria-hidden="true" />{zh ? "有未应用的更改" : "Unapplied changes"}</span>
              : hint ?? (kind === "lines" ? (zh ? "每行一项" : "One entry per line") : (zh ? "JSON 格式" : "JSON"))}
          </span>
          <span className="rs-editor-actions">
            <button type="button" className="btn small ghost" tabIndex={dirty ? 0 : -1} disabled={disabled || !dirty} onClick={onRevert}>{zh ? "还原" : "Revert"}</button>
            <button type="button" className="btn small primary" tabIndex={dirty ? 0 : -1} disabled={disabled || !canApply} onClick={onApply}>{applyLabel}</button>
          </span>
        </div>
      </div>
    </div>
  </div>;
}
