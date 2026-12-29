import { useEffect, useRef, useState, type ReactNode } from "react";
import { MODEL_CONFIG_THINKING_EFFORTS, MODEL_THINKING_MODES, MODEL_PARAMETER_FIELDS, mergeModelParameters, type StudioClient, type ModelAdaptationInput, type ModelThinkingConfig, type ModelParameterField } from "@omp-studio/client-contract";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewModelAdaptation } from "../preview/modelAdaptationPreview";
import { effectiveModelParameters, effectiveParameterSources, modelParameterDraftError, retainManualModelParameters, setManualModelParameter, type ModelParameterDraft } from "./modelParameterDraft";

const COMPACT = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

/**
 * A model's capacity and reasoning parameters. The catalog fills them in as
 * soon as the model ID is known, so the card leads with what matched and the
 * three numbers that matter; every field stays one "adjust" away.
 */
export function ModelParameterEditor({ client, preview, input, value, onChange, extra }: {
  client: StudioClient;
  preview: boolean;
  input: ModelAdaptationInput;
  value: ModelParameterDraft;
  onChange: (update: (draft: ModelParameterDraft) => ModelParameterDraft) => void;
  /** Capability toggles shown beside the summary (tools, image input). */
  extra?: ReactNode;
}) {
  const { t } = useI18n();
  const { marks } = usePreviewMode();
  const change = useRef(onChange); change.current = onChange;
  const snapshot = useRef(value); snapshot.current = value;
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState("");
  const identity = JSON.stringify([input.providerId, input.api, input.modelId]);
  const lookup = JSON.stringify([identity, input.name]);
  // A family override must stay sparse: never copy one concrete model's recommendations to every match.
  const wildcard = input.modelId.includes("*");
  useEffect(() => {
    let active = true;
    change.current(current => {
      const retained = current.identity && current.identity !== identity ? retainManualModelParameters(current) : current;
      const { recommendation: _old, ...rest } = retained;
      return { ...rest, identity, pending: !wildcard && Boolean(input.modelId.trim()) };
    });
    setError("");
    if (wildcard || !input.modelId.trim()) return;
    const timer = setTimeout(() => {
      const catalogVersion = snapshot.current.catalogVersion;
      const request = { ...input, ...(catalogVersion ? { catalogVersion } : {}) };
      void (preview ? Promise.resolve(previewModelAdaptation(request)) : client.query("models.adaptation.resolve", request))
        .then(recommendation => {
          if (active) change.current(current => ({ ...current, pending: false, recommendation, catalogVersion: recommendation.catalogVersion }));
        }).catch(reason => {
          if (!active) return;
          setError(reason instanceof Error ? reason.message : String(reason));
          change.current(current => ({ ...current, pending: false }));
        });
    }, 180);
    return () => { active = false; clearTimeout(timer); };
  }, [client, preview, lookup, generation]);

  const values = effectiveModelParameters(value);
  const sources = effectiveParameterSources(value);
  const recommendation = value.recommendation;
  const set = (field: ModelParameterField, next: unknown) => onChange(current => setManualModelParameter(current, field, next));
  // Only a known source earns a badge; an unknown value already reads "Runtime default".
  const badge = (field: ModelParameterField) => sources[field]
    ? <small className="mc-parameter-origin" data-source={sources[field]!.source} data-tip={marks ? sources[field]!.catalogModel : undefined}>{t(`modelAdaptation.source.${sources[field]!.source}`)}</small>
    : null;
  const updateThinking = (patch: Partial<ModelThinkingConfig>) => {
    const base = values.thinkingConfig ?? { mode: "effort" as const, efforts: MODEL_CONFIG_THINKING_EFFORTS };
    onChange(current => {
      const next = setManualModelParameter(current, "thinkingConfig", { ...base, ...patch });
      return values.reasoning === undefined ? setManualModelParameter(next, "reasoning", true) : next;
    });
  };
  const thinking = values.thinkingConfig;
  const validation = modelParameterDraftError(value);
  const runtimeValue = t("modelAdaptation.runtimeValue");

  const top = recommendation?.candidates[0];
  const status = !input.modelId.trim() ? "idle"
    : value.pending ? "matching"
    : error ? "error"
    : recommendation?.status === "matched" ? "matched"
    : recommendation?.status === "ambiguous" ? "ambiguous"
    : "none";
  const statusText = {
    idle: t("modelAdaptation.waitingId"),
    matching: t("modelAdaptation.matching"),
    error: t("modelAdaptation.unavailableShort"),
    matched: `${t("modelAdaptation.matched")} ${top?.provider ?? ""} / ${top?.name ?? ""}`,
    ambiguous: t("modelAdaptation.ambiguousBadge"),
    none: t("modelAdaptation.noMatchShort"),
  }[status];
  const statusTip = status === "none" ? t("modelAdaptation.noMatch")
    : status === "ambiguous" ? t("modelAdaptation.ambiguous")
    : status === "error" ? `${t("modelAdaptation.unavailable")} · ${error}`
    : status === "matched" && marks ? recommendation?.catalogVersion
    : undefined;
  const statusIcon = status === "matched" ? "check" : status === "error" || status === "ambiguous" ? "alert" : status === "matching" ? "refresh" : "info";

  const effortLabel = (effort: string) => t(`modelAdaptation.effort.${effort}`);
  // Ticking a level with no thinking config yet starts one in level mode;
  // unticking the default level also clears the default.
  const toggleEffort = (effort: ModelThinkingConfig["efforts"][number], on: boolean) => {
    const current = thinking?.efforts ?? [];
    const efforts = MODEL_CONFIG_THINKING_EFFORTS.filter(item => item === effort ? on : current.includes(item));
    if (!on && thinking?.defaultLevel === effort) {
      const { defaultLevel: _dropped, ...rest } = thinking;
      set("thinkingConfig", { ...rest, efforts });
      return;
    }
    updateThinking({ efforts });
  };
  const capacityField = (field: "contextWindow" | "maxContextWindow" | "maxTokens") => <div className="field" key={field}>
    <label>{t(`modelAdaptation.${field}`)} {badge(field)}</label>
    <input aria-label={t(`modelAdaptation.${field}`)} type="number" className={`input mono${sources[field]?.source && sources[field]?.source !== "manual" ? " is-recommended" : ""}`} value={value.values[field] ?? ""} placeholder={values[field] === undefined ? runtimeValue : String(values[field])} onChange={event => set(field, event.target.value === "" ? undefined : Number(event.target.value))} />
    {value.values[field] !== undefined ? <button className="mc-parameter-reset" type="button" onClick={() => set(field, undefined)}>{t("modelAdaptation.restore")}</button> : null}
  </div>;

  const stat = (label: string, shown: string | undefined, field: ModelParameterField, numeric = true) => (
    <span className={`mc-param-stat${shown === undefined ? " is-default" : ""}`} data-source={sources[field]?.source} data-tip={shown === undefined ? t("modelAdaptation.unknown") : undefined}>
      <small>{label}</small>
      <b className={numeric && shown !== undefined ? "mono" : undefined}>{shown ?? runtimeValue}</b>
    </span>
  );

  return <section className="mc-parameters span2" aria-label={t("modelAdaptation.cardTitle")}>
    <div className="mc-parameters-header">
      <span className="mc-parameters-title"><Icon name="sliders" extra="sm" />{t("modelAdaptation.cardTitle")}{preview && marks ? <span className="chip gray xs">{t("modelAdaptation.demo")}</span> : null}</span>
      {!wildcard && <><span className="mc-adapt-status" data-state={status} data-tip={statusTip} aria-live="polite"><Icon name={statusIcon} extra="sm" /><span>{statusText}</span></span>
      <button type="button" className="icon-btn small" aria-label={t("modelAdaptation.reapply")} data-tip={t("modelAdaptation.reapply")} onClick={() => {
        onChange(current => {
          const { catalogVersion: _pin, recommendation: _old, ...rest } = retainManualModelParameters(current);
          return rest;
        });
        setGeneration(n => n + 1);
      }}><Icon name="refresh" extra="sm" /></button></>}
    </div>
    {recommendation?.status === "ambiguous" ? <AppSelect className="select mc-adapt-pick" aria-label={t("modelAdaptation.chooseModel")} value="" onChange={event => {
      const selected = recommendation.candidates.find(row => row.key === event.target.value);
      if (!selected) return;
      const nextValues = mergeModelParameters(selected.values, input.endpoint ?? {});
      const nextSources = Object.fromEntries(MODEL_PARAMETER_FIELDS.filter(field => nextValues[field] !== undefined).map(field => [field, input.endpoint?.[field] !== undefined ? { source: "endpoint" as const } : { source: "catalog" as const, catalogVersion: recommendation.catalogVersion, catalogModel: selected.key }]));
      onChange(current => ({ ...current, recommendation: { ...recommendation, status: "matched", candidates: [selected], values: nextValues, sources: nextSources } }));
    }}><option value="">{t("modelAdaptation.chooseModel")}</option>{recommendation.candidates.map(row => <option key={row.key} value={row.key}>{row.provider} / {row.id}</option>)}</AppSelect> : null}

    <div className="mc-param-summary">
      {stat(t("modelAdaptation.statContext"), values.contextWindow === undefined ? undefined : COMPACT.format(values.contextWindow), "contextWindow")}
      {stat(t("modelAdaptation.statOutput"), values.maxTokens === undefined ? undefined : COMPACT.format(values.maxTokens), "maxTokens")}
      {stat(t("modelAdaptation.statReasoning"), values.reasoning === undefined ? undefined : t(values.reasoning ? "common.on" : "common.off"), "reasoning", false)}
      {extra ? <span className="mc-param-extra">{extra}</span> : null}
    </div>

    <details className="mc-param-more">
      <summary data-marker="none"><Icon name="chevron-r" extra="sm" />{t("modelAdaptation.adjust")}</summary>
      <div className="mc-param-more-body">
        {top?.limitation?.includes("native-thinking") && recommendation?.status === "matched" ? <p className="mc-param-note">{t("modelAdaptation.nativeThinking")}</p> : null}
        {top?.limitation?.includes("native-context") && recommendation?.status === "matched" ? <p className="mc-param-note">{t("modelAdaptation.nativeContext")}</p> : null}
        <div className="f-grid">
          {capacityField("contextWindow")}
          {capacityField("maxTokens")}
          <div className="field"><label>{t("modelAdaptation.reasoning")} {badge("reasoning")}</label>
            <AppSelect aria-label={t("modelAdaptation.reasoning")} className={`select${sources.reasoning?.source !== "manual" ? " is-recommended" : ""}`} value={value.values.reasoning === undefined ? "" : String(value.values.reasoning)} onChange={event => set("reasoning", event.target.value === "" ? undefined : event.target.value === "true")}>
              <option value="">{values.reasoning === undefined ? runtimeValue : `${t("modelAdaptation.recommended")} · ${t(values.reasoning ? "common.on" : "common.off")}`}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option>
            </AppSelect>
          </div>
          {values.reasoning !== false ? (
            <div className="field"><label>{t("modelAdaptation.defaultLevel")} {thinking ? badge("thinkingConfig") : null}</label>
              <AppSelect aria-label={t("modelAdaptation.defaultLevel")} className="select" disabled={!thinking} data-tip={thinking ? undefined : t("modelAdaptation.needsThinkingMode")} value={thinking?.defaultLevel ?? ""} onChange={event => {
                if (!thinking) return;
                const { defaultLevel: _old, ...rest } = thinking;
                set("thinkingConfig", event.target.value ? { ...rest, defaultLevel: event.target.value } : rest);
              }}><option value="">{t("modelAdaptation.defaultThinking")}</option>{thinking?.efforts.map(effort => <option key={effort} value={effort}>{effortLabel(effort)}</option>)}</AppSelect>
            </div>
          ) : null}
          {values.reasoning !== false ? (
            <div className="field span2"><label>{t("modelAdaptation.efforts")}</label>
              <div className="mc-thinking-efforts" role="group" aria-label={t("modelAdaptation.efforts")}>{MODEL_CONFIG_THINKING_EFFORTS.map(effort => <label className="mcs-check" key={effort}><input type="checkbox" checked={thinking?.efforts.includes(effort) ?? false} onChange={event => toggleEffort(effort, event.target.checked)} /><Icon name="check" extra="sm" />{effortLabel(effort)}</label>)}</div>
            </div>
          ) : null}
        </div>

        <details className="mc-param-advanced">
          <summary data-marker="none"><Icon name="chevron-r" extra="sm" />{t("modelAdaptation.advanced")}<span className="hint">{t("modelAdaptation.advancedHint")}</span></summary>
          <div className="mc-param-advanced-body">
            <div className="f-grid">
              {capacityField("maxContextWindow")}
              {values.reasoning !== false ? (
                <div className="field"><label>{t("modelAdaptation.thinkingMode")} {badge("thinkingConfig")}</label>
                  <AppSelect aria-label={t("modelAdaptation.thinkingMode")} className={`select${sources.thinkingConfig?.source !== "manual" ? " is-recommended" : ""}`} value={thinking?.mode ?? ""} onChange={event => event.target.value ? updateThinking({ mode: event.target.value as ModelThinkingConfig["mode"] }) : set("thinkingConfig", null)}>
                    <option value="">{t("modelAdaptation.notConfigured")}</option>{MODEL_THINKING_MODES.map(mode => <option key={mode} value={mode}>{t(`modelAdaptation.mode.${mode}`)}</option>)}
                  </AppSelect>
                </div>
              ) : null}
              {values.reasoning !== false && thinking ? <>
                {(["supportsDisplay", "requiresEffort"] as const).map(field => <div className="field" key={field}><label>{t(`modelAdaptation.${field}`)}</label><AppSelect aria-label={t(`modelAdaptation.${field}`)} className="select" value={thinking[field] === undefined ? "" : String(thinking[field])} onChange={event => {
                  const next = { ...thinking }; if (event.target.value === "") delete next[field]; else next[field] = event.target.value === "true";
                  set("thinkingConfig", next);
                }}><option value="">{t("modelAdaptation.runtimeDefault")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option></AppSelect></div>)}
                <div className="field span2"><label>{t("modelAdaptation.effortMap")}</label>
                  <span className="desc">{t("modelAdaptation.effortMapHint")}</span>
                  <div className="mc-effort-map">{thinking.efforts.map(effort => <label key={effort}><span>{effortLabel(effort)}</span><input aria-label={`effortMap.${effort}`} className="input mono" placeholder={effort} value={thinking.effortMap?.[effort] ?? ""} onChange={event => {
                    const effortMap = { ...thinking.effortMap };
                    if (event.target.value) effortMap[effort] = event.target.value; else delete effortMap[effort];
                    const { effortMap: _old, ...rest } = thinking;
                    set("thinkingConfig", Object.keys(effortMap).length ? { ...rest, effortMap } : rest);
                  }} /></label>)}</div>
                </div>
              </> : null}
            </div>
            {values.reasoning !== false && sources.thinkingConfig?.source === "manual" ? <button type="button" className="mc-parameter-reset" onClick={() => set("thinkingConfig", undefined)}>{t("modelAdaptation.restoreThinking")}</button> : null}
          </div>
        </details>
      </div>
    </details>
    {validation ? <p role="alert" className="mc-param-alert"><Icon name="alert" extra="sm" />{t(`modelAdaptation.${validation}`)}</p> : null}
  </section>;
}
