import { useId, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { TranslationParams } from "../../i18n";
import { ModelParameterEditor } from "../ModelParameterEditor";
import { effectiveModelParameters, modelParameterDraftError, setManualModelParameter } from "../modelParameterDraft";
import { AppSelect } from "../../AppSelect";
import type { AvailableModelRecord, ModelConfigReadModel, ModelCostMeta, StudioClient } from "@omp-studio/client-contract";
import type { ModelServiceContext } from "../useModelAuth";
import { ModelSystemTemplateInspector } from "../ModelSystemTemplates";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { type Draft, type DraftOverrideForm, type ModelEditState, type ModelsTab, type SharedModelForm } from "./types";
import { applyOverrideToDraft, entryFromCustomForm, parseExtraBody, updateModelParameterDraft } from "./drafts";
import { BedrockMessagesControl, ModelCompatControl, NativeTransportFacts } from "./ProviderControls";
import { ModelRequestFields } from "./ModelRequestFields";
import { PurposeField, PurposeSeg } from "./PurposeControls";
import { MODEL_API_TYPES, PURPOSE_ICON, PURPOSE_KIND, PURPOSE_ROLE, apiPurpose, apiServesPurpose, apiTypesFor, defaultApiFor, kindFor, kindPurpose, modelPurpose, providerPurpose, requestUrlPreview, type ModelPurpose } from "./modelPurpose";

type T = (key: string, params?: TranslationParams) => string;

/** What a non-chat model is for, and where it goes next. */
function PurposeNote({ purpose, t }: { purpose: ModelPurpose; t: T }) {
  if (purpose === "video") return <p className="mc-purpose-note" data-purpose="video"><Icon name="info" extra="sm" />{t("modelConfig.purposeUi.videoOnlyOpenRouter")}</p>;
  const role = PURPOSE_ROLE[purpose];
  if (!role) return null;
  const roleName = role === "image" ? "Image" : role === "speech" ? "Speech" : "Dictation";
  return <p className="mc-purpose-note" data-purpose={purpose}><Icon name="steering" extra="sm" />{t("modelConfig.purposeUi.roleHint", { role: roleName })}</p>;
}

/** The wire name of an API without its path suffix ("OpenAI Images", not "OpenAI Images · /v1/images"). */
function protocolName(api: string): string {
  return MODEL_API_TYPES.find(item => item.id === api)?.label.split(" · ")[0] ?? api;
}

interface SharedModelFieldsProps {
  draft: SharedModelForm;
  inherited: boolean;
  onChange: (patch: Partial<SharedModelForm>) => void;
}

/** Request shape and provider compatibility flags. */
function SharedRequestFields({ draft, inherited, onChange, facts, extraBodySupported }: SharedModelFieldsProps & { extraBodySupported: boolean; facts: AvailableModelRecord["compatibility"] }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  const placeholder = t(inherited ? "common.inherit" : "common.notSet");
  return <>
    <ModelCompatControl label={zh ? "要求包含思考内容" : "Requires thinking presence"} value={draft.requiresThinkingPresence} onChange={requiresThinkingPresence => onChange({ requiresThinkingPresence })} />
    <ModelCompatControl label={zh ? "扩展缓存 TTL Beta" : "Extended cache TTL beta"} value={draft.extendedCacheTtlBeta} onChange={extendedCacheTtlBeta => onChange({ extendedCacheTtlBeta })} />
    <ModelCompatControl label={zh ? "加密推理轨迹（SubQ）" : "Encrypted reasoning trace (SubQ)"} value={draft.encryptedReasoningTrace} onChange={encryptedReasoningTrace => onChange({ encryptedReasoningTrace })} />
    <div className="field">
      <label htmlFor={`${id}-cache`}>{zh ? "旁路请求缓存" : "Side-turn cache"}</label>
      <AppSelect id={`${id}-cache`} className="select" value={draft.sideTurnCache}
        onChange={event => onChange({ sideTurnCache: event.target.value as SharedModelForm["sideTurnCache"] })}>
        <option value="">{t("common.inherit")}</option>
        <option value="always">{zh ? "始终复用" : "Always reuse"}</option>
        <option value="turn-end">{zh ? "仅在轮次结束时" : "At turn end only"}</option>
        <option value="never">{zh ? "从不复用" : "Never reuse"}</option>
      </AppSelect>
    </div>
    <NativeTransportFacts facts={facts} />
    <ModelCompatControl label={zh ? "有状态 Responses（Responses API）" : "Stateful Responses (Responses API)"} value={draft.statefulResponses} onChange={statefulResponses => onChange({ statefulResponses })} />
    <ModelCompatControl label={zh ? "优先使用 WebSockets" : "Prefer WebSockets"} value={draft.preferWebsockets} onChange={preferWebsockets => onChange({ preferWebsockets })} />
    <BedrockMessagesControl value={draft.bedrockMessagesApi} onChange={bedrockMessagesApi => onChange({ bedrockMessagesApi })} />
    <ModelRequestFields extraBodySupported={extraBodySupported} draft={draft} onChange={onChange} />
    <div className="field"><label htmlFor={`${id}-premium`}>{zh ? "费用倍率" : "Premium Multiplier"}</label>
      <input id={`${id}-premium`} className="input mono" placeholder={placeholder} value={draft.premiumMultiplier} onChange={event => onChange({ premiumMultiplier: event.target.value })} />
    </div>
    <div className="field"><label htmlFor={`${id}-images`}>{zh ? "图片数量预算" : "Image Count Budget"}</label>
      <input id={`${id}-images`} className="input mono" inputMode="numeric" placeholder={placeholder} value={draft.imageCountBudget} onChange={event => onChange({ imageCountBudget: event.target.value })} />
    </div>
    <div className="field span2"><label htmlFor={`${id}-headers`}>{t("modelConfig.headersPerLine")}</label>
      <textarea id={`${id}-headers`} className="input mono" rows={2} placeholder={inherited ? t("modelConfig.headersInheritPlaceholder") : "X-Model: value"} value={draft.headersText} onChange={event => onChange({ headersText: event.target.value })} />
    </div>
  </>;
}

/** Context growth and compaction. */
function SharedCompactionFields({ draft, onChange }: Omit<SharedModelFieldsProps, "inherited">) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  return <>
    <div className="field"><label htmlFor={`${id}-promotion`}>{zh ? "上下文提升目标" : "Context Promotion Target"}</label>
      <input id={`${id}-promotion`} className="input mono" placeholder="provider/model" value={draft.contextPromotionTarget} onChange={event => onChange({ contextPromotionTarget: event.target.value })} />
    </div>
    <div className="field"><label htmlFor={`${id}-compaction`}>{zh ? "压缩模型" : "Compaction Model"}</label>
      <input id={`${id}-compaction`} className="input mono" placeholder="provider/model" value={draft.compactionModel} onChange={event => onChange({ compactionModel: event.target.value })} />
    </div>
    <label className="field">{zh ? "Snapcompact 压缩变体" : "Snapcompact variant"}
      <input className="input mono" value={draft.snapcompactVariant} onChange={event => onChange({ snapcompactVariant: event.target.value })} /></label>
    <label className="field">{zh ? "压缩帧大小" : "Compression frame size"}
      <input className="input mono" type="number" value={draft.snapcompactFrame} onChange={event => onChange({ snapcompactFrame: event.target.value })} /></label>
  </>;
}

