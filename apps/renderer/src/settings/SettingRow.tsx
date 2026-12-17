/**
 * 设置页共享行组件：来源徽标、分节标题和受控开关。
 * 缺少运行能力时同时提供可见原因，供鼠标和键盘用户阅读。
 */

import type { ReactNode } from "react";
import { useI18n } from "../i18n";

export type SettingSource = "env" | "overlay" | "default" | "user" | "project" | "runtime" | "unavailable";

export function settingSourceBadge(source?: SettingSource | "global"): SettingSource {
  return source === "global" ? "user" : source ?? "unavailable";
}

export function SourceBadge({ source, reason }: { source: SettingSource; reason?: string | undefined }) {
  const { t } = useI18n();
  const label = t(`settings.sources.${source}`);
  return (
    <span
      className={`src-badge${source === "unavailable" ? " is-unavailable" : ""}`}
      data-source={source}
      data-tip={source === "unavailable" ? (reason ?? `（${t("common.notImplemented")}）`) : undefined}
    >
      {label}
    </span>
  );
}

export function SettingSection({ title, desc, children }: { title: string; desc?: string; children: ReactNode }) {
  return (
    <section className="set-section">
      <h4>{title}</h4>
      {desc ? <p className="set-section-desc">{desc}</p> : null}
      {children}
    </section>
  );
}

export function SettingRow({
  label,
  desc,
  source = "user",
  reason,
  wide,
  className,
  meta,
  notes,
  extra,
  children,
}: {
  label: string;
  desc?: string;
  source?: SettingSource | null;
  reason?: string;
  /** Control takes its own full-width line under the label (editors, tables). */
  wide?: boolean;
  /** Extra row classes; the runtime rows use `rs-row` for their grid layout. */
  className?: string | undefined;
  /** Under the description, after the control in DOM order (key chip, override actions). */
  meta?: ReactNode;
  /** Full-width status line (effective value, restart, read-only). */
  notes?: ReactNode;
  /** Full-width region at the bottom of the row (a folding editor). */
  extra?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className={`set-row${wide ? " is-wide" : ""}${source === "unavailable" ? " is-unavailable" : ""}${className ? ` ${className}` : ""}`} data-setting-label={label} data-tip={source === "unavailable" ? (reason ?? `（${t("common.notImplemented")}）`) : undefined}>
      <div className="sr-info">
        <div className="sr-label">
          {label} {source ? <SourceBadge source={source} reason={reason} /> : null}
        </div>
        {desc ? <div className="sr-desc">{desc}</div> : null}
        {source === "unavailable" && reason ? <div className="sr-desc" role="note">{reason}</div> : null}
      </div>
      <div className="sr-control">{children}</div>
      {meta ? <div className="sr-meta">{meta}</div> : null}
      {notes ? <div className="sr-notes">{notes}</div> : null}
      {extra ? <div className="sr-extra">{extra}</div> : null}
    </div>
  );
}

/** 受控开关；沿用全局 `.switch` 样式，禁用态由 CSS 淡化。 */
export function Switch({
  checked,
  onChange,
  disabled,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`switch${checked ? " on" : ""}`}
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    />
  );
}

/**
 * 数值滑杆：拖动只回调 `onChange`（供本地草稿 / 预览卡实时重绘），松手、
 * 键盘调整或失焦时才回调 `onCommit` 写回设置。这样一次手势只写一次存储，
 * 也不会每帧重渲染整棵工作台。
 */
export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  onCommit,
  label,
  display,
  disabled,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (next: number) => void;
  onCommit?: () => void;
  label: string;
  display?: string;
  disabled?: boolean;
}) {
  const commit = (): void => onCommit?.();
  return (
    <div className="set-slider">
      <input
        type="range"
        className="slider"
        aria-label={label}
        aria-valuetext={display}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(Number(event.target.value))}
        onPointerUp={commit}
        onBlur={commit}
        onKeyUp={(event) => {
          if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) commit();
        }}
      />
      <span className="slider-value">{display ?? String(value)}</span>
    </div>
  );
}

