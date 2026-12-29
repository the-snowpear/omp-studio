import { useEffect, useState } from "react";
import type { SettingsRegistryItem, SettingsRegistryValue, TextToolModelAction } from "@omp-studio/studio-protocol";
import { textToolStatus } from "../../composer/commandStatus";
import { textToolsConfirmCopy } from "../../composer/textTools";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { localizeRegistryItem } from "./localeOverrides";
import { RowNote } from "./rowParts";

export function TextToolConfirmBanner({ action, model, disabled, onConfirm, onCancel }: {
  action: "on" | "reset";
  model?: string | undefined;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const copy = textToolsConfirmCopy(action, zh, model);
  const title = action === "reset"
    ? (zh ? "确认恢复继承" : "Confirm reset to inherited")
    : (zh ? "高风险权限确认" : "High-risk permission confirmation");
  const confirmLabel = action === "reset"
    ? (zh ? "确认恢复继承" : "Confirm reset")
    : (zh ? "确认长期允许" : "Confirm always allow");

  return (
    <div
      className="rs-review-confirm"
      role="alertdialog"
      aria-label={title}
      onKeyDown={event => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="rs-review-confirm-head">
        <span className="rs-review-icon" data-tone="danger">
          <Icon name="alert" extra="sm" />
        </span>
        <div>
          <strong>{copy.question}</strong>
          <p>{copy.warning}</p>
        </div>
      </div>
      <div className="rs-review-actions">
        <button type="button" className="btn small outline" autoFocus disabled={disabled} onClick={onCancel}>
          {zh ? "取消" : "Cancel"}
        </button>
        <button type="button" className="btn small danger solid" disabled={disabled} onClick={onConfirm}>
          <Icon name="shield-key" extra="xs" />
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function TextToolPermission({ item, disabled, blockedReason, change }: {
  item: SettingsRegistryItem;
  disabled: boolean;
  blockedReason: string | undefined;
  change: (action: TextToolModelAction) => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const model = item.textToolModel;
  const [pending, setPending] = useState<"on" | "reset" | null>(null);
  const blocked = disabled || !!blockedReason;

  useEffect(() => {
    setPending(null);
  }, [model?.key, blocked]);

  const lock = blockedReason ? <RowNote icon="lock">{blockedReason}</RowNote> : null;
  if (!model) return lock ?? <RowNote icon="info">{model === null
    ? zh ? "请先选择模型。" : "Select a model first."
    : zh ? "此 Runtime 不支持按模型授权。" : "This Runtime does not support per-model permissions."}</RowNote>;

  const apply = (action: "on" | "off" | "reset") => {
    if (action === "off") {
      setPending(null);
      change({ model: model.key, action });
      return;
    }
    setPending(action);
  };

  const allowTip = model.nativeOnly
    ? (zh ? "此模型支持原生工具调用，不需要文本恢复。" : "This model supports native tool calls and does not need text recovery.")
    : model.override === true
      ? (zh ? "已为此模型开启长期允许。" : "Already always allowed for this model.")
      : undefined;
  const revokeTip = model.override === false
    ? (zh ? "已为此模型设置始终拒绝。" : "Already set to always block for this model.")
    : undefined;
  const resetTip = model.override === null && !model.madeNativeCall
    ? (zh ? "当前已继承全局设置。" : "Already inheriting the global setting.")
    : undefined;

  return (
    <div className={`rs-review is-text-tools${model.enabled ? " is-danger" : ""}`} role="group" aria-label={zh ? "当前模型的文本调用权限" : "Text calls for the current model"}>
      <div className="rs-review-head">
        <span className="rs-review-icon" data-tone={model.enabled ? "danger" : "neutral"}>
          <Icon name="shield-key" extra="sm" />
        </span>
        <code className="rs-review-model">{model.key}</code>
        <span className={`chip xs ${model.enabled ? "red" : "gray"}`}>{textToolStatus(model, zh)}</span>
      </div>
      {lock}
      {model.nativeOnly && !blockedReason && (
        <RowNote tone="info" icon="check">
          {zh ? "此模型已使用原生工具调用，无需开启文本恢复。" : "This model uses native tool calls and does not need text recovery."}
        </RowNote>
      )}
      <div className="rs-review-actions">
        <button
          type="button"
          className="btn small outline"
          disabled={blocked || model.override === false}
          data-tip={revokeTip}
          onClick={() => apply("off")}
        >
          {model.enabled ? zh ? "撤销此模型的授权" : "Revoke for this model" : zh ? "始终拒绝" : "Always block"}
        </button>
        <button
          type="button"
          className="btn small outline"
          disabled={blocked || (model.override === null && !model.madeNativeCall)}
          data-tip={resetTip}
          onClick={() => apply("reset")}
        >
          {zh ? "恢复继承" : "Reset to inherited"}
        </button>
        <button
          type="button"
          className="btn small danger"
          disabled={blocked || model.nativeOnly || model.override === true}
          data-tip={allowTip}
          onClick={() => apply("on")}
        >
          {zh ? "为此模型长期允许" : "Always allow for this model"}
        </button>
      </div>
      {pending && (
        <TextToolConfirmBanner
          action={pending}
          model={model.key}
          disabled={blocked}
          onCancel={() => setPending(null)}
          onConfirm={() => {
            const action = pending;
            setPending(null);
            change({ model: model.key, action });
          }}
        />
      )}
    </div>
  );
}

export function DefaultChangeChooser({ item, disabled, canClear, choose }: {
  item: SettingsRegistryItem;
  disabled: boolean;
  canClear: boolean;
  choose: (keep: boolean) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const change = item.defaultChange!;
  const { options } = localizeRegistryItem(item, resolvedLanguage);
  const format = (value: SettingsRegistryValue) => options?.[String(value)]?.[zh ? 0 : 1] ?? JSON.stringify(value);
  const copy = zh && item.id === "steeringTarget" ? {
    about: "任务运行时，按 Enter 发送的消息交给谁？",
    before: "先由旁路会话回答，仅将指令转交当前任务。",
    now: "将消息直接发送给当前任务。", why: "无需等待旁路回复，也不产生额外请求。",
  } : change;
  const title = zh ? "默认值已变更" : "Default changed";
  return (
    <div className="rs-review is-default-change" role="group" aria-label={title}>
      <div className="rs-review-head">
        <span className="rs-review-icon" data-tone="warn">
          <Icon name="sparkles" extra="sm" />
        </span>
        <strong>{title}</strong>
        <span className="chip amber xs">{zh ? "需要确认" : "Review"}</span>
      </div>
      <p className="rs-review-lead">{copy.about}</p>
      <div className="rs-review-options">
        <div className="rs-review-opt">
          <b>{zh ? "当前设置" : "Current"} · {format(change.current)}</b>
          <span>{copy.before}</span>
        </div>
        <span className="rs-review-arrow" aria-hidden="true">
          <Icon name="arrow-r" extra="sm" />
        </span>
        <div className="rs-review-opt is-next">
          <b>{zh ? "新默认值" : "New default"} · {format(change.next)}</b>
          <span>{copy.now} {copy.why}</span>
        </div>
      </div>
      <p className="rs-review-hint">
        <Icon name="info" extra="xs" />
        <span>{zh ? "采用新默认值会移除这项用户配置。" : "Using the new default removes this setting from your user configuration."}</span>
      </p>
      <div className="rs-review-actions">
        <button type="button" className="btn small outline" disabled={disabled} onClick={() => choose(true)}>
          {zh ? "保留当前设置" : "Keep current setting"}
        </button>
        <button type="button" className="btn small primary" disabled={disabled || !canClear} onClick={() => choose(false)}>
          <Icon name="check" extra="xs" />
          {zh ? "采用新默认值" : "Use new default"}
        </button>
      </div>
    </div>
  );
}