function RemoteCompactionFields({ draft, inherited, onChange }: SharedModelFieldsProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  const placeholder = inherited ? t("common.inherit") : undefined;
  return <>
    <div className="field"><label htmlFor={`${id}-endpoint`}>{zh ? "远程压缩端点" : "Compaction Endpoint"}</label>
      <input id={`${id}-endpoint`} className="input mono" placeholder={placeholder} value={draft.rcEndpoint} onChange={event => onChange({ rcEndpoint: event.target.value })} />
    </div>
    <div className="field"><label htmlFor={`${id}-model`}>{zh ? "远程压缩模型" : "Remote Compaction Model"}</label>
      <input id={`${id}-model`} className="input mono" placeholder={placeholder} value={draft.rcModel} onChange={event => onChange({ rcModel: event.target.value })} />
    </div>
  </>;
}

/** Four prices per million tokens, each with its own label. */
function CostFields({ draft, placeholder, recommended, onChange, t }: { draft: SharedModelForm & { costIn: string; costOut: string; costCacheR: string; costCacheW: string }; placeholder: string; recommended?: ModelCostMeta | undefined; onChange: (patch: Partial<Record<"costIn" | "costOut" | "costCacheR" | "costCacheW", string>>) => void; t: T }) {
  const cells = [
    ["costIn", "modelConfig.modelSheet.costIn", recommended?.input],
    ["costOut", "modelConfig.modelSheet.costOut", recommended?.output],
    ["costCacheR", "modelConfig.modelSheet.costCacheRead", recommended?.cacheRead],
    ["costCacheW", "modelConfig.modelSheet.costCacheWrite", recommended?.cacheWrite],
  ] as const;
  return <div className="cost-grid">
    {cells.map(([key, label, rec]) => <label className="mcs-cost" key={key}><span>{t(label)}</span>
      <input className={`input mono${draft[key] === "" && rec !== undefined ? " is-recommended" : ""}`} inputMode="decimal" placeholder={rec !== undefined ? String(rec) : placeholder} value={draft[key]} onChange={event => onChange({ [key]: event.target.value })} /></label>)}
  </div>;
}

