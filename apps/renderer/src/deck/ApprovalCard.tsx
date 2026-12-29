import { QuestionText } from "./QuestionText";
import { useRef, useState, type ReactNode } from "react";

import { Icon, type IconName } from "../icons";
import { demoMark } from "./PromptHead";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ApprovalRisk, ApprovalView } from "./approvalContent";
import { useI18n } from "../i18n";
import { useInputPreferences } from "../composer/InputPreferences";
import { formatShortcut, isPrimaryModifier, SHORTCUTS } from "../keyboard/shortcuts";

const RISK_ICON: Record<ApprovalRisk, IconName> = { high: "alert", medium: "shield", low: "shield" };

export function ApprovalCard({
  view,
  demo,
  meta,
  disabled,
  submitError,
  onAllow,
  onAllowForModel,
  onAlways,
  onGrant,
  onDeny,
}: {
  view: ApprovalView;
  demo?: boolean;
  meta?: string;
  disabled?: boolean;
  submitError?: ReactNode;
  onAllow: () => void;
  onAllowForModel?: () => void;
  onAlways: () => void;
  /** Remember a Runtime-offered grant for this session (`always: false`) or across sessions. */
  onGrant?: (scope: "folder" | "target", always: boolean) => void;
  onDeny: () => void;
}) {
  const [rememberOpen, setRememberOpen] = useState(false);
  const rememberBtnRef = useRef<HTMLButtonElement | null>(null);
  const { marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n(); const zh = resolvedLanguage === "zh";
  const canSession = Boolean(view.configuration) || view.session !== undefined;
  const config = view.configuration;
  const textTools = view.textToolModel !== undefined;
  const strict = useInputPreferences()["tools.approvalKeys"] === "strict";
  const approveShortcut = formatShortcut(SHORTCUTS.followUp, "hint");
  const riskLabel = view.risk === "high" ? zh ? "高风险" : "High risk" : view.risk === "medium" ? zh ? "中风险" : "Medium risk" : zh ? "低风险" : "Low risk";
  return (
    <div className="approval-card is-native" data-risk={view.risk} onKeyDownCapture={event => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape" && rememberOpen) {
        event.preventDefault(); event.stopPropagation();
        setRememberOpen(false);
        rememberBtnRef.current?.focus();
        return;
      }
      if (textTools && event.key !== "Escape") {
        // A generic approval accelerator is not a click on the persistent grant.
        if (event.key === "Enter" && isPrimaryModifier(event)) { event.preventDefault(); event.stopPropagation(); }
        return;
      }
      if (!strict && !textTools) return;
      if (!["Enter", " ", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      if (disabled) return;
      if (event.key === "Enter" && isPrimaryModifier(event) && !event.shiftKey && !event.altKey) onAllow();
      if (event.key === "Escape") onDeny();
    }}>
      <div className="dk-top approval-head">
        <span className="approval-risk-icon" aria-hidden="true"><Icon name={config ? "sliders" : RISK_ICON[view.risk]} extra="sm" /></span>
        <span className="dk-title">{config ? zh ? "配置更改审批" : "Configuration approval" : zh ? "审批请求" : "Approval request"}</span>
        <span className="approval-risk"><i aria-hidden="true" />{riskLabel}</span>
        <span className="dk-head-end">
          {demoMark(demo, marks, zh)}
          {meta ? <span className="dk-agent">{meta}</span> : null}
        </span>
      </div>
      <div className="approval-body">
        {textTools ? <p className="dk-config-key"><code>{view.textToolModel}</code></p> : null}
        <QuestionText>{view.title}</QuestionText>
        {view.command ? (
          <div className="codeblock dk-cmd"><span className="dk-prompt" aria-hidden="true">$</span><div className="c-cmd">{view.command}</div></div>
        ) : null}
        {!config && (view.path || view.scope) ? <div className="approval-facts">
          {view.path ? <span className="approval-fact is-path"><Icon name="file-code" extra="xs" /><code>{view.path}</code>{view.language ? <em>{view.language}</em> : null}</span> : null}
          {view.scope ? <span className="approval-fact"><Icon name="folder" extra="xs" />{zh ? "范围" : "Scope"}<b>{view.scope}</b></span> : null}
        </div> : null}
        {config ? <div className="dk-config-change">
          {view.path ? <p className="dk-config-key"><code>{view.path}</code></p> : null}
          <div className="dk-config-diff">
            <div className="dk-config-side is-before"><strong>{zh ? "当前值" : "Current"}</strong><pre className="dk-extra">{config.previous}</pre></div>
            <span className="dk-config-arrow" aria-hidden="true"><Icon name="arrow-r" extra="sm" /></span>
            <div className="dk-config-side is-after"><strong>{zh ? "更改为" : "Proposed"}</strong><pre className="dk-extra">{config.value}</pre></div>
          </div>
          <div className="approval-facts">
            <span className="approval-fact"><Icon name={config.save ? "globe" : "clock"} extra="xs" />{config.save ? zh ? "保存到全局配置" : "Save to global configuration" : zh ? "仅当前会话" : "Current session only"}</span>
            {config.expiresAt ? <span className="approval-fact"><Icon name="clock" extra="xs" />{zh ? "审批到期" : "Expires"}<b>{new Date(config.expiresAt).toLocaleTimeString(zh ? "zh-CN" : "en-US")}</b></span> : null}
          </div>
          {config.shadowedBy ? <p className="approval-note is-warn"><Icon name="alert-c" extra="xs" /><span>{zh ? "生效值仍由此来源覆盖：" : "Effective value remains overridden by "}{config.shadowedBy}</span></p> : null}
        </div> : null}
        {view.extra ? <pre className="dk-extra">{view.extra}</pre> : null}
        {view.reason ? <div className="dk-reason"><span className="dk-reason-label">{zh ? "原因" : "Reason"}</span><span>{view.reason}</span></div> : null}
        {view.restriction ? <p className="approval-note is-lock"><Icon name="lock" extra="xs" /><span>{zh ? "受限目录：每次操作都需批准，不能记住或为本会话放行。" : "Restricted folder: each action needs approval; grants cannot cover it."}</span></p> : null}
      </div>
      {submitError}
      {textTools ? <div className="dk-actions approval-actions">
        <button type="button" className="btn primary" disabled={disabled} onClick={onDeny}>{zh ? "保持关闭（推荐）" : "Keep off (recommended)"}</button>
        <button type="button" className="btn danger" disabled={disabled || !view.textToolModel || !onAllowForModel} onClick={onAllowForModel}><Icon name="alert" extra="xs" />{zh ? "为此模型长期允许" : "Always allow for this model"}</button>
      </div> : <div className="dk-actions approval-actions">
        {config ? null : (
          <p className="dk-steer-hint"><Icon name="steering" extra="xs" /><span>{strict
            ? (zh ? `点击或按 ${approveShortcut} 批准，Esc 拒绝。普通 Enter 保留草稿。` : `Click or press ${approveShortcut} to approve, Esc to deny. Enter keeps the draft.`)
            : (zh ? "此时在输入框发送消息，会拒绝这次调用并把消息转交给 OMP。" : "Sending a message now denies this call and steers the turn.")}</span></p>
        )}
        <button type="button" className="btn danger" disabled={disabled} onClick={onDeny}><Icon name="x" extra="xs" />{zh ? "拒绝" : "Deny"}</button>
        {view.grants && onGrant ? (
          <span className="approval-remember">
            <button
              ref={rememberBtnRef}
              type="button"
              className="btn outline"
              disabled={disabled}
              aria-haspopup="menu"
              aria-expanded={rememberOpen}
              onClick={() => setRememberOpen((open) => !open)}
            >
              {zh ? "记住…" : "Remember…"}
            </button>
            {rememberOpen ? (
              <div className="approval-menu approval-remember-menu" role="menu">
                {view.grants.flatMap((grant) => [
                  <button
                    type="button"
                    role="menuitem"
                    key={`${grant.scope}:session`}
                    className="approval-menu-item"
                    onClick={() => { setRememberOpen(false); onGrant(grant.scope, false); }}
                  >
                    <span className="am-label">{grant.label}</span>
                    <span className="am-desc">{zh ? "仅本会话" : "This session"}</span>
                  </button>,
                  <button
                    type="button"
                    role="menuitem"
                    key={`${grant.scope}:always`}
                    className="approval-menu-item"
                    onClick={() => { setRememberOpen(false); onGrant(grant.scope, true); }}
                  >
                    <span className="am-label">{grant.alwaysLabel}</span>
                    <span className="am-desc">{zh ? "跨会话记住" : "Across sessions"}</span>
                  </button>,
                ])}
              </div>
            ) : null}
          </span>
        ) : view.restriction ? null : (
          <button
            type="button"
            className="btn outline"
            disabled={disabled || !canSession}
            data-tip={canSession ? view.session : zh ? "此审批仅支持单次允许" : "This approval supports one-time permission only"}
            onClick={onAlways}
          >
            {zh ? "本会话允许" : "Allow for session"}
          </button>
        )}
        <button type="button" className="btn primary" disabled={disabled} onClick={onAllow}><Icon name="check" extra="xs" />{zh ? "允许一次" : "Allow once"}</button>
      </div>}
    </div>
  );
}
