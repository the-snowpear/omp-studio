import { useState } from "react";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { AppSelect } from "../AppSelect";
import { useAgentModelInspection, type AgentModelSource, type AgentModelState } from "./useAgentModelInspection";
import "./agentModelDetails.css";

/** Reads the agent's models once the fold is opened. */
export function AgentModelDetails(source: AgentModelSource) {
  const [open, setOpen] = useState(false);
  return <AgentModelFold inspection={useAgentModelInspection(source, open)} open={open} onOpen={setOpen} />;
}

/** The fold on its own, for a view that already holds the agent's reading. */
export function AgentModelFold({ inspection, open, onOpen }: {
  inspection: AgentModelState;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { enabled, data, failure, changing, change, refresh } = inspection;
  const error = failure && hostErrorMessage(failure.cause, failure.action === "change"
    ? (zh ? "模型切换失败" : "Could not change the agent model")
    : (zh ? "代理模型详情读取失败" : "Cannot read agent model details"));
  return (
    <details
      className="hub-dossier-fold agent-model-details"
      open={open}
      onToggle={(event) => onOpen(event.currentTarget.open)}
    >
      <summary data-marker="none">
        <Icon name="cpu" extra="sm" />
        <span>
          {zh ? "模型与思考" : "Models and thinking"}
          {preview && marks ? (zh ? " · 演示" : " · Demo") : ""}
        </span>
        <Icon name="chevron-r" extra="sm" />
      </summary>
      <div className="hub-dossier-fold-body">
      {!enabled ? (
        <p className="tiny muted">
          {zh
            ? "此 Runtime 尚未提供代理模型详情。"
            : "This Runtime does not provide agent model details."}
        </p>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {open && enabled && !data && !error ? (
        <p role="status">{zh ? "读取中…" : "Loading…"}</p>
      ) : null}
      {data ? (
        <>
          <div className="amd-tags">
          <span className="chip gray xs">
            {data.source === "live"
              ? zh
                ? "原生实时状态"
                : "Native live state"
              : data.source === "saved"
                ? zh
                  ? "已保存配置"
                  : "Saved configuration"
                : zh
                  ? "初始化中"
                  : "Starting"}
          </span>
          {data.usingFallback ? (
            <span className="chip amber xs">
              {zh ? "正在使用备用模型" : "Using a fallback model"}
            </span>
          ) : null}
          </div>
          <dl>
            <div>
              <dt>{zh ? "配置模型" : "Selected model"}</dt>
              <dd>{data.selectedModel ?? "—"}</dd>
            </div>
            <div>
              <dt>{zh ? "实际使用" : "Serving model"}</dt>
              <dd>{data.servingModel ?? (zh ? "尚未提供" : "Not reported")}</dd>
            </div>
            <div>
              <dt>{zh ? "配置思考档位" : "Configured thinking"}</dt>
              <dd>{data.configuredThinking ?? "—"}</dd>
            </div>
            <div>
              <dt>{zh ? "实际思考档位" : "Effective thinking"}</dt>
              <dd>
                {data.effectiveThinking ?? (zh ? "尚未提供" : "Not reported")}
              </dd>
            </div>
          </dl>
          {data.controllable ? <section className="amd-controls" aria-label={zh ? "实时切换" : "Live switch"} aria-busy={changing}>
            <header className="amd-controls-head">
              <span className="amd-controls-title"><Icon name="sliders" extra="sm" />{zh ? "实时切换" : "Live switch"}</span>
              {changing ? <span className="amd-controls-state" role="status"><i className="amd-spinner" aria-hidden />{zh ? "正在应用…" : "Applying…"}</span> : null}
            </header>
            <div className="amd-controls-fields">
              <label className="amd-field amd-field-model"><span>{zh ? "切换模型" : "Change model"}</span><AppSelect value={data.selectedModel ?? ""}
                disabled={changing || !data.models?.length} onChange={event => void change("agent.model.set", event.target.value)}>
                {data.selectedModel && !data.models?.some(row => row.selector === data.selectedModel) ? <option value={data.selectedModel}>{data.selectedModel}</option> : null}
                {data.models?.map(model => <option key={model.selector} value={model.selector}>{model.name} · {model.selector}</option>)}
              </AppSelect></label>
              {data.thinkingLevels?.length ? <label className="amd-field"><span>{zh ? "思考档位" : "Thinking effort"}</span><AppSelect value={data.configuredThinking ?? data.effectiveThinking ?? "auto"}
                disabled={changing} onChange={event => void change("agent.effort.set", event.target.value)}>
                {data.thinkingLevels.map(level => <option key={level} value={level}>{level === "auto" ? zh ? "自动" : "Auto" : level === "off" ? zh ? "关闭" : "Off" : level}</option>)}
              </AppSelect></label> : null}
            </div>
            <p className="amd-controls-hint"><Icon name="info" extra="sm" />{zh ? "立即用于此代理后续请求，保留当前任务。" : "Applies to this agent’s next request while keeping its task."}</p>
          </section> : null}
          <b className="amd-chain-title">{zh ? "原生候选链" : "Native candidate chain"}</b>
          {data.candidates ? (
            <ol>
              {data.candidates.map((model, index) => (
                <li key={index}>{model}</li>
              ))}
            </ol>
          ) : (
            <p className="tiny muted">
              {zh
                ? "原生会话尚未记录候选链。"
                : "The native session has not recorded a candidate chain."}
            </p>
          )}
          {data.candidatesTruncated ? (
            <p className="tiny muted">
              {zh
                ? "候选链较长，只显示前 16 项。"
                : "Showing the first 16 candidates."}
            </p>
          ) : null}
        </>
      ) : null}
      <button
        className="btn small ghost amd-refresh"
        type="button"
        disabled={!enabled}
        onClick={refresh}
      >
        <Icon name="refresh" extra="sm" />
        {zh ? "刷新模型详情" : "Refresh model details"}
      </button>
      </div>
    </details>
  );
}