/** One titled group inside "More settings". */
function MoreGroup({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="mcs-group"><h4>{title}{hint ? <small>{hint}</small> : null}</h4>{children}</section>;
}

interface ModelParametersDialogProps {
  context: ModelServiceContext;
  availableModels: readonly AvailableModelRecord[];
  modelEditLeaving: boolean;
  setModelEdit: Dispatch<SetStateAction<ModelEditState | null>>;
  modelEditView: ModelEditState;
  t: T;
  client: StudioClient;
  preview: boolean;
  modelEditHost: Draft;
  data: ModelConfigReadModel | null;
  persistProviderDraft: (draft: Draft, okMessage: string) => Promise<void>;
  setEditor: Dispatch<SetStateAction<Draft | null>>;
  toast: (text: string) => void;
  setModelsTab: Dispatch<SetStateAction<ModelsTab>>;
}

export function ModelParametersDialog({ context, availableModels, modelEditLeaving, setModelEdit, modelEditView, t, client, preview, modelEditHost, data, persistProviderDraft, setEditor, toast, setModelsTab }: ModelParametersDialogProps) {
  const { resolvedLanguage } = useI18n();
  const ids = useId();
  const modelId = modelEditView.kind === "override" ? modelEditView.modelId : modelEditView.draft.id;
  const selector = `${modelEditHost.id}/${modelId}`;
  const metadata = data?.availableModels.find(row => row.provider === modelEditHost.id && row.id === modelId);
  const extraBodySupported = metadata?.extraBodySupported ?? modelEditHost.models.find(row => row.id === modelId)?.extraBodySupported ?? false;
  const saveDisabled = modelEditView.draft.parameters.pending || Boolean(modelParameterDraftError(modelEditView.draft.parameters))
    || parseExtraBody(modelEditView.draft.extraBodyText) === null;
  const model = availableModels.find(row => row.selector === selector);
  const hostName = modelEditHost.name.trim() || modelEditHost.id || t("modelConfig.modelSheet.thisProvider");
  // Override: "" inherits the catalog. The host entry already carries a saved
  // override, so the catalog's own purpose is only known when none is saved.
  const overrideModelId = modelEditView.kind === "override" ? modelEditView.modelId : "";
  const hostEntry = overrideModelId ? modelEditHost.models.find(row => row.id === overrideModelId) : undefined;
  const savedOverride = overrideModelId ? modelEditHost.modelOverrides[overrideModelId] : undefined;
  const catalogApi = savedOverride?.api ? undefined : hostEntry?.api;
  const catalogPurpose = savedOverride?.kind || savedOverride?.api ? undefined : modelPurpose(hostEntry ?? {}, modelEditHost.api);
  const overrideDraft = modelEditView.kind === "override" ? modelEditView.draft : undefined;
  const overrideSeg: ModelPurpose | "" = overrideDraft ? (kindPurpose(overrideDraft.kind) ?? apiPurpose(overrideDraft.api) ?? "") : "";
  const overrideApi = overrideDraft ? (overrideDraft.api || catalogApi || modelEditHost.api) : modelEditHost.api;
  const overridePurpose: ModelPurpose = overrideSeg || catalogPurpose || "chat";
  const setOverridePurpose = (next: ModelPurpose | "") => {
    if (modelEditView.kind !== "override") return;
    const draft = modelEditView.draft;
    if (!next) { setModelEdit({ ...modelEditView, draft: { ...draft, kind: "", api: "" } }); return; }
    const api = apiServesPurpose(overrideApi, next) ? draft.api : defaultApiFor(next);
    // Picking the catalog's own purpose on an API that serves it writes nothing.
    const kind = next === catalogPurpose && apiServesPurpose(api || catalogApi || modelEditHost.api, next) ? "" : next === "chat" ? "chat" : PURPOSE_KIND[next];
    setModelEdit({ ...modelEditView, draft: { ...draft, kind, api } });
  };
  // Custom model: purpose is the model's own, then the protocol it runs on.
  // "inherit" runs on the provider's chat protocol, which only some purposes
  // can use; a provider without one leaves every model to name its protocol.
  const hostApi = modelEditHost.api;
  const customDraft = modelEditView.kind === "override" ? undefined : modelEditView.draft;
  const customApi = customDraft ? (customDraft.api === "inherit" ? (hostApi || undefined) : customDraft.api) : hostApi;
  const customPurpose: ModelPurpose = customDraft ? (kindPurpose(customDraft.kind) ?? apiPurpose(customApi) ?? "chat") : "chat";
  const canInherit = (purpose: ModelPurpose) => Boolean(hostApi) && apiServesPurpose(hostApi, purpose);
  const setCustomProtocol = (purpose: ModelPurpose, api: string) => {
    if (modelEditView.kind === "override") return;
    setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, api, kind: kindFor(purpose, api === "inherit" ? hostApi : api) } });
  };
  const setCustomPurpose = (next: ModelPurpose | "") => {
    if (!next || !customDraft) return;
    const current = customDraft.api;
    const keeps = current === "inherit" ? canInherit(next) : apiServesPurpose(current, next);
    // Keep a protocol that still fits; otherwise chat follows the provider and
    // anything else takes its own runner protocol.
    setCustomProtocol(next, keeps ? current : next === "chat" && canInherit("chat") ? "inherit" : defaultApiFor(next));
  };
  const customAddress = customDraft?.baseUrl.trim() || modelEditHost.endpointUrl.trim();
  const customRequests = customApi ? requestUrlPreview(customAddress, customApi) : [];
  // Connection problems open the connection row on their own.
  const routeIssue = !customApi ? t("modelConfig.modelSheet.routeMissing")
    : !apiServesPurpose(customApi, customPurpose) ? t("modelConfig.purposeUi.tagMismatch")
    : "";
  const purpose = modelEditView.kind === "override" ? overridePurpose : customPurpose;
  const close = () => setModelEdit(null);

  if (model?.kind === "judge") return <div className="modal-backdrop mc-model-modal" role="presentation" onMouseDown={close}><div className="modal" role="dialog" aria-modal="true" aria-label={resolvedLanguage === "zh" ? "原生 Judge 模型详情" : "Native Judge model details"} onMouseDown={event => event.stopPropagation()}><div className="modal-head">{model.name} · Judge</div><div className="modal-body"><p className="small muted">{resolvedLanguage === "zh" ? "此模型只用于 Judge 角色与原生评测，不接入聊天参数表，也不使用聊天系统模板。请在 Judge 角色中管理模型与凭据。" : "This model serves the Judge role and native evaluations, not chat parameters or chat system templates. Manage its model and credentials in the Judge role."}</p><dl><dt>Selector</dt><dd><code>{model.selector}</code></dd><dt>Native API</dt><dd><code>{model.api ?? modelEditHost.api}</code></dd><dt>Context</dt><dd>{model.contextWindow?.toLocaleString() ?? "—"} tokens</dd></dl></div><div className="modal-foot"><button className="btn outline" onClick={close}>{t("common.close")}</button></div></div></div>;

  const head = (title: ReactNode, sub: ReactNode) => (
    <div className="modal-head mcs-head">
      <span className="mcs-mark" data-purpose={purpose} aria-hidden="true"><Icon name={PURPOSE_ICON[purpose]} /></span>
      <div className="mcs-head-text">
        <b id={`${ids}-title`}>{title}</b>
        <span>{sub}</span>
      </div>
    </div>
  );
  const foot = (save: ReactNode) => (
    <div className="modal-foot mcs-foot">
      <span className="mcs-selector mono" data-tip={t("modelConfig.modelSheet.selectorTip")}><Icon name="at" extra="sm" /><span className="ellipsis">{selector.endsWith("/") ? `${selector}…` : selector}</span></span>
      <button type="button" className="btn outline" onClick={close}>{t("common.cancel")}</button>
      {save}
    </div>
  );

  return (<div className={`modal-backdrop mc-model-modal${modelEditLeaving ? " is-leaving" : ""}`} role="presentation" onMouseDown={() => { if (!modelEditLeaving) close(); }}>
    <div className="modal mcs-sheet" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`} onMouseDown={(event) => event.stopPropagation()}>
      {modelEditView.kind === "override" ? (
        <>
          {head(t("modelConfig.modelSheet.overrideTitle"), <><Icon name="server" extra="sm" />{hostName} · <span className="mono">{modelEditView.modelId}</span></>)}
          <div className="modal-body mcs-body">
            <p className="mcs-lead">{t("modelConfig.overrideInheritCatalogDesc")}</p>
            <div className="f-grid">
              <PurposeField value={overrideSeg} inherited={catalogPurpose ?? providerPurpose(modelEditHost.api)} followLabel={t("modelConfig.purposeUi.followsCatalog")} onChange={setOverridePurpose}>
                <PurposeNote purpose={overridePurpose} t={t} />
              </PurposeField>
              <div className="field"><label htmlFor={`${ids}-name`}>{t("modelConfig.displayName")}</label><input id={`${ids}-name`} className="input" placeholder={t("common.inherit")} value={modelEditView.draft.name} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, name: e.target.value } })} /></div>
              <div className="field"><label>{t("modelConfig.purposeUi.protocol")}</label>
                <AppSelect className="select" value={modelEditView.draft.api} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, api: e.target.value } })}>
                  <option value="">{t("modelConfig.purposeUi.inheritApi")} · {protocolName(catalogApi ?? modelEditHost.api)}</option>
                  {apiTypesFor(overridePurpose, modelEditView.draft.api).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </AppSelect>
              </div>
              {overridePurpose === "chat" ? (
                <ModelParameterEditor client={client} preview={preview}
                  input={{ providerId: modelEditHost.id, api: modelEditView.draft.api || (modelEditHost.models.find(model => model.id === modelEditView.modelId)?.api ?? modelEditHost.api), modelId: modelEditView.modelId, name: modelEditView.draft.name }}
                  value={modelEditView.draft.parameters}
                  onChange={update => setModelEdit(current => updateModelParameterDraft(current, update))} />
              ) : null}
            </div>
            <details className="mp-advanced mc-model-adv">
              <summary data-marker="none"><span className="tw"><Icon name="chevron-r" extra="sm" /></span>{t("modelConfig.modelSheet.more")}<span className="hint">{t(overridePurpose === "chat" ? "modelConfig.modelSheet.moreHint" : "modelConfig.modelSheet.moreHintMedia")}</span></summary>
              <div className="adv-body">
                {overridePurpose === "chat" ? <>
                  <MoreGroup title={t("modelConfig.modelSheet.capabilities")}>
                    <div className="f-grid">
                      <div className="field"><label>{t("modelConfig.modelSheet.tools")}</label>
                        <AppSelect className="select" value={modelEditView.draft.tools} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, tools: e.target.value as DraftOverrideForm["tools"] } })}>
                          <option value="">{t("common.inherit")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option>
                        </AppSelect>
                      </div>
                      <div className="field"><label>{t("modelConfig.purposeUi.inputs")}</label>
                        <AppSelect className="select" aria-label={t("modelConfig.purposeUi.inputs")} value={modelEditView.draft.inputMode}
                          onChange={e => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, inputMode: e.target.value as DraftOverrideForm["inputMode"] } })}>
                          <option value="">{t("common.inherit")}</option>
                          <option value="text">{t("modelConfig.purposeUi.textOnly")}</option>
                          <option value="image">{t("modelConfig.purposeUi.textImage")}</option>
                          <option value="audio">{t("modelConfig.purposeUi.textAudio")}</option>
                          <option value="both">{t("modelConfig.purposeUi.textMedia")}</option>
                        </AppSelect>
                      </div>
                    </div>
                  </MoreGroup>
                  <MoreGroup title={t("modelConfig.modelSheet.price")} hint="$ / M tokens">
                    <CostFields draft={modelEditView.draft} placeholder={t("common.inherit")} t={t} onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </MoreGroup>
                </> : null}
                <MoreGroup title={t("modelConfig.modelSheet.request")}>
                  <div className="f-grid">
                    <div className="field"><label>Omit Max Output Tokens</label>
                      <AppSelect className="select" value={modelEditView.draft.omitMaxOutputTokens} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, omitMaxOutputTokens: e.target.value as DraftOverrideForm["omitMaxOutputTokens"] } })}>
                        <option value="">{t("common.inherit")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option>
                      </AppSelect>
                    </div>
                    <SharedRequestFields draft={modelEditView.draft} inherited
                      facts={metadata?.compatibility} extraBodySupported={extraBodySupported}
                      onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </div>
                </MoreGroup>
                {overridePurpose === "chat" ? <MoreGroup title={t("modelConfig.modelSheet.compaction")}>
                  <div className="f-grid">
                    <SharedCompactionFields draft={modelEditView.draft} onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                    <div className="field span2"><label>Remote Compaction</label>
                      <AppSelect className="select" value={modelEditView.draft.rcEnabled} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, rcEnabled: e.target.value as DraftOverrideForm["rcEnabled"] } })}>
                        <option value="">{t("common.inherit")}</option><option value="true">{t("common.on")}</option><option value="false">{t("common.off")}</option>
                      </AppSelect>
                    </div>
                    <RemoteCompactionFields draft={modelEditView.draft} inherited
                      onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </div>
                </MoreGroup> : null}
              </div>
            </details>
            <ModelSystemTemplateInspector context={context} selector={selector} visible={!modelEditLeaving && !!model} />
          </div>
          {foot(
            <button type="button" className="btn primary" disabled={saveDisabled} onClick={() => {
              if (!modelEditHost) return;
              const { next, parsed } = applyOverrideToDraft(modelEditHost, modelEditView.modelId, modelEditView.draft);
              if (modelEditView.providerId) {
                close();
                void persistProviderDraft(next, parsed ? t("modelConfig.savedOverrideToast") : t("modelConfig.clearedOverrideToast"));
                return;
              }
              setEditor(next);
              close();
              toast(parsed ? t("modelConfig.writeOverrideToast") : t("modelConfig.clearedOverrideToast"));
            }}>{t("modelConfig.saveOverride")}</button>,
          )}
        </>
      ) : (
        <>
          {head(
            modelEditView.kind === "add" ? t("modelConfig.addCustomModel") : t("modelConfig.editModel"),
            <><Icon name="server" extra="sm" />{hostName}</>,
          )}
          <div className="modal-body mcs-body">
            <div className="mcs-identity">
              <div className="field"><label htmlFor={`${ids}-id`}>{t("modelConfig.modelSheet.modelId")}</label>
                <input id={`${ids}-id`} className="input mono mcs-id-input" value={modelEditView.draft.id} disabled={modelEditView.kind === "custom"} autoFocus={modelEditView.kind === "add"} placeholder={t("modelConfig.modelIdPlaceholder")} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, id: e.target.value } })} />
              </div>
              <div className="field"><label htmlFor={`${ids}-name`}>{t("modelConfig.displayName")} <small className="mcs-optional">{t("modelConfig.modelSheet.optional")}</small></label>
                <input id={`${ids}-name`} className="input" value={modelEditView.draft.name} placeholder={t("modelConfig.displayNamePlaceholder")} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, name: e.target.value } })} />
              </div>
            </div>

            <div className="mcs-block">
              <span className="mcs-label">{t("modelConfig.purposeUi.label")}</span>
              <PurposeSeg value={customPurpose} onChange={setCustomPurpose} />
              <PurposeNote purpose={customPurpose} t={t} />
            </div>

            <div className="mcs-block">
              <span className="mcs-label">{t("modelConfig.modelSheet.connection")}</span>
              <details className={`mcs-route${routeIssue ? " is-warn" : ""}`} open={routeIssue ? true : undefined}>
                <summary data-marker="none">
                  <span className="mcs-route-ic" aria-hidden="true"><Icon name={routeIssue ? "alert" : "plug"} extra="sm" /></span>
                  <span className="mcs-route-text">
                    <span className="mcs-route-line">
                      <b>{customApi ? protocolName(customApi) : t("modelConfig.purposeUi.tagMissing")}</b>
                      {customApi && modelEditView.draft.api === "inherit" ? <span className="mcs-tag">{t("modelConfig.purposeUi.followsProvider")}</span> : null}
                      {modelEditView.draft.baseUrl.trim() ? <span className="mcs-tag is-addr"><Icon name="globe" extra="sm" />{t("modelConfig.purposeUi.ownAddress")}</span> : null}
                    </span>
                    <span className="mcs-route-url mono">{routeIssue || (customRequests[0] ? `POST ${customRequests[0]}` : customAddress || t("modelConfig.modelSheet.noAddress"))}</span>
                  </span>
                  <span className="mcs-route-edit">{t("modelConfig.modelSheet.change")}<Icon name="chevron-d" extra="sm" /></span>
                </summary>
                <div className="mcs-route-body">
                  <div className="f-grid">
                    <div className="field"><label htmlFor={`${ids}-api`}>{t("modelConfig.purposeUi.protocol")}</label>
                      <AppSelect id={`${ids}-api`} className="select" value={modelEditView.draft.api} onChange={(e) => setCustomProtocol(customPurpose, e.target.value)}>
                        {canInherit(customPurpose) || modelEditView.draft.api === "inherit"
                          ? <option value="inherit">{t("modelConfig.purposeUi.followsProvider")} · {hostApi ? protocolName(hostApi) : t("modelConfig.purposeUi.noChatProtocol")}</option>
                          : null}
                        {apiTypesFor(customPurpose, modelEditView.draft.api).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                      </AppSelect>
                    </div>
                    <div className="field"><label htmlFor={`${ids}-url`}>{t("modelConfig.purposeUi.ownAddressLabel")}</label>
                      <input id={`${ids}-url`} className="input mono" placeholder={modelEditHost.endpointUrl ? modelEditHost.endpointUrl : t("modelConfig.baseUrlInheritPlaceholder")} value={modelEditView.draft.baseUrl} onChange={(e) => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, baseUrl: e.target.value } })} />
                    </div>
                  </div>
                  {customRequests.length > 1 ? <ul className="mcs-route-requests">{customRequests.map(url => <li key={url} className="mono">POST {url}</li>)}</ul> : null}                </div>
              </details>
            </div>

            {customPurpose === "chat" ? (() => {
              const effectiveCustom = effectiveModelParameters(modelEditView.draft.parameters);
              const checkedTools = effectiveCustom.tools ?? modelEditView.draft.tools;
              const checkedImage = effectiveCustom.image ?? modelEditView.draft.image;
              return (
                <ModelParameterEditor client={client} preview={preview}
                  input={{ providerId: modelEditHost.id, api: modelEditView.draft.api === "inherit" ? modelEditHost.api : modelEditView.draft.api, modelId: modelEditView.draft.id, name: modelEditView.draft.name }}
                  value={modelEditView.draft.parameters}
                  onChange={update => setModelEdit(current => updateModelParameterDraft(current, update))}
                  extra={<>
                    <label className="mcs-check"><input type="checkbox" checked={checkedTools} onChange={event => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, tools: event.target.checked, parameters: setManualModelParameter(modelEditView.draft.parameters, "tools", event.target.checked) } })} /><Icon name="check" extra="sm" />{t("modelConfig.modelSheet.tools")}</label>
                    <label className="mcs-check" data-tip={t("modelConfig.purposeUi.imageInputHint")}><input type="checkbox" checked={checkedImage} onChange={event => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, image: event.target.checked, parameters: setManualModelParameter(modelEditView.draft.parameters, "image", event.target.checked) } })} /><Icon name="check" extra="sm" />{t("modelConfig.purposeUi.imageInputLabel")}</label>
                    <label className="mcs-check" data-tip={t("modelConfig.purposeUi.audioInputHint")}>
                      <input type="checkbox" checked={!!effectiveCustom.audio}
                        onChange={event => setModelEdit(current => updateModelParameterDraft(current,
                          draft => setManualModelParameter(draft, "audio", event.target.checked)))} />
                      <Icon name="check" extra="sm" />{t("modelConfig.purposeUi.audioInputLabel")}
                    </label>
                  </>} />
              );
            })() : null}

            <details className="mp-advanced mc-model-adv">
              <summary data-marker="none"><span className="tw"><Icon name="chevron-r" extra="sm" /></span>{t("modelConfig.modelSheet.more")}<span className="hint">{t(customPurpose === "chat" ? "modelConfig.modelSheet.moreHint" : "modelConfig.modelSheet.moreHintMedia")}</span></summary>
              <div className="adv-body">
                {customPurpose === "chat" ? (
                  <MoreGroup title={t("modelConfig.modelSheet.price")} hint="$ / M tokens">
                    <CostFields draft={modelEditView.draft} placeholder="—" recommended={effectiveModelParameters(modelEditView.draft.parameters).cost} t={t} onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </MoreGroup>
                ) : null}
                <MoreGroup title={t("modelConfig.modelSheet.request")}>
                  <div className="f-grid">
                    <div className="kv-row span2">
                      <span className="k">Omit Max Output Tokens</span>
                      <span className="v">
                        <button type="button" className={`switch${modelEditView.draft.omitMaxOutputTokens ? " on" : ""}`} role="switch" aria-checked={modelEditView.draft.omitMaxOutputTokens} onClick={() => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, omitMaxOutputTokens: !modelEditView.draft.omitMaxOutputTokens } })} />
                        <span className="desc">{t("modelConfig.omitMaxOutputTokensDesc")}</span>
                      </span>
                    </div>
                    <SharedRequestFields draft={modelEditView.draft} inherited={false}
                      facts={metadata?.compatibility} extraBodySupported={extraBodySupported}
                      onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </div>
                </MoreGroup>
                {customPurpose === "chat" ? <MoreGroup title={t("modelConfig.modelSheet.compaction")}>
                  <div className="f-grid">
                    <SharedCompactionFields draft={modelEditView.draft} onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                    <div className="kv-row span2">
                      <span className="k">Remote Compaction</span>
                      <span className="v">
                        <button type="button" className={`switch${modelEditView.draft.rcEnabled ? " on" : ""}`} role="switch" aria-checked={modelEditView.draft.rcEnabled} onClick={() => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, rcEnabled: !modelEditView.draft.rcEnabled } })} />
                        <span className="desc">{t("modelConfig.remoteCompactionProviderDesc")}</span>
                      </span>
                    </div>
                    <RemoteCompactionFields draft={modelEditView.draft} inherited={false}
                      onChange={patch => setModelEdit({ ...modelEditView, draft: { ...modelEditView.draft, ...patch } })} />
                  </div>
                </MoreGroup> : null}
              </div>
            </details>
            <ModelSystemTemplateInspector context={context} selector={selector} visible={!modelEditLeaving && !!model} />
          </div>
          {foot(
            <button type="button" className="btn primary" disabled={saveDisabled} onClick={() => {
              if (!modelEditHost) return;
              const entry = entryFromCustomForm(modelEditHost.id || "provider-id", modelEditView.draft);
              if (!entry) {
                toast(t("modelConfig.pleaseFillModelId"));
                return;
              }
              const models = modelEditHost.models.slice();
              if (modelEditView.kind === "add") {
                if (models.some((m) => m.source === "custom" && m.id === entry.id)) {
                  toast(t("modelConfig.modelIdExists", { id: entry.id }));
                  return;
                }
                models.push(entry);
              } else {
                models[modelEditView.index] = entry;
              }
              const next = { ...modelEditHost, models };
              if (modelEditView.providerId) {
                close();
                void persistProviderDraft(next, modelEditView.kind === "add" ? t("modelConfig.addedModelToast") : t("modelConfig.savedModelToast"));
                return;
              }
              setEditor(next);
              setModelsTab("custom");
              close();
            }}>{modelEditView.kind === "add" ? t("modelConfig.saveModel") : t("modelConfig.saveChanges")}</button>,
          )}
        </>
      )}
    </div>
  </div>);
}
