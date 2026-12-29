import { readWorkbench } from "../workbenchRead";
import { speedChoices } from "../composer/commandStatus";
import { SessionBudgetPane } from "./SessionBudgetPane";
import { AppSelect } from "../AppSelect";
import {
  PREVIEW_SPEED,
  PREVIEW_WARMING,
} from "../preview/sessionOptionsPreview";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ClientBootstrap,
  CommandInput,
  StudioClient,
} from "@omp-studio/client-contract";
import type {
  SessionOptionsResultMap,
  SessionSpeedState,
  SessionWarmingState,
  StudioSpeed,
} from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { SourceBadge } from "../settings/SettingRow";
import { WorkspaceStatus } from "../workspaces/Workspace";
import { Icon } from "../icons";
import "./sessionOptions.css";

export type SessionOptionsProps = {
  client: StudioClient;
  sessionId?: string | undefined;
  available: boolean;
  visible?: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
};
export function SessionOptionsPane({
  client,
  sessionId,
  available,
  visible = true,
  capabilities,
}: SessionOptionsProps) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const warmingLabel = (mode: SessionWarmingState["mode"]) =>
    mode === "off"
      ? zh
        ? "关闭"
        : "Off"
      : mode === "streaming"
        ? zh
          ? "执行期间"
          : "During runs"
        : zh
          ? "执行与空闲期间"
          : "During runs and idle";
  const [speed, setSpeed] = useState<SessionSpeedState>();
  const choices = speedChoices(speed);
  const [warming, setWarming] = useState<SessionWarmingState>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [persist, setPersist] = useState(false);
  const [confirm, setConfirm] = useState<
    | { speed: StudioSpeed; expectedModel: string }
    | { mode: SessionWarmingState["mode"]; persist: boolean }
  >();
  const epoch = useRef(0);
  const lock = useRef(false);
  const supports = (id: string) =>
    preview ||
    capabilities?.capabilities.some(
      (item) => item.id === id && item.grade !== "unavailable",
    ) === true;
  const enabled =
    preview ||
    (available &&
      !!sessionId &&
      supports("session.speed.get") &&
      supports("session.warming.get"));
  const invoke = useCallback(
    async <K extends keyof SessionOptionsResultMap>(
      kind: K,
      input: CommandInput<K>,
    ): Promise<SessionOptionsResultMap[K]> => {
      const handle = await client.command(kind, input);
      return (
        await waitReceipt<{ result: SessionOptionsResultMap[K] }>(
          client,
          handle.requestId,
        )
      ).result;
    },
    [client],
  );
  useEffect(() => {
    epoch.current++;
    lock.current = false;
    setBusy(false);
    setError("");
    setConfirm(undefined);
    setSpeed(preview ? structuredClone(PREVIEW_SPEED) : undefined);
    setWarming(preview ? structuredClone(PREVIEW_WARMING) : undefined);
    return () => {
      epoch.current++;
    };
  }, [preview, sessionId]);
  useEffect(() => {
    if (preview || !visible || !enabled || !sessionId) return;
    let active = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };

    const isVisible = () =>
      typeof document === "undefined" || document.visibilityState === "visible";

    const schedule = () => {
      clearTimer();
      if (!active || !isVisible()) return;
      timer = setTimeout(() => {
        timer = undefined;
        void poll();
      }, 3000);
    };

    const poll = async () => {
      if (!active || inFlight || !isVisible()) return;
      inFlight = true;
      clearTimer();
      try {
        if (!lock.current) {
          const [nextSpeed, nextWarming] = await Promise.all([
            readWorkbench(client, "session.speed.get", { sessionId }, capabilities),
            readWorkbench(client, "session.warming.get", { sessionId }, capabilities),
          ]);
          if (active && !lock.current) {
            setSpeed(nextSpeed);
            setWarming(nextWarming);
            setError("");
          }
        }
      } catch (cause) {
        if (active && !lock.current)
          setError(
            hostErrorMessage(
              cause,
              zhRef.current ? "会话选项读取失败" : "Session controls unavailable",
            ),
          );
      } finally {
        inFlight = false;
        if (active) schedule();
      }
    };

    const onVisibilityChange = () => {
      if (!active) return;
      if (!isVisible()) {
        clearTimer();
      } else {
        void poll();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    if (isVisible()) void poll();
    return () => {
      active = false;
      clearTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [preview, visible, enabled, sessionId, invoke]);
  const apply = async (change: NonNullable<typeof confirm>) => {
    if (lock.current || !enabled) return;
    const generation = epoch.current;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (preview) {
        if ("speed" in change)
          setSpeed((value) =>
            value
              ? {
                  ...value,
                  selected: change.speed,
                  fastActive: change.speed === "fast" || change.speed === "ultrafast",
                  fastStatus: change.speed === "fast" || change.speed === "ultrafast" ? "active" : "off",
                  slowEnabled: change.speed === "slow",
                }
              : value,
          );
        else
          setWarming({
            mode: change.mode,
            source: change.persist ? "global" : "runtime",
            state: "inactive",
          });
      } else if ("speed" in change && speed?.model) {
        const next = await invoke("session.speed.set", {
          sessionId: sessionId!,
          expectedModel: change.expectedModel,
          speed: change.speed,
        });
        if (generation === epoch.current) setSpeed(next);
      } else if ("mode" in change) {
        const next = await invoke("session.warming.set", {
          sessionId: sessionId!,
          mode: change.mode,
          persist: change.persist,
        });
        if (generation === epoch.current) setWarming(next);
      }
      if (generation === epoch.current) setConfirm(undefined);
    } catch (cause) {
      if (generation === epoch.current)
        setError(
          hostErrorMessage(cause, zh ? "设置未保存" : "Setting was not saved"),
        );
    } finally {
      if (generation === epoch.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  };
  return (
    <div className="session-options">
      {!enabled ? (
        <p role="status" className="muted">
          {zh
            ? "连接支持会话选项的 Runtime 后可调整速度与缓存保温。"
            : "Connect a Runtime with session controls to adjust speed and cache warming."}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="session-options-error">
          {error}
        </p>
      ) : null}
      <section className="session-options-card">
        <h3>
          {zh ? "处理速度" : "Serving speed"}
          {preview && marks ? (
            <span className="chip gray xs">{zh ? "演示" : "Demo"}</span>
          ) : null}
        </h3>
        <div className="session-options-row">
          <label>
            {zh ? "当前模型" : "Current model"}
            <span className="mono">{speed?.model ?? "—"}</span>
          </label>
          <label>
            {zh ? "服务档位" : "Service tier"}
            <AppSelect
              className="select"
              aria-label={zh ? "处理速度" : "Serving speed"}
              value={speed?.selected ?? "normal"}
              disabled={
                !enabled || choices.disabled || busy || !supports("session.speed.set")
              }
              onChange={(event) => {
                const value = event.target.value as StudioSpeed;
                if (
                  speed?.slowScope === "global" &&
                  (value === "slow" || speed.slowEnabled)
                )
                  setConfirm({
                    speed: value,
                    expectedModel: speed?.model ?? "",
                  });
                else
                  void apply({
                    speed: value,
                    expectedModel: speed?.model ?? "",
                  });
              }}
            >
              {choices.options.map((value) => (
                <option key={value} value={value}>
                  {
                    {
                      normal: "Normal",
                      fast: "Fast",
                      ultrafast: "Ultrafast",
                      slow: "Slow",
                    }[value]
                  }
                </option>
              ))}
            </AppSelect>
          </label>
        </div>
        <p className="muted">
          {speed?.model === null ? t("composer.noModelSelected")
            : choices.managed ? t("composer.fastManaged")
            : speed?.fastStatus === "unsupported" ? t("composer.fastUnsupported")
            : zh ? "Fast / Ultrafast 可能增加费用。Slow 使用较低优先级，响应时间可能延长。"
            : "Fast / Ultrafast may cost more. Slow uses lower priority and may take longer."}
        </p>
        {speed?.slowScope === "global" ? (
          <p className="muted">
            {zh
              ? "此账户的 Slow 策略保存在全局配置，对共享该配置的会话生效。"
              : "This account's Slow policy is saved globally and applies to sessions sharing that configuration."}
          </p>
        ) : null}
        {speed?.preferred === "ultrafast" && speed.selected === "fast" && (
          <p role="status" className="muted">{zh ? "当前模型使用 Fast。切换到支持 Ultrafast 的模型时会恢复该偏好。" : "This model uses Fast. Your Ultrafast preference resumes on a supported model."}</p>
        )}
        {speed?.usageLimit ? (
          <div className="session-options-note" role="status">
            <b>
              {speed.usageLimit.stage === "wrap_up"
                ? zh
                  ? "额度耗尽，正在收尾"
                  : "Limit reached · wrapping up"
                : zh
                  ? "当前使用低优先级额度"
                  : "Using low-priority allowance"}
            </b>
            {speed.usageLimit.resetsAtSec ? (
              <span>
                {zh ? "恢复时间" : "Resets"} ·{" "}
                {new Date(speed.usageLimit.resetsAtSec * 1000).toLocaleString()}
              </span>
            ) : null}
            {speed.usageLimit.allowanceLeftPercent !== undefined ? (
              <span>
                {speed.usageLimit.allowanceLeftPercent.toFixed(1)}%{" "}
                {zh ? "剩余" : "remaining"}
              </span>
            ) : null}
          </div>
        ) : null}
        {speed?.fastAccounts ? <p className="session-options-fast-accounts"><Icon name="zap" extra="sm" /><span>{zh ? `当前模型：${speed.fastAccounts.eligible} / ${speed.fastAccounts.total} 个凭据声明支持加速` : `This model: ${speed.fastAccounts.eligible} / ${speed.fastAccounts.total} credentials advertise fast service`}</span><span className="session-options-meter" aria-hidden><i style={{ width: `${speed.fastAccounts.total ? speed.fastAccounts.eligible / speed.fastAccounts.total * 100 : 0}%` }} /></span></p> : null}
        {speed && (speed.fastStatus === "credential-unavailable" || speed.fastStatus === "provider-fallback") ? <p role="status" className="session-options-fallback"><Icon name="alert" extra="sm" />{speed.fastStatus === "provider-fallback" ? (zh ? "供应商拒绝加速后已回退普通速度。资格恢复后可重新启用 Fast。" : "The provider declined fast service, so requests use normal speed. Re-enable Fast after eligibility is restored.") : (zh ? "当前凭据未提供加速，已按普通速度执行。Runtime 会在可用凭据恢复后自动使用加速。" : "The current credential is not offering fast service. Requests use normal speed; the Runtime resumes fast service when eligible credentials return.")} <button className="btn small outline" disabled={busy || !supports("session.speed.set") || !speed.model} onClick={() => setConfirm({ speed: (speed.preferred ?? speed.selected) === "ultrafast" && speed.supported.includes("ultrafast") ? "ultrafast" : "fast", expectedModel: speed.model! })}>{zh ? "重新启用加速" : "Re-enable fast service"}</button></p> : null}
      </section>
      <section className="session-options-card">
        <h3>{zh ? "缓存保温" : "Cache warming"}</h3>
        <div className="session-options-row">
          <label>
            {zh ? "模式" : "Mode"}
            <AppSelect
              className="select"
              aria-label={zh ? "缓存保温模式" : "Cache warming mode"}
              value={warming?.mode ?? "off"}
              disabled={
                !enabled || !warming || busy || !supports("session.warming.set")
              }
              onChange={(event) => {
                const mode = event.target.value as SessionWarmingState["mode"];
                if (mode !== "off" || persist) setConfirm({ mode, persist });
                else void apply({ mode, persist });
              }}
            >
              <option value="off">{zh ? "关闭" : "Off"}</option>
              <option value="streaming">
                {zh ? "执行期间" : "During runs"}
              </option>
              <option value="idle">
                {zh ? "执行与空闲期间" : "During runs and idle"}
              </option>
            </AppSelect>
          </label>
          <label className="session-options-check">
            <input
              type="checkbox"
              checked={persist}
              onChange={(event) => setPersist(event.target.checked)}
            />
            {zh ? "保存为全局配置" : "Save in global configuration"}
          </label>
        </div>
        <p className="muted">
          {zh
            ? "保温会发送少量额外请求并产生用量。未配置时 Studio 默认关闭；已有显式配置会保留。"
            : "Warming sends additional small requests and consumes usage. Studio defaults to off when unconfigured and preserves explicit settings."}
        </p>
        {warming ? (
          <div className="session-options-note">
            <WorkspaceStatus state={warming.state} />
            <SourceBadge
              source={warming.source === "global" ? "user" : warming.source}
            />
            {warming.nextWarmAt ? (
              <span>{new Date(warming.nextWarmAt).toLocaleString()}</span>
            ) : null}
            {warming.reason ? <span>{warming.reason}</span> : null}
          </div>
        ) : null}
        {warming?.decision?.economicsAvailable ? (
          <p className="small muted">
            {zh ? "本次预计费用" : "Estimated refresh cost"} $
            {warming.decision.warmCost.toFixed(5)} ·{" "}
            {zh ? "预计节省" : "Expected savings"} $
            {warming.decision.expectedSavings.toFixed(5)}
          </p>
        ) : null}
      </section>
      <SessionBudgetPane client={client} sessionId={sessionId} available={available} visible={visible} capabilities={capabilities} />
      {confirm ? (
        <div
          className="session-options-confirm"
          role="dialog"
          aria-label={zh ? "确认会话设置" : "Confirm session setting"}
        >
          <strong>{zh ? "确认更改" : "Confirm change"}</strong>
          <p>
            {"speed" in confirm
              ? zh
                ? `将 Slow 账户策略切换到 ${confirm.speed}；此更改影响全局配置。`
                : `Change the account's Slow policy to ${confirm.speed}. This changes global configuration.`
              : zh
                ? `缓存保温：${warmingLabel(warming?.mode ?? "off")} → ${warmingLabel(confirm.mode)}。${confirm.persist ? "保存到全局配置。" : "仅当前会话生效。"}`
                : `Cache warming: ${warmingLabel(warming?.mode ?? "off")} → ${warmingLabel(confirm.mode)}. ${confirm.persist ? "Save globally." : "Current session only."}`}
          </p>
          <button
            type="button"
            className="btn primary"
            disabled={busy}
            onClick={() => void apply(confirm)}
          >
            {zh ? "确认" : "Confirm"}
          </button>
          <button
            type="button"
            className="btn outline"
            disabled={busy}
            onClick={() => setConfirm(undefined)}
          >
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
