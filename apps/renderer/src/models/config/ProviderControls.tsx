import type { ModelExecutionMetadata } from "@omp-studio/client-contract";
import { AppSelect } from "../../AppSelect";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ModelAuthType, ModelCatalogEntry, ModelDiscoveryResult, ModelProviderRecord } from "@omp-studio/client-contract";
import { resolveModelPrice } from "@omp-studio/client-contract";
import { ProviderIcon } from "../providerIcon/ProviderIcon";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { getModelAuthTypes } from "./modelOptions";
import { AudioInputBadge, fmtK } from "../modelPresentation";
import { type TestResultView } from "./types";
import { thinkingMenuAnchor } from "./RoleControls";
import { useOverlayPresence } from "../../pageTransition";

/** These are model IDs in this provider, not selectors. OMP resolves matching rules. */
export function ModelOverrideRules({ keys, onEdit, onRemove }: {
  keys: string[]; onEdit: (key: string) => void; onRemove: (key: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [text, setText] = useState("");
  const key = text.trim();
  const label = zh ? "模型 ID 或通配模式" : "Model ID or wildcard";
  return <details className="mp-advanced">
    <summary data-marker="none"><span className="tw"><Icon name="chevron-r" extra="sm" /></span>
      {zh ? "模型覆盖规则" : "Model overrides"}<span className="hint">modelOverrides · {keys.length}</span>
    </summary>
    <div className="adv-body">
      <p className="sec-desc">{zh
        ? "* 可匹配一组模型。OMP 按文件顺序合并匹配的规则，最后应用精确 ID 的设置。"
        : "Use * to match a family. OMP merges matching rules in file order, then applies the exact model ID."}</p>
      <div className="kv-row">
        <label className="k">{label}</label>
        <input className="input mono" aria-label={label} placeholder="codex/gpt-6*" value={text} onChange={event => setText(event.target.value)}
          onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (key) onEdit(key); } }} />
        <button type="button" className="btn small outline" disabled={!key} onClick={() => onEdit(key)}>
          {keys.includes(key) ? t("common.edit") : zh ? "添加规则" : "Add rule"}
        </button>
      </div>
      {keys.map(id => <div className="kv-row" key={id}>
        <code className="ellipsis" data-tip={id}>{id}</code><span className="spacer" />
        <button type="button" className="icon-btn small" aria-label={`${t("common.edit")} ${id}`} onClick={() => onEdit(id)}><Icon name="pencil" extra="sm" /></button>
        <button type="button" className="icon-btn small" aria-label={`${t("common.delete")} ${id}`} onClick={() => onRemove(id)}><Icon name="trash" extra="sm" /></button>
      </div>)}
    </div>
  </details>;
}

/**
 * Inline connection-test result inside a provider card. Mounts collapsed
 * (grid row 0fr) and expands one frame later, so the card stretches down
 * while the notice slides in from above.
 */
export function ProviderTestRow({ result }: { result: TestResultView }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div className={`pv-test-shell${open ? " open" : ""}`}>
      <div className={`pv-test ${result.ok ? "ok" : "fail"}`} role="status">
        <Icon name={result.ok ? "check" : "alert"} extra="sm" />
        <div className="tr-lines">
          <b>{result.ok ? t("modelConfig.connectSuccess") : t("modelConfig.connectFailed")}</b>
          <span className="mono">{result.detail} · {result.latencyMs}ms</span>
        </div>
      </div>
    </div>
  );
}

/**
 * In-app "discard unsaved changes?" sheet. `guard(dirty, run)` runs `run` at
 * once when nothing is dirty, otherwise asks first; render `dialog` once.
 */
