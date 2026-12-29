import { agentModelTitle } from "../agentModelLabel";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AvailableModelRecord, ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { hostErrorMessage, HostReceiptTimeout, waitReceipt } from "../../hostError";
import { useI18n } from "../../i18n";
import { Icon, type IconName } from "../../icons";
import { ProviderGlyph } from "../../models/modelPresentation";
import { createPreviewModelConfig } from "../../preview/modelConfigFixtures";
import { usePreviewMode } from "../../preview/PreviewContext";
import { missingCap } from "./capabilities";
import { HubSigil, HubStatusPill } from "./HubDossier";
import { matchesHubAgent } from "./projection";
import type { HubAgent } from "./types";
import "./hubControls.css";

const commands = { steer: "agent.send", stop: "agent.stop", model: "agent.model.set", kill: "agent.kill" } as const;
type Action = keyof typeof commands;
const ACTION_ICONS: Record<Action, IconName> = {
  steer: "steering",
  stop: "pause",
  model: "cpu",
  kill: "stop",
};
const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
const SPEEDS = ["fast"] as const;
type Target = Pick<HubAgent, "id" | "generation" | "name">;
type Outcome = { status: "pending" | "completed" | "failed" | "unknown" | "skipped"; message?: string };
type Props = {
  roster: readonly HubAgent[];
  client: StudioClient | undefined;
  sessionId: string | undefined;
  runtimeScope: string;
  capabilities: ClientBootstrap["capabilityManifest"] | undefined;
  online: boolean;
  viewingLive: boolean;
  initial: { target: Target; action: "stop" | "kill" } | undefined;
  onClose: () => void;
};

export function activeHubAgent(agent: HubAgent) {
  return !agent.peer && !agent.readOnly && agent.kind !== "main" && agent.kind !== "advisor" &&
    (agent.rawStatus === "running" || (agent.queued === true && agent.rawStatus === "idle"));
}

function unavailable(agent: HubAgent | undefined, target: Target, action: Action, single: boolean, zh: boolean) {
  if (!agent || agent.generation !== target.generation)
    return zh ? "运行代次已变更，请重新选择" : "Generation changed. Select again.";
  if (!(single && action === "kill") && !activeHubAgent(agent))
    return zh ? "不再运行或排队" : "No longer running or queued";
  if (agent.readOnly || agent.peer || agent.kind === "main" || agent.kind === "advisor" || agent.status === "aborted" || agent.status === "released")
    return zh ? "只读或已结束" : "Read-only or ended";
  if (agent.source === "extension") {
    if (action === "kill" && agent.capabilities?.canKill) return;
    if (action === "steer" && agent.capabilities?.canSteer) return;
    return zh ? "扩展代理不支持此操作" : "Unsupported by this extension agent";
  }
  if (action !== "kill" && !agent.hasLiveSession) return zh ? "暂无活动会话" : "No live session";
  if (action === "model" && !agent.canSwitchModel)
    return zh ? "此代理不支持按代次换模型" : "No generation-safe model control";
}

/** Capture the identity shown at selection, never the replacement with the same name. */
function targetOf({ id, name, generation }: HubAgent): Target { return { id, name, generation }; }

function parseSelectorParts(raw: string): { base: string; effort?: string; speed?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { base: "" };
  let base = trimmed;
  let speed: string | undefined;
  let effort: string | undefined;
  const speedSet = new Set(["std", "fast", "ultrafast", "slow"]);
  const effortSet = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  const last = base.lastIndexOf(":");
  if (last > 0) {
    const tail = base.slice(last + 1);
    if (speedSet.has(tail)) {
      speed = tail;
      base = base.slice(0, last);
    }
  }
  const prev = base.lastIndexOf(":");
  if (prev > 0) {
    const tail = base.slice(prev + 1);
    if (effortSet.has(tail)) {
      effort = tail;
      base = base.slice(0, prev);
    }
  }
  return { base, ...(effort ? { effort } : {}), ...(speed ? { speed } : {}) };
}

function formatSelectorParts(base: string, effort?: string, speed?: string): string {
  if (!base) return "";
  return [base, effort, speed].filter(Boolean).join(":");
}

function outcomeIcon(status: Outcome["status"]): IconName {
  if (status === "completed") return "check";
  if (status === "failed") return "alert-c";
  if (status === "unknown") return "alert";
  if (status === "pending") return "clock";
  return "x";
}

