import { useComposerPopover } from "./useComposerPopover";
import { readWorkbench } from "../workbenchRead";
import { Icon } from "../icons";
import { AppSelect } from "../AppSelect";
import { useEffect, useRef } from "react";
import { useOwnerRef, useOwnerState, useSessionLifetime } from "../conversationWorkspace/SessionSurface";
import type { StudioClient } from "@omp-studio/client-contract";
import type {
  SessionSpeedState,
  StudioSpeed,
} from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_SPEED } from "../preview/sessionOptionsPreview";
import { hostErrorMessage, waitReceipt } from "../hostError";
import "./composerSpeed.css";
import { speedChoices, speedLabels } from "./commandStatus";

export function ComposerSpeedControl({
  client,
  sessionId,
  modelSelector,
  available, previewSelected, onPreviewChange, toolbar = false,
}: {
  client: StudioClient;
  sessionId?: string | undefined;
  modelSelector?: string | undefined;
  available: boolean;
  toolbar?: boolean;
  previewSelected?: StudioSpeed;
  onPreviewChange?: (value: StudioSpeed) => void;
}) {
  const { preview } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { scope } = useSessionLifetime();
  const [speed, setSpeed] = useOwnerState<SessionSpeedState>(scope);
  const [busy, setBusy] = useOwnerState(scope, false);
  const [menuOpen, setMenuOpen] = useOwnerState(scope, false);
  const tool = useRef<HTMLDetailsElement>(null);
  const menuRef = useComposerPopover(menuOpen, { align: "right" });
  const [error, setError] = useOwnerState<unknown>(scope);
  const [confirm, setConfirm] = useOwnerState<StudioSpeed>(scope);
  const generation = useOwnerRef(scope, 0);
  const lock = useOwnerRef(scope, false);
  const writes = useOwnerRef(scope, 0);
  useEffect(() => {
    const root = tool.current;
    if (!menuOpen || !root) return;
    const outside = (event: PointerEvent) => {
      if (!root.contains(event.target as Node)) setMenuOpen(false);
    };
    root.ownerDocument.addEventListener("pointerdown", outside, true);
    return () => root.ownerDocument.removeEventListener("pointerdown", outside, true);
  }, [menuOpen, setMenuOpen]);

  useEffect(() => {
    const epoch = ++generation.current;
    lock.current = false;
    setSpeed(
      preview
        ? { ...PREVIEW_SPEED, supported: [...PREVIEW_SPEED.supported], selected: previewSelected ?? "normal", fastActive: previewSelected === "fast" || previewSelected === "ultrafast", slowEnabled: previewSelected === "slow" }
        : undefined,
    );
    setBusy(false);
    setError(undefined);
    setConfirm(undefined);
    let revision = 0;
    let currentModel = modelSelector;
    let currentTier: StudioSpeed | undefined;
    let preferred: StudioSpeed | undefined;
    const refresh = async () => {
      const read = ++revision;
      try {
        const speed = await readWorkbench(client, "session.speed.get", { sessionId: sessionId! });
        if (epoch === generation.current && read === revision && (!currentModel || speed.model === currentModel)) setSpeed(speed);
      } catch (cause) { if (epoch === generation.current && read === revision) setError(cause); }
    };
    if (!preview && available && sessionId) void refresh();
    const unsubscribe = !preview && available && sessionId && client.subscribe ? client.subscribe({ scope: "runtime" }, event => {
      if (event.kind !== "snapshot" || event.snapshot.sessionId !== sessionId || !event.snapshot.model) return;
      const model = event.snapshot.model;
      if (model.selector === currentModel && model.speed === currentTier && model.preferredSpeed === preferred) return;
      currentModel = model.selector;
      currentTier = model.speed;
      preferred = model.preferredSpeed;
      // Invalidate in-flight reads before another model's tier can land.
      revision++;
      writes.current++;
      lock.current = false; setBusy(false);
      setConfirm(undefined);
      setSpeed(previous => previous?.model === model.selector && model.speed ? { ...previous, selected: model.speed, fastActive: model.speed === "fast" || model.speed === "ultrafast", slowEnabled: model.speed === "slow" } : undefined);
      void refresh();
    }) : undefined;
    return () => {
      generation.current++;
      unsubscribe?.();
    };
  }, [scope, client, sessionId, modelSelector, available, preview, previewSelected]);
  async function apply(value: StudioSpeed) {
    if (
      !speed?.model ||
      lock.current ||
      (!preview && (!available || !sessionId))
    )
      return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    const epoch = generation.current;
    const write = ++writes.current;
    try {
      if (preview) {
        onPreviewChange?.(value);
        setSpeed({
          ...speed,
          selected: value,
          fastActive: value === "fast" || value === "ultrafast",
          slowEnabled: value === "slow",
        });
      } else {
        const handle = await client.command("session.speed.set", {
          sessionId: sessionId!,
          expectedModel: speed.model,
          speed: value,
        });
        const response = await waitReceipt<{ result: SessionSpeedState }>(
          client,
          handle.requestId,
        );
        if (epoch === generation.current && write === writes.current) setSpeed(response.result);
      }
      if (epoch === generation.current && write === writes.current) setConfirm(undefined);
    } catch (cause) {
      if (epoch === generation.current && write === writes.current)
        setError(cause);
    } finally {
      if (epoch === generation.current && write === writes.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }
  const choices = speedChoices(speed);
  const panel = (
    <div className="composer-speed">
      <label className="composer-speed-row">
        <span className="am-label">{zh ? "服务档位" : "Service speed"}</span>
        <AppSelect
          className="select"
          aria-label={zh ? "服务档位" : "Service speed"}
          value={speed?.selected ?? "normal"}
          disabled={busy || choices.disabled || (!preview && !available)}
          onChange={(event) => {
            const value = event.target.value as StudioSpeed;
            if (
              speed?.slowScope === "global" &&
              (value === "slow" || speed.slowEnabled)
            )
              setConfirm(value);
            else void apply(value);
          }}
        >
          {choices.options.map((value) => (
            <option key={value} value={value}>
              {speedLabels[value]}
            </option>
          ))}
        </AppSelect>
      </label>
      <p className="am-desc">
        {speed?.model === null ? t("composer.noModelSelected")
          : choices.managed ? t("composer.fastManaged")
          : speed?.fastStatus === "unsupported" ? t("composer.fastUnsupported")
          : zh ? "仅列出当前模型支持的档位；高优先级请求可能增加用量费用。"
          : "Only supported tiers are shown. Higher-priority requests may cost more."}
      </p>
      {speed?.preferred === "ultrafast" && speed.selected === "fast" && (
        <p role="status" className="muted">{zh ? "当前模型使用 Fast。切换到支持 Ultrafast 的模型时会恢复该偏好。" : "This model uses Fast. Your Ultrafast preference resumes on a supported model."}</p>
      )}
      {speed?.usageLimit ? (
        <p role="status" className="am-desc">
          {speed.usageLimit.stage === "wrap_up"
            ? zh
              ? "额度接近耗尽，正在收尾"
              : "Quota reached: wrapping up"
            : zh
              ? "当前使用低优先级额度"
              : "Using low-priority allowance"}
          {speed.usageLimit.resetsAtSec
            ? " · " +
              new Date(speed.usageLimit.resetsAtSec * 1000).toLocaleString()
            : ""}
        </p>
      ) : null}
      {error !== undefined ? <p role="alert">{hostErrorMessage(error, t("sampling.speedFailed"))}</p> : null}
      {confirm ? (
        <div
          role="dialog"
          aria-label={zh ? "确认账户速度策略" : "Confirm account speed policy"}
        >
          <p>
            {zh
              ? "此 Slow 策略作用于原生全局配置，确认切换到"
              : "This Slow policy changes native global configuration. Switch to"}{" "}
            {speedLabels[confirm]}?
          </p>
          <button
            className="btn small primary"
            disabled={busy}
            onClick={() => void apply(confirm)}
          >
            {zh ? "确认" : "Confirm"}
          </button>
          <button
            className="btn small outline"
            disabled={busy}
            onClick={() => setConfirm(undefined)}
          >
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      ) : null}
    </div>
  );
  if (!toolbar) return panel;
  const title = zh ? "服务档位" : "Service speed";
  const selected = preview ? previewSelected ?? speed?.selected ?? "normal" : speed?.selected;
  return <details ref={tool} className="composer-speed-tool" open={menuOpen} onToggle={event => setMenuOpen(event.currentTarget.open)} onKeyDown={event => {
    if (event.key !== "Escape" || !event.currentTarget.open) return;
    event.stopPropagation();
    event.currentTarget.open = false;
    event.currentTarget.querySelector("summary")?.focus();
  }}>
    <summary className="icon-btn small" data-marker="none" aria-label={title}
      data-tip={selected ? title + " · " + speedLabels[selected] : title}>
      <Icon name={selected === "slow" ? "clock" : "zap"} extra="sm" />
    </summary>
    {/* AppSelect portals into its nearest dialog, keeping option presses inside the tool. */}
    {menuOpen && <div ref={menuRef} className="menu composer-speed-menu" role="dialog" aria-label={title}>{panel}</div>}
  </details>;
}