export function useDiscardConfirm() {
  const { t } = useI18n();
  const [pending, setPending] = useState<{ run: () => void } | null>(null);
  const { shown, leaving } = useOverlayPresence(pending);
  const cancel = () => setPending(null);
  const confirm = () => { const run = pending?.run; setPending(null); run?.(); };
  useEffect(() => {
    if (!pending) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { event.preventDefault(); setPending(null); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending]);
  const guard = (dirty: boolean, run: () => void) => { if (dirty) setPending({ run }); else run(); };
  const dialog = shown ? createPortal(
    <div className={`modal-backdrop mc-discard-backdrop${leaving ? " is-leaving" : ""}`} role="presentation" onMouseDown={() => { if (!leaving) cancel(); }}>
      <div className="modal mc-discard-modal" role="alertdialog" aria-modal="true" aria-labelledby="mcDiscardTitle" aria-describedby="mcDiscardDesc" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head mc-discard-head" id="mcDiscardTitle"><span className="mc-discard-ic" aria-hidden="true"><Icon name="alert" extra="sm" /></span>{t("modelConfig.discardDirtyTitle")}</div>
        <div className="modal-body" id="mcDiscardDesc">{t("modelConfig.discardDirtyConfirm")}</div>
        <div className="modal-foot">
          <button type="button" className="btn outline" autoFocus disabled={leaving} onClick={cancel}>{t("modelConfig.keepEditing")}</button>
          <button type="button" className="btn danger" disabled={leaving} onClick={confirm}>{t("modelConfig.discardChanges")}</button>
        </div>
      </div>
    </div>,
    document.body,
  ) : null;
  return { guard, dialog };
}

export function DiscoveryResultBlock({ result }: { result: ModelDiscoveryResult }) {
  const { t } = useI18n();
  return (
    <div className={`test-result ${result.ok ? "ok" : "fail"}`} role="status" style={{ marginTop: 10 }}>
      <Icon name={result.ok ? "check" : "alert"} extra="sm" />
      <div className="tr-lines">
        <b>{result.ok ? t("modelConfig.probeSuccess", { found: result.found, usable: result.usable }) : t("modelConfig.probeFailed")}</b>
        <span className="mono">{result.detail} · {result.latencyMs}ms</span>
        {result.models.length > 0 ? (
          <span className="mono">{result.models.slice(0, 12).map((model) => model.id).join(" · ")}{result.models.length > 12 ? ` · +${result.models.length - 12}` : ""}</span>
        ) : null}
      </div>
    </div>
  );
}

/** Provider card icon: user choice, built-in brand, site icon or monogram (status is shown elsewhere on the card). */
export function BrandMark({ provider }: { provider: Pick<ModelProviderRecord, "id" | "name" | "website" | "endpointUrl"> }) {
  return <ProviderIcon variant="tile" id={provider.id} name={provider.name} website={provider.website} endpointUrl={provider.endpointUrl} />;
}

export function AuthTypeSelect({
  value,
  onChange,
}: {
  value: ModelAuthType;
  onChange: (next: ModelAuthType) => void;
}) {
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, left: 0, width: 280 });
  const { t, resolvedLanguage } = useI18n();
  const authTypes = getModelAuthTypes(resolvedLanguage === "zh");
  const selected = authTypes.find((item) => item.id === value) ?? authTypes[1];

  useLayoutEffect(() => {
    if (!open || !btnRef.current) return;
    const next = thinkingMenuAnchor(btnRef.current, menuRef.current);
    setAnchor({ ...next, width: Math.max(next.width, 280) });
  }, [open, value]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const pick = (id: ModelAuthType) => {
    onChange(id);
    setOpen(false);
  };

  return (
    <div className="mc-select" style={{ maxWidth: 280 }}>
      <button
        ref={btnRef}
        type="button"
        className={`select mc-select-btn${open ? " is-open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("modelConfig.authType")}
        onMouseDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          if (open) {
            setOpen(false);
            return;
          }
          if (btnRef.current) {
            const next = thinkingMenuAnchor(btnRef.current);
            setAnchor({ ...next, width: Math.max(next.width, 280) });
          }
          setOpen(true);
        }}
      >
        <span>{selected?.label ?? value}</span>
        <Icon name={open ? "chevron-u" : "chevron-d"} extra="sm" />
      </button>
      {open
        ? createPortal(
            <div
              ref={menuRef}
              className="menu mc-select-menu"
              role="listbox"
              aria-label={t("modelConfig.authType")}
              style={{ top: anchor.top, left: anchor.left, width: anchor.width }}
              onMouseDown={(event) => event.stopPropagation()}
            >
              {authTypes.map((item) => {
                const on = item.id === value;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={on}
                    className={`menu-item mc-select-option${on ? " is-on" : ""}`}
                    onClick={() => pick(item.id)}
                  >
                    <span className="mc-select-copy">
                      <b>{item.label}</b>
                      <span>{item.hint}</span>
                    </span>
                    {on ? <Icon name="check" extra="sm" /> : null}
                  </button>
                );
              })}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

export function ModelCompatControl({ label, value, onChange }: { label: string; value: "" | "true" | "false"; onChange(value: "" | "true" | "false"): void }) {
  const { t } = useI18n();
  return <div className="field span2"><label>{label}</label><AppSelect className="select" aria-label={label} value={value} onChange={event => onChange(event.target.value as "" | "true" | "false")}><option value="">{t("common.inherit")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option></AppSelect></div>;
}

export function BedrockMessagesControl({value,onChange}:{value:""|"true"|"false";onChange:(value:""|"true"|"false")=>void}) {
  const {t}=useI18n();
  return <div className="field span2"><label>Bedrock Messages API</label><AppSelect className="select" aria-label="Bedrock Messages API" value={value} onChange={event=>onChange(event.target.value as ""|"true"|"false")}><option value="">{t("common.inherit")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option></AppSelect><span className="desc">{t("modelConfig.bedrockMessagesDesc")}</span></div>;
}

export function ModelCaps({ model }: { model: ModelCatalogEntry }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const current = resolveModelPrice(model.cost, model.pricing);
  const rate = (value: number | undefined) => value === undefined ? "—" : Number(value.toFixed(6));
  /* Native pricing status wins: only "free" may read as free; zero rates on an unknown price stay unknown. */
  const { pricingStatus } = model;
  const statusChip = pricingStatus === "free" ? <span className="chip green xs">{zh ? "免费" : "Free"}</span>
    : pricingStatus === "included" ? <span className="chip gray xs" data-tip={zh ? "包含在订阅或套餐内" : "Included in a plan or subscription"}>{zh ? "套餐内" : "Included"}</span>
    : pricingStatus === "variable" ? <span className="chip gray xs" data-tip={zh ? "价格随路由或用量变化" : "Price varies by route or usage"}>{zh ? "浮动价" : "Variable"}</span>
    : pricingStatus === "unknown" ? <span className="chip gray xs">{zh ? "定价未知" : "Pricing unknown"}</span>
    : null;
  const zeroRate = (current.cost?.input ?? 0) === 0 && (current.cost?.output ?? 0) === 0;
  const showRate = (current.cost?.input !== undefined || current.cost?.output !== undefined) && !(pricingStatus && pricingStatus !== "fixed" && zeroRate);
  return (
    <span className="pm-meta">
      <span className="chip gray xs">{fmtK(model.contextWindow)} ctx</span>
      {model.maxTokens ? <span className="chip gray xs">{fmtK(model.maxTokens)} out</span> : null}
      {model.maxContextWindow ? <span className="chip gray xs" data-tip={t("modelConfig.extendedWindow")}>{fmtK(model.maxContextWindow)} ext</span> : null}
      {model.input?.includes("audio") && <AudioInputBadge />}
      {model.image ? <span className="chip blue xs chip-icon" data-tip={t("modelConfig.tipImage")}><Icon name="image" extra="sm" /></span> : null}
      {model.reasoning ? <span className="chip purple xs chip-icon" data-tip={t("modelConfig.tipThinking")}><Icon name="brain" extra="sm" /></span> : null}
      {model.thinkingConfig?.dialectUnverified ? <span className="chip amber xs">
        {zh ? "Thinking 协议未验证" : "Thinking dialect unverified"}
      </span> : null}
      {model.tools ? <span className="chip gray xs chip-icon" data-tip={t("modelConfig.tipTools")}><Icon name="wrench" extra="sm" /></span> : null}
      {showRate && <span className="chip gray xs">
        {pricingStatus === "included" ? <s>${rate(current.cost?.input)}/${rate(current.cost?.output)}</s>
          : <>${rate(current.cost?.input)}/${rate(current.cost?.output)}</>}
      </span>}
      {statusChip}
      {current.period ? <span className="chip gray xs" data-tip={t("modelConfig.scheduledPrice")}>{current.period === "peak" ? "↑ " + t("modelConfig.peakPrice") : "↓ " + t("modelConfig.offPeakPrice")}</span> : null}
      {model.pricing?.longContext ? <span className="chip gray xs" data-tip={t("modelConfig.longContextPrice")}>{model.pricing.longContext.inputThresholdInclusive ? "≥" : ">"}{fmtK(model.pricing.longContext.inputThreshold)}</span> : null}
    </span>
  );
}

export function NativeTransportFacts({ facts }: { facts: ModelExecutionMetadata["compatibility"] }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (facts?.supportsMessageThreads === undefined && facts?.toolNamePrefix === undefined) return null;
  return (
    <div className="small muted" role="note">
      {facts.supportsMessageThreads !== undefined ? (
        <p>
          Message threads · {facts.supportsMessageThreads
            ? (zh ? "原生模型声明支持" : "Supported by native policy")
            : (zh ? "未声明支持" : "Not advertised")}
        </p>
      ) : null}
      {facts.toolNamePrefix !== undefined ? (
        <p>
          {zh ? "原生工具名前缀" : "Native tool prefix"} · <code>{facts.toolNamePrefix}</code>
        </p>
      ) : null}
    </div>
  );
}