export function HubAgentControls(props: Props) {
  const { roster, initial, capabilities, client, sessionId, online, viewingLive, onClose } = props;
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const idPrefix = useId();
  const [action, setAction] = useState<Action>(initial?.action ?? "steer");
  const [targets, setTargets] = useState<Target[]>(initial ? [initial.target] : []);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const [model, setModel] = useState("");
  const [modelFilter, setModelFilter] = useState("");
  const [liveModels, setLiveModels] = useState<readonly AvailableModelRecord[] | null>(null);
  const [outcomes, setOutcomes] = useState<Map<string, Outcome>>();
  const [busy, setBusy] = useState(false);
  const done = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (outcomes && !busy) done.current?.focus();
  }, [outcomes, busy]);
  const panel = useRef<HTMLDivElement>(null);
  const locked = useRef(false);
  const current = useRef<Props | null>(props);
  useLayoutEffect(() => {
    current.current = props;
    return () => { current.current = null; };
  }, [props]);
  useLayoutEffect(() => {
    const previous = document.activeElement;
    panel.current?.querySelector<HTMLElement>("input, textarea, .modal-foot button")?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, []);

  useEffect(() => {
    if (preview || action !== "model" || !client || !online || liveModels !== null) return;
    let active = true;
    void client.query("models.get", {}).then((data) => {
      if (!active) return;
      setLiveModels((data?.availableModels ?? []).filter(item => !item.kind || item.kind === "chat"));
    }, () => {
      if (active) setLiveModels([]);
    });
    return () => { active = false; };
  }, [preview, action, client, online, liveModels]);

  const chatModels = useMemo(() => {
    if (preview) {
      return createPreviewModelConfig(zh).availableModels.filter(item => !item.kind || item.kind === "chat");
    }
    return liveModels ?? [];
  }, [preview, zh, liveModels]);

  const filteredModels = useMemo(() => {
    const needle = modelFilter.trim().toLowerCase();
    if (!needle) return chatModels;
    return chatModels.filter(item =>
      item.name.toLowerCase().includes(needle)
      || item.selector.toLowerCase().includes(needle)
      || item.provider.toLowerCase().includes(needle));
  }, [chatModels, modelFilter]);

  const selectorParts = useMemo(() => parseSelectorParts(model), [model]);

  const labels = zh
    ? { steer: "引导", stop: "停止当前轮", model: "切换模型", kill: "终止代理" }
    : { steer: "Steer", stop: "Stop turn", model: "Switch model", kill: "Kill agent" };
  const resultLabels = zh
    ? { pending: "等待回执", completed: "已完成", failed: "失败", unknown: "结果未知", skipped: "未执行" }
    : { pending: "Pending", completed: "Completed", failed: "Failed", unknown: "Outcome unknown", skipped: "Skipped" };
  const origin = useRef({ client, runtimeScope: props.runtimeScope });
  const changed = client !== origin.current.client || props.runtimeScope !== origin.current.runtimeScope;
  const blocked = preview ? undefined : changed ? (zh ? "运行环境已更换，请关闭后重新选择。" : "Runtime changed. Close and select again.")
    : !viewingLive ? (zh ? "历史会话只读" : "Historical sessions are read-only")
    : !client || !sessionId || !online ? (zh ? "未连接到活动会话" : "No live connection")
    : missingCap(capabilities, commands[action]) ? (zh ? "此 Runtime 不支持所选操作" : "This Runtime does not support the selected action") : undefined;
  const byId = new Map(roster.map(agent => [agent.id, agent]));
  const selected = new Set(targets.map(target => target.id));
  const candidates = roster.filter(agent => activeHubAgent(agent) && matchesHubAgent(agent, query));
  const rows = initial || outcomes ? targets : [
    ...candidates.map(agent => targets.find(target => target.id === agent.id) ?? targetOf(agent)),
    ...targets.filter(target => !candidates.some(agent => agent.id === target.id)),
  ];
  const reason = (target: Target) => unavailable(byId.get(target.id), target, action, !!initial, zh);
  const count = targets.filter(target => !reason(target)).length;
  const ready = count > 0 && !blocked && (action !== "steer" || message.trim()) && (action !== "model" || model.trim());
  const close = () => { if (!locked.current) onClose(); };

  async function submit() {
    if (!ready || outcomes || locked.current) return;
    locked.current = true;
    setBusy(true);
    const results = new Map<string, Outcome>();
    const record = (id: string, result: Outcome) => {
      results.set(id, result);
      setOutcomes(new Map(results));
    };
    for (const target of targets) {
      const latest = current.current;
      if (!latest) return; // The session, runtime epoch or preview mode changed.
      const agent = latest.roster.find(row => row.id === target.id);
      const stale = unavailable(agent, target, action, !!initial, zh);
      if (stale || (!preview && (!client || !sessionId || latest.client !== client || latest.runtimeScope !== origin.current.runtimeScope || !latest.online ||
          !latest.viewingLive || missingCap(latest.capabilities, commands[action])))) {
        record(target.id, { status: "skipped" });
        continue;
      }
      if (preview) { record(target.id, { status: "completed" }); continue; }
      record(target.id, { status: "pending" });
      const input = { agentId: target.id, expectedGeneration: target.generation };
      try {
        const handle = action === "steer" ? await client!.command("agent.send", { ...input, mode: "steer", text: message.trim() })
          : action === "model" ? await client!.command("agent.model.set", { ...input, sessionId: sessionId!, model: model.trim() })
          : action === "stop" ? await client!.command("agent.stop", input) : await client!.command("agent.kill", input);
        await waitReceipt(client!, handle.requestId);
        record(target.id, { status: "completed" });
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        const unknown = error instanceof HostReceiptTimeout || code === "OUTCOME_UNKNOWN" || code === "TRANSPORT_ERROR" || code === "UNAVAILABLE";
        record(target.id, { status: unknown ? "unknown" : "failed", message: hostErrorMessage(error, "") });
      }
    }
    locked.current = false;
    setBusy(false);
  }

  const title = initial ? labels[action] : zh ? "多选代理" : "Select agents";
  const outcomeList = outcomes ? Array.from(outcomes.values()) : [];
  const completedCount = outcomeList.filter(result => result.status === "completed").length;
  const hasFailed = outcomeList.some(result => result.status === "failed");
  const hasUnknown = outcomeList.some(result => result.status === "unknown");
  const hasSkipped = outcomeList.some(result => result.status === "skipped");
  const outcomeTone = hasFailed ? "danger" : (hasUnknown || hasSkipped) ? "warn" : "success";

  return <div className="modal-backdrop" onMouseDown={close}>
    <div ref={panel} className="modal hub-modal hub-controls" role="dialog" aria-modal="true" aria-label={title}
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        event.stopPropagation();
        if (event.key === "Escape") close();
        if (event.key !== "Tab") return;
        const focusable = panel.current?.querySelectorAll<HTMLElement>("button:enabled,input:enabled,textarea:enabled");
        if (!focusable?.length) return;
        const first = focusable[0]!, last = focusable[focusable.length - 1]!;
        if (event.shiftKey && event.target === first) { event.preventDefault(); last.focus(); }
        if (!event.shiftKey && event.target === last) { event.preventDefault(); first.focus(); }
      }}>
      <div className="modal-head">
        <span className="hub-control-title">
          <span className="hub-control-badge" data-danger={action === "kill" || undefined}>
            <Icon name={ACTION_ICONS[action]} extra="sm" />
          </span>
          <b>{title}{preview && marks ? (zh ? " · 演示" : " · Demo") : ""}</b>
        </span>
        <button type="button" className="icon-btn small" disabled={busy} aria-label={zh ? "关闭" : "Close"} onClick={close}><Icon name="x" /></button>
      </div>
      <div className="modal-body">
        {!initial && !outcomes && <>
          <div className="hub-control-seg" role="group" aria-label={zh ? "选择操作" : "Choose action"}>
            {(Object.keys(commands) as Action[]).map(key => (
              <button
                key={key}
                type="button"
                className="hub-control-seg-btn"
                aria-pressed={action === key}
                data-danger={key === "kill" || undefined}
                onClick={() => setAction(key)}
              >
                <Icon name={ACTION_ICONS[key]} extra="sm" />
                <span>{labels[key]}</span>
              </button>
            ))}
          </div>
          <div className="hub-control-bar">
            <div className="hub-control-search">
              <Icon name="search" extra="sm" />
              <input type="search" className="input" value={query} onChange={event => setQuery(event.target.value)}
                aria-label={zh ? "筛选运行中和排队的代理" : "Filter running and queued agents"} placeholder={zh ? "名称、任务摘要或模型" : "Name, task summary or model"} />
            </div>
            <span className="hub-control-count">{zh ? `已选 ${targets.length}/${candidates.length}` : `${targets.length}/${candidates.length} selected`}</span>
            <button type="button" className="btn small outline" disabled={!candidates.length} onClick={() => setTargets(candidates.map(targetOf))}>{zh ? "全选匹配项" : "Select matches"}</button>
            <button type="button" className="btn small ghost" disabled={!targets.length} onClick={() => setTargets([])}>{zh ? "清空" : "Clear"}</button>
          </div>
        </>}
        <div className="hub-control-list">
          {rows.map(target => {
            const agent = byId.get(target.id);
            const result = outcomes?.get(target.id);
            const why = reason(target);
            const same = Boolean(agent && agent.generation === target.generation);
            const activeModel = same && agent ? (agent.fallback ?? agent.resolvedModel) : undefined;
            return <label className="hub-control-row" key={target.id} data-selected={selected.has(target.id)} data-unavailable={(!outcomes && Boolean(why)) || undefined}>
              {!initial && !outcomes && <input type="checkbox" checked={selected.has(target.id)} aria-label={same && agent ? agent.name : target.name}
                onChange={event => setTargets(event.target.checked ? [...targets, target] : targets.filter(row => row.id !== target.id))} />}
              {same && agent
                ? <HubSigil agent={agent} size={28} />
                : <span className="hub-control-avatar-fallback" aria-hidden="true"><Icon name="bot" extra="sm" /></span>}
              <span className="hub-control-info">
                <span className="hub-control-meta">
                  <strong>{same && agent ? agent.name : target.name}</strong>
                  <code className="hub-control-id">{target.id} · g{target.generation}</code>
                  {activeModel && <span className="hub-control-model-tag" data-tip={agentModelTitle(agent, activeModel, zh)}>{activeModel}</span>}
                </span>
                {same && agent && agent.task && agent.task !== "—" && <small className="hub-control-task">{agent.task}</small>}
                {result?.message && <small className="hub-control-err">{result.message}</small>}
              </span>
              <span className="hub-control-state" data-result={result?.status}>
                {result ? (
                  <span className="hub-control-pill" data-result={result.status}>
                    <Icon name={outcomeIcon(result.status)} extra="xs" />
                    <span>{resultLabels[result.status]}</span>
                  </span>
                ) : why ? (
                  <span className="hub-control-why" data-tip={why}>
                    <Icon name="alert" extra="xs" />
                    <span>{why}</span>
                  </span>
                ) : same && agent ? (
                  <HubStatusPill agent={agent} zh={zh} />
                ) : null}
              </span>
            </label>;
          })}
          {!rows.length && (
            <div className="hub-control-empty">
              <Icon name="bot" extra="md" />
              <p>{zh ? "没有匹配的运行中或排队代理。" : "No matching running or queued agents."}</p>
            </div>
          )}
        </div>
        {!outcomes && action === "steer" && (
          <div className="hub-control-field">
            <label htmlFor={`${idPrefix}-steer`}>{zh ? "引导消息" : "Steering message"}</label>
            <textarea
              id={`${idPrefix}-steer`}
              className="input"
              rows={3}
              value={message}
              placeholder={zh ? "输入要实时注入的引导指令…" : "Enter a steering instruction for the selected runs…"}
              onChange={event => setMessage(event.target.value)}
            />
          </div>
        )}
        {!outcomes && action === "model" && (
          <div className="hub-control-field">
            <label htmlFor={`${idPrefix}-model`}>{zh ? "目标模型" : "Target model"}</label>
            <input
              id={`${idPrefix}-model`}
              className="input hub-control-mono"
              value={model}
              placeholder="provider/model:high:fast"
              onChange={event => setModel(event.target.value)}
            />
            <div className="hub-control-mods" aria-label={zh ? "思考深度与速度后缀" : "Thinking effort and speed suffixes"}>
              <span className="hub-control-mods-label">{zh ? "思考" : "Effort"}</span>
              {EFFORTS.map(level => {
                const active = selectorParts.effort === level;
                return (
                  <button
                    key={level}
                    type="button"
                    className="hub-control-mod"
                    aria-pressed={active}
                    disabled={!selectorParts.base}
                    onClick={() => setModel(formatSelectorParts(selectorParts.base, active ? undefined : level, selectorParts.speed))}
                  >
                    :{level}
                  </button>
                );
              })}
              <span className="hub-control-mods-sep" aria-hidden="true" />
              {SPEEDS.map(spd => {
                const active = selectorParts.speed === spd;
                return (
                  <button
                    key={spd}
                    type="button"
                    className="hub-control-mod"
                    aria-pressed={active}
                    disabled={!selectorParts.base}
                    onClick={() => setModel(formatSelectorParts(selectorParts.base, selectorParts.effort, active ? undefined : spd))}
                  >
                    :{spd}
                  </button>
                );
              })}
            </div>
            {chatModels.length > 0 && (
              <div className="hub-control-picker">
                <div className="hub-control-picker-head">
                  <span>{zh ? "可选对话模型" : "Available chat models"}</span>
                  {chatModels.length > 5 && (
                    <input
                      type="search"
                      className="input hub-control-picker-filter"
                      value={modelFilter}
                      aria-label={zh ? "筛选模型" : "Filter models"}
                      placeholder={zh ? "筛选模型…" : "Filter models…"}
                      onChange={event => setModelFilter(event.target.value)}
                    />
                  )}
                </div>
                <div className="hub-control-models">
                  {filteredModels.map(item => {
                    const isPicked = selectorParts.base.toLowerCase() === item.selector.toLowerCase()
                      || selectorParts.base.toLowerCase() === item.id.toLowerCase();
                    return (
                      <button
                        key={item.selector}
                        type="button"
                        className="hub-control-model-item"
                        data-active={isPicked || undefined}
                        onClick={() => setModel(formatSelectorParts(item.selector, selectorParts.effort, selectorParts.speed))}
                      >
                        <ProviderGlyph id={item.provider} />
                        <span className="hub-control-model-copy">
                          <strong>{item.name}</strong>
                          <code>{item.selector}</code>
                        </span>
                        <span className="hub-control-model-caps">
                          {item.reasoning && <Icon name="brain" extra="xs" />}
                          {item.image && <Icon name="image" extra="xs" />}
                          {isPicked && <Icon name="check" extra="xs" />}
                        </span>
                      </button>
                    );
                  })}
                  {!filteredModels.length && (
                    <p className="hub-control-models-empty">{zh ? "没有匹配的模型，可直接在上方输入完整选择器。" : "No matching models. Enter a selector directly above."}</p>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
        {!outcomes && action === "stop" && (
          <div className="hub-control-callout" data-tone="warn">
            <Icon name="info" extra="sm" />
            <p>{zh ? "只中断当前轮，保留代理。排队消息仍可能启动下一轮。" : "Interrupt this turn only. The agent stays available and queued messages may start another turn."}</p>
          </div>
        )}
        {!outcomes && action === "kill" && (
          <div className="hub-control-callout" data-tone="danger">
            <Icon name="alert" extra="sm" />
            <p>{zh ? "终止代理及其运行任务。排队消息不会重新启动代理，对话记录保留。" : "End the agent and its running task. Queued messages will not restart it. Its transcript is kept."}</p>
          </div>
        )}
        {!outcomes && blocked && (
          <div className="hub-control-callout" data-tone="danger" role="status">
            <Icon name="alert-c" extra="sm" />
            <p>{blocked}</p>
          </div>
        )}
        {!outcomes && !blocked && count < targets.length && (
          <div className="hub-control-callout" data-tone="warn" role="status">
            <Icon name="alert" extra="sm" />
            <p>{zh ? `将跳过 ${targets.length - count} 个不可操作的代理。` : `${targets.length - count} unavailable targets will be skipped.`}</p>
          </div>
        )}
        {outcomes && (
          <div className="hub-control-outcome" data-tone={outcomeTone} role="status">
            <Icon name={outcomeTone === "success" ? "check" : outcomeTone === "danger" ? "alert-c" : "alert"} extra="sm" />
            <div>
              <strong>{labels[action]} · {completedCount}/{targets.length} {zh ? "已完成" : "completed"}</strong>
              {hasUnknown && <p>{zh ? "请先核对代理状态，不要直接重复提交。" : "Check agent state before submitting again."}</p>}
            </div>
          </div>
        )}
      </div>
      <div className="modal-foot">
        <button ref={done} type="button" className="btn outline" disabled={busy} onClick={close}>{outcomes ? (zh ? "完成" : "Done") : zh ? "取消" : "Cancel"}</button>
        {!outcomes && <button type="button" className={`btn ${action === "kill" ? "danger solid" : "primary"}`} disabled={!ready || busy} onClick={() => void submit()}>
          {zh ? `确认${labels[action]}` : `Confirm: ${labels[action]}`}{!initial && ` (${count})`}
        </button>}
      </div>
    </div>
  </div>;
}
