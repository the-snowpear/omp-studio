import { useSecondaryOwner } from "./conversationWorkspace/secondaryOwner";
import { useOwnerState } from "./conversationWorkspace/SessionSurface";
import { secondaryRead } from "./conversationWorkspace/projectReads";
import { ProviderLimitField, useProviderLimits, type ProviderLimitEdit } from "./models/config/ProviderLimitField";
import { useProviderDiscovery } from "./models/config/useProviderDiscovery";
import "./styles/models-roles.css";
import { useListReorder } from "./models/useListReorder";
import { useExecutionTarget, useTargetMemory } from "./workspaces/ExecutionTargets";
import { useGatewayMenu, useGatewaySummary } from "./workspaces/ModelGateway";
import { previewGatewayProfile } from "./preview/modelGatewayPreview";
import { AppSelect } from "./AppSelect";
import { PageTabBar } from "./PageTabBar";
import { isOpenCodeProvider, NativeModelAccessPane } from "./models/NativeModelAccessPane";
import { NativeModelSignInStatus } from "./models/NativeModelSignInStatus";
import { modelServiceAvailable, useModelAuth } from "./models/useModelAuth";
import { ProviderDeprecation } from "./models/ProviderDeprecation";
import { ImageBudgetField } from "./models/config/ImageBudgetField";
import { ModelAvailabilityStrip } from "./models/ModelAvailabilityStrip";
import { loadRuntimeModels } from "./models/runtimeModels";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FormEvent, CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from "react";
import type { ClientBootstrap, AvailableModelRecord, ModelCatalogEntry, ConfigWriteResult, ModelConfigReadModel, ModelDiscoveryResult, ModelFallbackRevertPolicy, ModelProviderRecord, ModelRoleRecord, ModelRoleStorage, StudioClient } from "@omp-studio/client-contract";
import { draftProviderYamlNode, isModelEnvConfigName, modelAcceptsRole, nestedProviderYamlNode, providerDraftApi } from "@omp-studio/client-contract";
import { Brand, hasBrand } from "./brands";
import { ProviderIcon } from "./models/providerIcon/ProviderIcon";
import { providerIconStore } from "./models/providerIcon/providerIconStore";
import type { ProviderIconPref } from "./models/providerIcon/providerIconModel";
import { Icon } from "./icons";
import { useI18n } from "./i18n";
import { ToastHost } from "./ToastHost";
import { hostErrorMessage, waitReceipt } from "./hostError";
import { pageDir, pagePhaseClass, useDeferredKey, useDeferredPresence, useOverlayPresence } from "./pageTransition";
import { extractYamlMapEntry, mergeYamlMapEntry, parseStructured, readYamlMapEntryNode, serializeYamlValue } from "./structured-editor/parse";
import { lazyPanel } from "./DeferredPanel";
import { usePreviewMode } from "./preview/PreviewContext";
import { getModelAuthTypes } from "./models/config/modelOptions";
import { MODEL_PURPOSES, PROVIDER_STARTERS, PURPOSE_ICON, PURPOSE_KIND, apiTypesFor, baseUrlLacksVersion, defaultApiFor, effectiveModelApi, kindFor, modelProtocolIssue, modelPurpose, providerPurpose, providerRequestLines, purposeCounts, type ModelPurpose, type ProviderStarter } from "./models/config/modelPurpose";
import { PurposeChip, usePurposeLabel } from "./models/config/PurposeControls";
import { motionReduced } from "./motion";
import { takeModelConfigIntent as takeIntent, type McTab } from "./pageIntents";
import { setModelConfigDirty } from "./models/modelConfigState";
import { ROLE_ICONS, ROLE_TINTS, groupModelsByProvider, fmtK } from "./models/modelPresentation";
import { type Draft, type ModelEditState, type ModelRoleDraft, type ModelsTab, type TestResultView } from "./models/config/types";
import { mergeProviderOrder, permuteVisible, readProviderOrder, sameOrder, sortProviders, writeProviderOrder } from "./models/config/providerOrder";
import { applyRoleSelector, roleModels } from "./models/modelSelector";
import { assignedRoleIds, blankCustomForm, blankDraft, blankOverrideForm, draftFromPreset, draftFromProvider, draftsEqual, editorTestSecret, previewProviderFromDraft, providerUpsertFromDraft, readModelRoles, roleAssignDiff, roleAssignModCount, rolePrimaryUpdates, roleSelector, roleThinkingUi, rolesEqual, sameStringList, withPreviewLogin, withRoleModel, withRolePrimaryUpdates } from "./models/config/drafts";
import { SOURCE_GROUP, STATUS_META, formatPresetDesc, formatPresetGroup, formatPresetName, formatProviderStatusDetail, formatRoleDesc } from "./models/config/presentation";
import { runProbe, runTest, runWrite } from "./models/config/commands";
import { AuthTypeSelect, DiscoveryResultBlock, ModelCaps, ModelOverrideRules, ProviderTestRow, useDiscardConfirm } from "./models/config/ProviderControls";
import { FetchedModelsPanel } from "./models/config/FetchedModelsPanel";
import { RoleAssignControl, RoleModelPicker, RoleStorageControls, RoleThinkingSeg } from "./models/config/RoleControls";
import { useSessionModelRoles } from "./models/config/useSessionModelRoles";
import { ProviderEngineFields, ProviderEngineStatus, RuntimeProviderIcon } from "./models/config/ProviderEngineFields";

export { modelConfigHasUnsavedChanges } from "./models/modelConfigState";

export { ModelPickCaps, ProviderGlyph, ROLE_ICONS, ROLE_TINTS, groupModelsByProvider, type ModelPickItem } from "./models/modelPresentation";

/* Written in tab-strip order: a tab swap travels the way the strip reads. */
const TAB_BUTTON_ID: Record<McTab, string> = {
  providers: "mcTabProviders",
  roles: "mcTabRoles",
  subagents: "mcTabSubagents",
  websearch: "mcTabWebSearch",
  presets: "mcTabPresets",
  accounts: "mcTabAccounts",
};
const mcTabRank = (tab: McTab): number => Object.keys(TAB_BUTTON_ID).indexOf(tab);

type ModelPageProps = { modelCatalogRevision?: number | undefined; capabilities?: ClientBootstrap["capabilityManifest"] | undefined; client: StudioClient; sessionId?: string | undefined; workspaceId?: string | undefined; runtimeAvailable?: boolean };

type Demo = typeof import("./preview/modelPage");
const PreviewModels = lazyPanel(async () => {
  const demo = await import("./preview/modelPage");
  return { default: (props: ModelPageProps) => <ModelContent {...props} demo={demo} /> };
});

export function ModelConfigPage(props: ModelPageProps) {
  const { preview } = usePreviewMode();
  return preview ? <PreviewModels {...props} /> : <ModelContent {...props} />;
}

/** The editor continues to use the local client. Only this status follows the execution target. */
function TargetModelAccess() {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const target = useExecutionTarget();
  const gateway = useGatewayMenu();
  const [demo] = useTargetMemory<{ kind: "ssh" | "wsl"; name: string } | null>("preview-execution-target", () => null);
  const profile = preview ? demo && previewGatewayProfile(demo.name, demo.name, demo.kind)
    : target.inventory.profiles.find(row => row.id === target.id);
  const status = preview ? undefined : target.inventory.statuses.find(row => row.id === target.id);
  const summary = useGatewaySummary(profile?.id ?? "", status);
  if (!profile || (!preview && !status?.gateway?.length)) return null;
  return <div className="mc-gateway-summary">
    <Icon name="server" extra="sm" /><strong>{profile.name}</strong>
    <span>{t("modelGateway.short")} · {summary}</span>
    {preview && marks && <span className="chip xs">{t("modelGateway.demo")}</span>}
    <button type="button" className="btn small outline" onClick={() => gateway.open(profile)}>{t("modelGateway.manage")}</button>
  </div>;
}

function ModelContent({ client, sessionId, workspaceId, runtimeAvailable = false, modelCatalogRevision, capabilities, demo }: ModelPageProps & { demo?: Demo }) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const [openFrontier, setOpenFrontier] = useState(false);
  const [tab, setTab] = useState<McTab>("providers");
  const { shown: shownTab, phase: tabPhase, dir: tabDir } = useDeferredKey(tab, mcTabRank);
  const [visited, setVisited] = useState<ReadonlySet<McTab>>(() => new Set([shownTab]));
  if (!visited.has(shownTab)) setVisited(new Set([...visited, shownTab]));
  /* First paint must not play tabpanel page-in: it stacks on the shell/page-body
     translateY and Chromium flashes native placeholder glyphs at the wrong size.
     Arm only after a real tab change, same idea as useDeferredPresence `live`.
     useDeferredKey now reports "out" on the click paint, so the outgoing panel
     gets page-out rather than a one-frame page-in flash. */
  const tabMotionLive = useRef(false);
  if (!Object.is(tab, shownTab)) tabMotionLive.current = true;
  /* Tabs are siblings, so the swap runs sideways (data-page-axis) in strip order. */
  const tabPanelMotion = (id: McTab) => (shownTab === id && tabMotionLive.current
    ? { className: pagePhaseClass(tabPhase), "data-page-axis": "x", "data-page-dir": pageDir(tabDir) }
    : {});
  const modelContext = useMemo(() => ({ client, sessionId, available: runtimeAvailable, capabilities }), [client, sessionId, runtimeAvailable, capabilities]);
  const [nativeProvider, setNativeProvider] = useState("");

  const modelRead = useMemo(() => secondaryRead(client, "models.get", { workspaceId, sessionId, locale: resolvedLanguage, key: [runtimeAvailable, modelCatalogRevision] }, { revalidate: true }),
    [client, workspaceId, sessionId, preview ? undefined : resolvedLanguage, runtimeAvailable, preview ? undefined : modelCatalogRevision]);
  const owner = useSecondaryOwner(client, workspaceId, sessionId, preview);
  const [runtimeModels, setRuntimeModels] = useOwnerState<AvailableModelRecord[]>(owner, []);
  const [data, setData] = useOwnerState<ModelConfigReadModel | null>(owner, () => preview ? demo!.createPreviewModelConfig(zh) : modelRead.peek() ?? null);
  const [, updatePricingClock] = useState(0);
  const timedPricing = useMemo(() => data?.providers.some(provider => provider.models.some(model => model.pricing?.timeBased))
    || data?.availableModels.some(model => model.pricing?.timeBased), [data]);
  useEffect(() => {
    if (!timedPricing) return;
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (!document.hidden) timer = window.setInterval(() => updatePricingClock(tick => tick + 1), 60_000);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [timedPricing]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sourceFilter, setSourceFilter] = useState<"all" | "native" | "third">("all");
  const [purposeFilter, setPurposeFilter] = useState<ModelPurpose | "all">("all");
  const discard = useDiscardConfirm();
  /** Purpose picked for the provider being edited; null derives it from the API. */
  // How a new provider started (a purpose starter); presets track presetSel instead.
  const [editorStart, setEditorStart] = useState<ModelPurpose | null>(null);
  const [startExpanded, setStartExpanded] = useState(false);
  const purposeLabel = usePurposeLabel();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const limitEdit = useRef<ProviderLimitEdit>(null);
  const [providerLimitDirty, setProviderLimitDirty] = useState(false);
  const providerLimits = useProviderLimits(client, sessionId, workspaceId, runtimeAvailable, capabilities, preview);
  const [editorState, setEditor] = useState<Draft | null>(null);
  const loginSurface = tab === "providers" && editorState ? `editor:${editorState.id}:${editorState.authType}` : tab;
  const nativeAuth = useModelAuth(modelContext, preview, shownTab === "providers" || shownTab === "accounts" || shownTab === "roles", loginSurface);
  const [showKey, setShowKey] = useState(false);
  const { shown: editor, phase: editorPhase, live: editorLive, dir: editorDir } = useDeferredPresence(editorState);
  const [budgetDraft, setBudgetDraft] = useState<string | null>(null);
  const [modelsYmlDraft, setModelsYmlDraft] = useState<string | null>(null);
  const [configYmlDraft, setConfigYmlDraft] = useOwnerState<string | null>(owner, null);
  const [providerBaseline, setProviderBaseline] = useState<Draft | null>(null);
  const [roleBaseline, setRoleBaseline] = useOwnerState<ModelRoleRecord | null>(owner, null);
  const [editExisting, setEditExisting] = useState(false);
  /** A new provider's icon choice waits for the first save, since its id can still change. */
  const [pendingIcon, setPendingIcon] = useState<ProviderIconPref | null>(null);
  const iconStore = providerIconStore(preview);
  const [presetOpen, setPresetOpen] = useState(false);
  const [presetQuery, setPresetQuery] = useState("");
  const [presetSel, setPresetSel] = useState<string | null>(null);
  const [roleId, setRoleId] = useOwnerState<string | null>(owner, null);
  const [roleDraftState, setRoleDraft] = useOwnerState<ModelRoleRecord | null>(owner, null);
  const { shown: roleDraft, phase: rolePhase, live: roleLive, dir: roleDir } = useDeferredPresence(roleDraftState);
  const [assignSel, setAssignSel] = useOwnerState<string | null>(owner, null);
  const [assignPopSel, setAssignPopSel] = useOwnerState<string | null>(owner, null);
  const [assignModCounts, setAssignModCounts] = useOwnerState<Record<string, number>>(owner, {});
  const [roleAssignDraft, setRoleAssignDraft] = useOwnerState<Record<string, string[]>>(owner, {});
  const [agentIntent, setAgentIntent] = useState<string | undefined>(undefined);
  const [accountPoolsDirty, setAccountPoolsDirty] = useState(false);
  const [templateDraftDirty, setSystemTemplatesDirty] = useState(false);
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const systemTemplatesDirty = templateDraftDirty || instructionsDirty;
  const [webSearchDirty, setWebSearchDirty] = useState(false);
  const [agentCount, setAgentCount] = useState(preview ? demo!.createPreviewAgentDefinitions(undefined, zh).agents.length : 0);
  const [testResult, setTestResult] = useState<TestResultView | null>(null);
  const [testing, setTesting] = useState<Set<string>>(() => new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [cycleEdit, setCycleEdit] = useState(false);
  const [cycleDraft, setCycleDraft] = useState<string[]>([]);
  const [orderEdit, setOrderEdit] = useState(false);
  const [orderDraft, setOrderDraft] = useState<string[]>([]);
  const [probeResult, setProbeResult] = useState<ModelDiscoveryResult | null>(null);
  const [probing, setProbing] = useState<Set<string>>(() => new Set());
  const [catalogUpdating, setCatalogUpdating] = useState(false);
  const [availabilityRefreshing, setAvailabilityRefreshing] = useOwnerState(client, false);
  const [createRoleOpen, setCreateRoleOpen] = useState(false);
  const [newRole, setNewRole] = useState({ id: "", name: "", desc: "" });
  const [fallbackDraft, setFallbackDraft] = useOwnerState<string[] | null>(owner, null);
  const [revertPolicyDraft, setRevertPolicyDraft] = useOwnerState<ModelFallbackRevertPolicy | null>(owner, null);
  const [modelsTab, setModelsTab] = useState<ModelsTab>("custom");
  const [modelEdit, setModelEdit] = useState<ModelEditState | null>(null);
  const { shown: modelEditView, leaving: modelEditLeaving } = useOverlayPresence(modelEdit);
  const [realDisplayOrder, setRealDisplayOrder] = useState<string[]>(() => readProviderOrder());
  const [previewDisplayOrder, setPreviewDisplayOrder] = useState<string[]>([]);
  const displayOrder = preview ? previewDisplayOrder : realDisplayOrder;
  const { fetching, fetchDetail, setFetchDetail, candidates, setCandidates, onFetchModels, importCandidates } = useProviderDiscovery({ client, editorState, catalogVersion: data?.catalog?.version, setEditor, setModelsTab, toast: text => setFlash(text) });
  const loaded = useRef(false);
  const refreshEpoch = useRef(0);
  const testEpochRef = useRef(0);
  const testSeqRef = useRef<Map<string, number>>(new Map());
  const probeSeqRef = useRef<Map<string, number>>(new Map());
  const zhRef = useRef(zh);
  zhRef.current = zh;
  const editorIdRef = useRef<string | null>(null);
  editorIdRef.current = editorState ? editorState.id : null;
  const orderRef = useRef(displayOrder);
  orderRef.current = displayOrder;
  const { listRef, draggingId, dragPhase, onPointerDown: onProviderDragPointerDown } = useListReorder({
    order: displayOrder, selector: ".pv-card", gap: 8, sortingClass: "is-pv-sorting",
    onReorder(from, to, visible) {
      const nextVisible = visible.slice();
      const [moved] = nextVisible.splice(from, 1);
      if (!moved) return;
      nextVisible.splice(to, 0, moved);
      const nextOrder = permuteVisible(orderRef.current, visible, nextVisible);
      if (sameOrder(nextOrder, orderRef.current)) return;
      orderRef.current = nextOrder;
      if (preview) {
        setPreviewDisplayOrder(nextOrder);
      } else {
        setRealDisplayOrder(nextOrder);
        writeProviderOrder(nextOrder, false);
      }
    },
  });

  const refresh = useCallback(async () => {
    const generation = ++refreshEpoch.current;
    if (preview) {
      const fixture = demo!.createPreviewModelConfig(zhRef.current);
      providerIconStore(true).remember(fixture.providers);
      setData(fixture);
      setAgentCount(demo!.createPreviewAgentDefinitions(undefined, zhRef.current).agents.length);
      setLoadError(null);
      return;
    }
    try {
      void client.query("agents.definitions.get", {}).then(defs => {
        if (generation === refreshEpoch.current) setAgentCount(defs.agents.length);
      }).catch(() => { /* The badge is optional. */ });
      const next = await modelRead.refresh();
      if (generation !== refreshEpoch.current) return;
      providerIconStore(false).remember(next.providers);
      setData(next);
      setLoadError(next.unavailableReason ?? null);
      // A stale display entry must not start a second legacy pagination loop.
      if (runtimeAvailable && next.availability?.status === "unverified") {
        const current = () => generation === refreshEpoch.current;
        void loadRuntimeModels(client, current).then(rows => {
          if (current()) setRuntimeModels(rows);
        }).catch(() => { if (current()) setRuntimeModels([]); });
      } else {
        setRuntimeModels(rows => rows.length ? [] : rows);
      }
    } catch (error) {
      if (generation !== refreshEpoch.current) return;
      setLoadError(hostErrorMessage(error, "models.get failed"));
    }
  }, [client, preview, modelRead, demo, runtimeAvailable, owner]);

  // A manual refresh can attach a Runtime to a draft before the receipt arrives.
  // Re-read the now-current session, not an earlier preload or in-flight snapshot.
  const currentRead = useRef<{ client: StudioClient; reload: () => Promise<void> } | null>(null);
  useLayoutEffect(() => {
    currentRead.current = { client, reload: () => { modelRead.invalidate(); return refresh(); } };
    return () => { currentRead.current = null; };
  }, [client, modelRead, refresh]);

  // Cold-start ordering: models.get can run before the selected session or
  // the Runtime snapshot exist; the Host then answers with the honest
  // unverified read (configuration visible, model list empty) that would
  // otherwise persist until the page is reopened. Re-run the read when the
  // session or Runtime readiness changes so the model list fills in on its
  // own, and re-read on session switches (the catalog is per-workspace).
  useEffect(() => {
    void refresh();
    return () => {
      refreshEpoch.current += 1;
    };
  }, [refresh, sessionId, runtimeAvailable]);

  useEffect(() => {
    if (!editorState) setPendingIcon(null);
  }, [editorState]);

  useEffect(() => () => {
    testEpochRef.current += 1;
  }, []);
  const previewMutatedRef = useRef(false);
  const previewZhRef = useRef(zh);
  useEffect(() => {
    if (!preview) return;
    if (previewZhRef.current === zh) return;
    const prevLocalized = demo!.createPreviewModelConfig(previewZhRef.current);
    previewZhRef.current = zh;
    const localized = demo!.createPreviewModelConfig(zh);
    setAgentCount(demo!.createPreviewAgentDefinitions(undefined, zh).agents.length);
    setData((current) => {
      if (!current || !previewMutatedRef.current) return localized;
      const prevProviderById = new Map(prevLocalized.providers.map((item) => [item.id, item]));
      const nextProviderById = new Map(localized.providers.map((item) => [item.id, item]));
      const prevRoleById = new Map(prevLocalized.roles.map((item) => [item.id, item]));
      const nextRoleById = new Map(localized.roles.map((item) => [item.id, item]));
      const nextLoginById = new Map((localized.loginProviders ?? []).map((item) => [item.id, item]));
      return {
        ...current,
        presets: localized.presets,
        ...(localized.runtimeEffectHint !== undefined ? { runtimeEffectHint: localized.runtimeEffectHint } : {}),
        ...(current.loginProviders ? {
          loginProviders: current.loginProviders.map((lp) => {
            const loc = nextLoginById.get(lp.id);
            return loc ? { ...loc, authenticated: lp.authenticated } : lp;
          }),
        } : {}),
        providers: current.providers.map((prov) => {
          const prevLoc = prevProviderById.get(prov.id);
          const nextLoc = nextProviderById.get(prov.id);
          if (!prevLoc || !nextLoc) return prov;
          return {
            ...prov,
            ...(prov.name === prevLoc.name ? { name: nextLoc.name } : {}),
            ...(prov.statusDetail !== undefined && prov.statusDetail === prevLoc.statusDetail && nextLoc.statusDetail !== undefined
              ? { statusDetail: nextLoc.statusDetail }
              : {}),
          };
        }),
        roles: current.roles.map((role) => {
          const prevLoc = prevRoleById.get(role.id);
          const nextLoc = nextRoleById.get(role.id);
          if (!prevLoc || !nextLoc) return role;
          return {
            ...role,
            ...(role.desc === prevLoc.desc ? { desc: nextLoc.desc } : {}),
            ...(role.issue && prevLoc.issue && nextLoc.issue && role.issue.detail === prevLoc.issue.detail
              ? { issue: { ...role.issue, detail: nextLoc.issue.detail } }
              : {}),
          };
        }),
      };
    });
  }, [preview, zh]);

  const hasProviderEditor = editorState !== null;
  const hasRoleEditor = roleDraftState !== null;

  useEffect(() => {
    if (!hasProviderEditor) {
      setEditorStart(null);
      setStartExpanded(false);
      setProviderBaseline(null);
      setModelsYmlDraft(null);
      setModelEdit(null);
      setProbeResult(null);
      setFetchDetail(null);
      setCandidates(null);
    }
  }, [hasProviderEditor]);

  useEffect(() => {
    if (editorState && providerBaseline === null) setProviderBaseline(editorState);
  }, [editorState, providerBaseline]);

  useEffect(() => {
    if (!editorState) return;
    setModelsYmlDraft(null);
    setFetchDetail(null);
    setCandidates(null);
    setProbeResult(null);
    setTestResult((prev) => (prev?.source === "editor" ? null : prev));
    const hasCatalog = editorState.models.some((m) => m.source === "catalog" || m.source === "extension");
    if (editorState.discoveryType) setModelsTab("discovery");
    else if (hasCatalog) setModelsTab("catalog");
    else setModelsTab("custom");
  }, [editorState?.id]);

  useEffect(() => {
    if (!hasRoleEditor) {
      setRoleBaseline(null);
      setConfigYmlDraft(null);
      setFallbackDraft(null);
      setRevertPolicyDraft(null);
    }
  }, [hasRoleEditor]);

  useEffect(() => {
    if (roleDraftState && roleBaseline === null) setRoleBaseline(roleDraftState);
  }, [roleDraftState, roleBaseline]);

  useEffect(() => {
    setConfigYmlDraft(null);
  }, [roleDraftState?.id]);

  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    const intent = takeIntent();
    if (!intent) return;
    if (intent.tab === "roles" || intent.role || intent.assign) setTab("roles");
    if (intent.tab === "subagents" || intent.agent) setTab("subagents");
    if (intent.tab === "websearch") setTab("websearch");
    if (intent.tab === "presets" || intent.tab === "accounts") setTab(intent.tab);
    if (intent.frontier) setOpenFrontier(true);
    if (intent.edit || intent.frontier) {
      setTab("providers");
    }
    if (intent.assign) setAssignSel(intent.assign);
    if (intent.role) setRoleId(intent.role);
    if (intent.agent) setAgentIntent(intent.agent);
  }, []);

  useEffect(() => {
    if (editorState) return;
    setAssignPopSel(null);
    setRoleAssignDraft({});
  }, [editorState]);

  const roleCandidates = useMemo(() => data ? roleModels(data, runtimeModels) : [], [data, runtimeModels]);
  const sessionRoles = useSessionModelRoles(modelContext, owner, data, roleCandidates);
  const { sessionOnly, storage } = sessionRoles;
  const roleBlocked = busy || sessionRoles.disabled;
  const scopeLabel = sessionOnly ? (zh ? "当前会话" : "Session") : storage === "project" ? t("modelConfig.projectScope") : t("modelConfig.globalScope");
  const roleHint = sessionRoles.blocked ?? sessionRoles.pinnedReason ?? (sessionOnly
    ? sessionRoles.preset
      ? (zh ? `使用预设 ${sessionRoles.preset}。角色更改仅保存在此会话，不改写预设。` : `Using preset ${sessionRoles.preset}. Role edits stay in this session without changing the preset.`)
      : storage !== "session"
        ? (zh ? "此会话仍有角色覆盖。逐项恢复后，新的更改将使用所选存储位置。" : "This session still has overrides. Restore them to use the selected storage for new edits.")
        : (zh ? "角色更改与预设切换只影响此会话，恢复会话时会保留。" : "Role edits and preset switches stay with this session, including when you resume it.")
    : undefined);
  useEffect(() => {
    if (!data || !roleId || roleDraft || sessionRoles.disabled) return;
    const role = sessionRoles.roles.find((item) => item.id === roleId);
    if (role) setRoleDraft({ ...role });
  }, [data, roleId, roleDraft, sessionRoles.roles, sessionRoles.disabled]);

  const providers = data?.providers ?? [];
  const roles = useMemo<ModelRoleRecord[]>(() => sessionRoles.roles.map(role => {
    if (role.issue?.kind === "model-missing" && runtimeModels.some(model => model.selector === role.primary)) {
      const { issue: _cacheIssue, ...nativeAvailableRole } = role;
      return nativeAvailableRole;
    }
    return role;
  }), [sessionRoles.roles, runtimeModels]);
  const [credentialCount, setWebSearchReadyCount] = useState<number>();
  const webSearchReadyCount = credentialCount ?? data?.webSearch.providers.filter(provider => provider.credentialFree || provider.hasCredential).length ?? 0;
  const presets = data?.presets ?? [];
  const modelEditListProvider = modelEditView?.providerId
    ? providers.find((item) => item.id === modelEditView.providerId)
    : undefined;
  const modelEditHost = modelEditView?.providerId
    ? (modelEditListProvider ? draftFromProvider(modelEditListProvider) : null)
    : editor;

  useEffect(() => {
    if (!data) return;
    const ids = data.providers.map((item) => item.id);
    if (preview) {
      setPreviewDisplayOrder((prev) => {
        const merged = mergeProviderOrder(ids, prev);
        return sameOrder(merged, prev) ? prev : merged;
      });
      return;
    }
    setRealDisplayOrder((prev) => {
      const merged = mergeProviderOrder(ids, prev);
      if (sameOrder(merged, prev)) return prev;
      writeProviderOrder(merged, false);
      return merged;
    });
  }, [data, preview]);


  const orderedProviders = useMemo(() => sortProviders(providers, displayOrder), [providers, displayOrder]);
  /** Purposes each provider serves: its models', or the API's when it lists none yet. */
  const providerPurposes = useMemo(() => new Map(providers.map((item) => {
    const counts = purposeCounts(item.models, item.api);
    return [item.id, counts.length || !item.api ? counts : [[providerPurpose(item.api), 0] as [ModelPurpose, number]]] as const;
  })), [providers]);
  const presentPurposes = useMemo(() => MODEL_PURPOSES.filter((purpose) => [...providerPurposes.values()].some((rows) => rows.some(([p]) => p === purpose))), [providerPurposes]);
  useEffect(() => {
    if (purposeFilter !== "all" && !presentPurposes.includes(purposeFilter)) setPurposeFilter("all");
  }, [presentPurposes, purposeFilter]);
  const filtered = orderedProviders.filter((item) => {
    const q = query.trim().toLowerCase();
    const matchesQuery = !q || item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q);
    const matchesSource = sourceFilter === "all" || SOURCE_GROUP(item.source) === sourceFilter;
    const matchesPurpose = purposeFilter === "all" || (providerPurposes.get(item.id) ?? []).some(([p]) => p === purposeFilter);
    return matchesQuery && matchesSource && matchesPurpose;
  });
  /** Roles a model may take: the native role/kind rule, plus any it already holds. */
  const rolesForModel = (model: { readonly kind?: ModelCatalogEntry["kind"]; readonly api?: string | undefined; readonly webSearch?: string | undefined }, providerApi: string, selector: string) => {
    const implied = PURPOSE_KIND[modelPurpose(model, providerApi)];
    const kind = model.kind ?? (implied || undefined);
    return roles.filter((role) => role.primary === selector || modelAcceptsRole(role.id, { ...(kind ? { kind } : {}), ...(model.webSearch ? { webSearch: model.webSearch } : {}) }));
  };
  const availability = preview ? demo!.previewModelAvailability(data?.availableModels.length ?? 0) : data?.availability;
  const catalogComplete = availability?.status === "verified" && availability.source === "runtime" && !availability.truncated;
  const availCount = catalogComplete ? providers.filter(item => item.enabled && item.status === "available").length : undefined;
  const roleIssues = roles.filter((role) => role.issue).length;

  const toast = (text: string) => {
    setFlash(text);
  };

  const modelsYmlSource = data?.generatedModelsYml || "providers: {}\n";
  const configYmlSource = data?.generatedConfigYml || "modelRoles: {}\n";
  const providerYamlId = editorState?.id.trim() ?? "";
  const roleYamlId = roleDraftState?.id.trim() ?? "";
  const modelsYmlSliceSource = providerYamlId
    ? extractYamlMapEntry(modelsYmlSource, ["providers", providerYamlId], {})
    : "";
  const configYmlSliceSource = roleYamlId
    ? extractYamlMapEntry(configYmlSource, ["modelRoles", roleYamlId], "")
    : "";
  const providerYamlNodeValue = useMemo(
    () => (providerYamlId
      ? nestedProviderYamlNode(readYamlMapEntryNode(modelsYmlSource, ["providers", providerYamlId]))
      : undefined),
    [modelsYmlSource, providerYamlId],
  );
  const providerFormDirty = Boolean(
    editorState && providerBaseline && !draftsEqual(editorState, providerBaseline),
  );
  const roleFormDirty = Boolean(
    roleDraftState && roleBaseline && !rolesEqual(roleDraftState, roleBaseline),
  );
  // The auth type the provider was loaded with resolves what a redacted
  // "********" apiKey hides; the read model reflects the file as last saved.
  const storedAuthType = providers.find((item) => item.id === providerYamlId)?.auth.type;
  // The card shows what the save would write: while the form carries unsaved
  // edits, the slice is derived from the form instead of from the file. The card
  // is read-only in that state, so the form and a hand edit never fight over the
  // same slice.
  const modelsYmlFormSlice = useMemo(
    () => providerFormDirty && editorState && providerYamlId
      ? serializeYamlValue({ [providerYamlId]: draftProviderYamlNode(editorState, providerYamlNodeValue, storedAuthType) })
      : null,
    [providerFormDirty, editorState, providerYamlId, providerYamlNodeValue, storedAuthType],
  );
  const configYmlFormSlice = useMemo(
    () => roleFormDirty && roleDraftState && roleYamlId
      ? roleDraftState.primary ? serializeYamlValue({ [roleYamlId]: roleSelector(roleDraftState) }) : ""
      : null,
    [roleFormDirty, roleDraftState, roleYamlId],
  );
  // The card is driven by the form while the form carries unsaved edits: it is
  // read-only by construction, not merely reported as such.
  const providerCardLocked = providerFormDirty;
  const roleCardLocked = roleFormDirty;
  const modelsYmlSlice = modelsYmlFormSlice ?? modelsYmlSliceSource;
  const configYmlSlice = configYmlFormSlice ?? configYmlSliceSource;
  // A hand draft entered before the form went dirty is parked, not applied:
  // the form owns the slice, so display and save follow the same value. The
  // parked draft resurfaces only if the form returns to its baseline.
  const modelsYmlHandDraft = providerCardLocked ? null : modelsYmlDraft;
  const configYmlHandDraft = roleCardLocked ? null : configYmlDraft;
  const modelsYmlValue = modelsYmlHandDraft ?? modelsYmlSlice;
  const configYmlValue = configYmlHandDraft ?? configYmlSlice;
  /** A live hand edit of the card: a draft that actually differs from the slice. */
  const modelsYmlEdited = modelsYmlHandDraft !== null && modelsYmlHandDraft !== modelsYmlSlice;
  const configYmlEdited = configYmlHandDraft !== null && configYmlHandDraft !== configYmlSlice;
  const modelsYmlDirty = modelsYmlEdited;
  const configYmlDirty = configYmlEdited;
  const fallbackDirty = Boolean(
    roleDraftState && (
      (fallbackDraft !== null && !sameStringList(fallbackDraft, data?.fallbackChains[roleDraftState.id] ?? data?.fallbackChains[roleDraftState.primary] ?? []))
      || (revertPolicyDraft !== null && revertPolicyDraft !== (data?.fallbackRevertPolicy ?? "cooldown-expiry"))
    ),
  );
  const ymlCardsDirty = budgetDraft !== null || providerFormDirty || roleFormDirty || modelsYmlEdited || configYmlEdited || fallbackDirty;

  useEffect(() => {
    setModelConfigDirty(ymlCardsDirty || providerLimitDirty || accountPoolsDirty || systemTemplatesDirty || webSearchDirty);
    return () => {
      setModelConfigDirty(false);
    };
  }, [ymlCardsDirty, providerLimitDirty, accountPoolsDirty, systemTemplatesDirty, webSearchDirty]);

  const mutateLocal = (recipe: (current: ModelConfigReadModel) => ModelConfigReadModel) => {
    if (preview) previewMutatedRef.current = true;
    setData(current => current ? recipe(current) : current);
  };

  const mergeContentHash = (hash: string | undefined) => {
    if (!hash) return;
    mutateLocal((current) => ({ ...current, contentHash: hash }));
  };

  const saveImageBudget = async (value: number | "off" | null) => {
    if (!data) return;
    if (preview) {
      mutateLocal(current => {
        const { fallbackImageCountBudget: _, ...rest } = current;
        const parsed = parseStructured("yaml", current.generatedModelsYml);
        const yaml = { ...(parsed.ok ? parsed.value as Record<string, unknown> : {}) };
        if (value === null) delete yaml.fallbackImageCountBudget;
        else yaml.fallbackImageCountBudget = value;
        return { ...rest, ...(value === null ? {} : { fallbackImageCountBudget: value }), generatedModelsYml: serializeYamlValue(yaml) };
      });
      setBudgetDraft(null);
      if (marks) toast(t("modelConfig.demoYamlUpdated"));
      return;
    }
    const epoch = refreshEpoch.current;
    setBusy(true);
    try {
      const result = await runWrite(client, "models.yml.write", {
        fallbackImageCountBudget: value,
        ...(data.contentHash ? { expectedHash: data.contentHash } : {}),
      });
      if (epoch !== refreshEpoch.current) return;
      setBudgetDraft(null);
      toast(result.message ?? t("modelConfig.modelsYmlWritten"));
      await refresh();
    } catch (error) {
      if (epoch === refreshEpoch.current) toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const persistModelsYml = async (text: string, overlayForm: boolean, close: boolean): Promise<boolean> => {
    if (!providerYamlId) {
      toast(t("modelConfig.fillProviderId"));
      return false;
    }
    const merged = mergeYamlMapEntry(modelsYmlSource, ["providers", providerYamlId], text);
    if (!merged.ok) {
      toast(merged.message);
      return false;
    }
    const parsed = parseStructured("yaml", merged.text, false);
    if (!parsed.ok) {
      toast(parsed.message);
      return false;
    }
    const fullText = merged.text;
    const draft = editorState;
    if (overlayForm && (!draft || !draft.id.trim() || !draft.name.trim())) {
      toast(t("modelConfig.nameAndIdRequired"));
      return false;
    }
    if (preview) {
      mutateLocal((current) => {
        const next = { ...current, generatedModelsYml: fullText };
        if (overlayForm && draft) {
          const record = previewProviderFromDraft(draft);
          return { ...next, providers: [...current.providers.filter((item) => item.id !== record.id), record] };
        }
        return next;
      });
      if (overlayForm && draft) setProviderBaseline(draft);
      if (!editExisting && overlayForm && draft && pendingIcon) iconStore.setPref(draft.id.trim(), pendingIcon);
      setModelsYmlDraft(null);
      if (close) setEditor(null);
      if (marks) toast(t("modelConfig.demoYamlUpdated"));
      return true;
    }
    setBusy(true);
    try {
      const overlay = overlayForm && draft ? providerUpsertFromDraft(draft) : undefined;
      const result = await runWrite(client, "models.yml.write", {
        text: fullText,
        ...(data?.contentHash ? { expectedHash: data.contentHash } : {}),
        ...(overlay ? { overlay } : {}),
      });
      toast(result.message ?? t("modelConfig.modelsYmlWritten"));
      if (!editExisting && overlayForm && draft && pendingIcon) iconStore.setPref(draft.id.trim(), pendingIcon);
      setModelsYmlDraft(null);
      if (overlayForm && draft) setProviderBaseline(draft);
      mergeContentHash(result.contentHash);
      if (close) setEditor(null);
      await refresh();
      return true;
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const persistConfigYml = async (text: string, overlayForm: boolean, close: boolean, refreshAfter = true): Promise<boolean> => {
    if (!roleYamlId) {
      toast(t("modelConfig.roleIdRequired"));
      return false;
    }
    const merged = mergeYamlMapEntry(configYmlSource, ["modelRoles", roleYamlId], text);
    if (!merged.ok) {
      toast(merged.message);
      return false;
    }
    const parsed = parseStructured("yaml", merged.text, false);
    if (!parsed.ok) {
      toast(parsed.message);
      return false;
    }
    const rolesMap = readModelRoles(parsed.value);
    const draft = roleDraftState;
    if (overlayForm && draft) {
      if (!draft.primary) delete rolesMap[roleYamlId];
      else rolesMap[roleYamlId] = roleSelector(withRoleModel(
        { ...draft, id: roleYamlId },
        draft.primary,
        (data?.availableModels ?? []).find((item) => item.selector === draft.primary),
      ));
    }
    if (preview) {
      mutateLocal((current) => {
        const roles = current.roles.map((role) => {
          const selector = rolesMap[role.id];
          if (selector) return applyRoleSelector(role, selector, roleCandidates);
          if (!role.primary) return role;
          const { issue: _ignored, thinking: _thinking, ...rest } = role;
          return { ...rest, primary: "" };
        });
        const generatedConfigYml = overlayForm
          ? `modelRoles:\n${roles
              .filter((role) => role.primary)
              .map((role) => `  ${role.id}: ${roleSelector(role)}`)
              .join("\n")}${roles.some((role) => role.primary) ? "\n" : ""}`
          : merged.text;
        return { ...current, roles, generatedConfigYml };
      });
      if (overlayForm && draft) setRoleBaseline(draft);
      setConfigYmlDraft(null);
      if (close) {
        setRoleDraft(null);
        setRoleId(null);
      }
      if (marks) toast(t("modelConfig.demoRoleYamlUpdated"));
      return true;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.roles.write", { roles: rolesMap });
      toast(result.message ?? t("modelConfig.savedToConfigYml"));
      setConfigYmlDraft(null);
      if (overlayForm && draft) setRoleBaseline(draft);
      if (close) {
        setRoleDraft(null);
        setRoleId(null);
      }
      if (refreshAfter) await refresh();
      return true;
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const saveProvider = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!editorState) return;
    if (!editorState.id.trim() || !editorState.name.trim()) {
      toast(t("modelConfig.nameAndIdRequired"));
      return;
    }
    if (editorIssues.length > 0) {
      toast(editorIssues[0]!);
      return;
    }
    if (editorState.authType === "env" && editorState.envName.trim() && !isModelEnvConfigName(editorState.envName.trim())) {
      toast(t("modelConfig.envNameInvalid"));
      return;
    }
    if (editorState.authType === "command" && !editorState.command.trim() && !editExisting) {
      toast(t("modelConfig.fillSecretCommand"));
      return;
    }
    const roleUpdates = rolePrimaryUpdates(roles, roleAssignDraft);
    if (limitEdit.current?.dirty) {
      if (!await limitEdit.current.save()) return;
      if (!modelsYmlDirty && !providerFormDirty && !roleUpdates.length) { setEditor(null); return; }
    }
    // A hand-edited card or an unsaved form both go through the YAML write: the
    // form's model list, overrides and advanced fields only reach models.yml
    // when the overlay rides along with the text.
    if (modelsYmlDirty || providerFormDirty) {
      const saved = await persistModelsYml(modelsYmlValue, true, true);
      if (saved) {
        try {
          await applyRolePrimaryUpdates(roleUpdates);
          setRoleAssignDraft({});
        } catch (error) {
          toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
        }
      }
      return;
    }
    if (preview) {
      const record = previewProviderFromDraft(editorState);
      if (!editExisting && pendingIcon) iconStore.setPref(record.id, pendingIcon);
      mutateLocal((current) => {
        const saved = withPreviewLogin(record, current);
        let next: ModelConfigReadModel = {
          ...current,
          providers: [...current.providers.filter((item) => item.id !== saved.id), saved],
        };
        if (!sessionOnly && roleUpdates.length > 0) next = withRolePrimaryUpdates(next, roleUpdates);
        return next;
      });
      if (sessionOnly) await applyRolePrimaryUpdates(roleUpdates, { announce: false });
      setRoleAssignDraft({});

      setEditor(null);
      if (marks) toast(roleUpdates.length > 0 ? t("modelConfig.demoUpdatedListAndRoles") : t("modelConfig.demoUpdatedList"));
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(
        client,
        "models.provider.upsert",
        providerUpsertFromDraft(editorState, data?.contentHash),
      );
      if (!editExisting && pendingIcon) iconStore.setPref(editorState.id.trim(), pendingIcon);

      await applyRolePrimaryUpdates(roleUpdates, { announce: false, refreshAfter: false });
      setRoleAssignDraft({});
      mergeContentHash(result.contentHash);
      toast(roleUpdates.length > 0 ? t("modelConfig.savedAndRolesUpdated", { message: result.message ?? t("modelConfig.saved"), count: roleUpdates.length }) : (result.message ?? t("modelConfig.saved")));
      setEditor(null);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const persistProviderDraft = async (draft: Draft, okMessage: string) => {
    if (!draft.id.trim() || !draft.name.trim()) {
      toast(t("modelConfig.nameAndIdRequired"));
      return;
    }
    if (preview) {
      const record = previewProviderFromDraft(draft);
      mutateLocal((current) => {
        const saved = withPreviewLogin(record, current);
        return {
          ...current,
          providers: [...current.providers.filter((item) => item.id !== saved.id), saved],
        };
      });
      if (marks) toast(t("modelConfig.demoOkMessage", { message: okMessage }));
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.provider.upsert", providerUpsertFromDraft(draft, data?.contentHash));
      mergeContentHash(result.contentHash);
      toast(result.message ?? okMessage);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const deleteProvider = async (id: string) => {
    if (preview) {
      mutateLocal((current) => ({ ...current, providers: current.providers.filter((item) => item.id !== id) }));
      if (marks) toast(t("modelConfig.demoRemoved"));
      return;
    }
    setBusy(true);
    try {
      await runWrite(client, "models.provider.delete", { id, ...(data?.contentHash ? { expectedHash: data.contentHash } : {}) });
      toast(t("modelConfig.deletedFromModelsYml"));
      setEditor(null);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.deleteFailed")));
    } finally {
      setBusy(false);
    }
  };

  const applyEnabledLocal = (id: string, enabled: boolean) => {
    mutateLocal((current) => ({
      ...current,
      providers: current.providers.map((item) => {
        if (item.id !== id) return item;
        if (!enabled) return { ...item, enabled, status: "disabled" };
        const available = item.models.some(model => model.status === "available");
        return { ...item, enabled, status: available ? "available" : "offline", statusDetail: "" };
      }),
    }));
  };

  const toggleEnabled = async (provider: ModelProviderRecord) => {
    const enabled = !provider.enabled;
    applyEnabledLocal(provider.id, enabled);
    if (preview) {
      if (marks) toast(enabled ? t("modelConfig.demoEnabled", { name: provider.name }) : t("modelConfig.demoDisabled", { name: provider.name }));
      return;
    }
    const snapshot = data;
    setBusy(true);
    try {
      const result = await runWrite(client, "models.provider.setEnabled", { id: provider.id, enabled });
      const nextHash = result.contentHash;
      if (nextHash) {
        mutateLocal((current) => ({ ...current, contentHash: nextHash }));
      }
      toast(enabled ? t("modelConfig.enabled", { name: provider.name }) : t("modelConfig.disabledNoRouting", { name: provider.name }));
    } catch (error) {
      if (snapshot) setData(snapshot);
      else applyEnabledLocal(provider.id, provider.enabled);
      toast(hostErrorMessage(error, t("modelConfig.updateFailed")));
    } finally {
      setBusy(false);
    }
  };

  const applyRolePrimaryUpdates = async (
    updates: ReadonlyArray<{ role: ModelRoleRecord; selector: string }>,
    opts?: { announce?: boolean; refreshAfter?: boolean },
  ) => {
    if (updates.length === 0) return;
    if (sessionRoles.disabled) throw new Error(sessionRoles.blocked ?? sessionRoles.unavailable);
    if (sessionOnly) {
      await sessionRoles.assign(Object.fromEntries(updates.map(({ role, selector }) => {
        const model = data?.availableModels.find(entry => entry.selector === selector);
        return [role.id, selector ? roleSelector(withRoleModel({ ...role, scope: "session" }, selector, model)) : null];
      })));
      if (opts?.announce !== false && (!preview || marks)) toast(zh ? "已更新本会话的角色" : "Session roles updated");
      return;
    }
    if (preview) {
      mutateLocal((current) => withRolePrimaryUpdates(current, updates));
      if (opts?.announce !== false && marks) toast(t("modelConfig.demoAssignedRoles", { count: updates.length }));
      return;
    }
    let last: ConfigWriteResult | undefined;
    for (const item of updates) {
      const model = (data?.availableModels ?? []).find((entry) => entry.selector === item.selector);
      last = await runWrite(client, "models.roles.set", {
        roleId: item.role.id,
        selector: item.selector ? roleSelector(withRoleModel(item.role, item.selector, model)) : "",
      });
    }
    if (opts?.announce !== false) toast(last?.message ?? t("modelConfig.assignedRoles", { count: updates.length }));
    if (opts?.refreshAfter !== false) await refresh();
  };

  const commitRoleAssign = (sel: string, addedIds: string[], removedIds: string[] = []) => {
    const updates: Array<{ role: ModelRoleRecord; selector: string }> = [];
    for (const id of addedIds) {
      const role = roles.find((item) => item.id === id);
      if (role) updates.push({ role, selector: sel });
    }
    for (const id of removedIds) {
      const role = roles.find((item) => item.id === id);
      if (role) updates.push({ role, selector: "" });
    }
    if (updates.length === 0) return;
    setAssignModCounts((current) => ({ ...current, [sel]: updates.length }));
    void applyRolePrimaryUpdates(updates).catch(error => toast(hostErrorMessage(error, t("modelConfig.saveFailed"))));
  };

  const onRoleAssignDraft = (id: string, picked: string[]) => {
    setRoleAssignDraft((current) => {
      const baseline = assignedRoleIds(roles, id);
      const { added, removed } = roleAssignDiff(picked, baseline);
      if (added.length === 0 && removed.length === 0) {
        if (!(id in current)) return current;
        const { [id]: _dropped, ...rest } = current;
        return rest;
      }
      return { ...current, [id]: picked };
    });
  };

  const saveRole = async (role: ModelRoleRecord, opts?: { close?: boolean; refreshAfter?: boolean }): Promise<boolean> => {
    const close = opts?.close !== false;
    const refreshAfter = opts?.refreshAfter !== false;
    const id = role.id.trim();
    const name = role.name.trim();
    const desc = role.desc.trim();
    const model = (data?.availableModels ?? []).find((item) => item.selector === role.primary);
    if (sessionRoles.disabled) return false;
    const next = withRoleModel({ ...role, id, alias: `@${id}`, name, desc, scope: sessionOnly ? "session" : role.scope }, role.primary, model);
    const selector = role.primary ? roleSelector(next) : "";
    if (sessionOnly) {
      try {
        await sessionRoles.assign({ [id]: selector || null });
        setRoleBaseline(next);
        if (!preview || marks) toast(zh ? "已保存到当前会话" : "Saved to this session");
        if (close) { setRoleId(null); setRoleDraft(null); }
        return true;
      } catch (error) {
        toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
        return false;
      }
    }
    const baseline = hasRoleEditor ? roleBaseline : null;
    const persistIdentity = Boolean(
      hasRoleEditor
      && !role.builtin
      && baseline
      && (baseline.id !== id || baseline.name !== name || baseline.desc !== desc),
    );
    if (!role.builtin) {
      if (!/^[a-z][a-z0-9_-]*$/.test(id)) {
        toast(t("modelConfig.roleIdInvalid"));
        return false;
      }
      if (!name) {
        toast(t("modelConfig.fillRoleName"));
        return false;
      }
      const taken = roles.some((item) => item.id === id && item.id !== (baseline?.id ?? role.id));
      if (taken) {
        toast(t("modelConfig.roleIdTaken"));
        return false;
      }
    }
    const renamed = Boolean(persistIdentity && baseline && baseline.id !== id);
    if (preview) {
      mutateLocal((current) => {
        const saved = { ...next };
        const { issue: _ignored, ...rest } = saved;
        const record = rest;
        const nextRoles = renamed && baseline
          ? [...current.roles.filter((item) => item.id !== baseline.id), record]
          : current.roles.map((item) => (item.id === (baseline?.id ?? role.id) ? record : item));
        return withRolePrimaryUpdates({ ...current, roles: nextRoles }, [{ role: record, selector: record.primary }]);
      });
      setRoleBaseline(next);
      if (marks) toast((next.thinkingAdjustment ? `${next.thinkingAdjustment} · ` : "") + t("modelConfig.demoRoleUpdated"));
      if (close) {
        setRoleId(null);
        setRoleDraft(null);
      }
      return true;
    }
    setBusy(true);
    try {
      if (persistIdentity) {
        await runWrite(client, "models.roles.create", {
          id,
          name,
          ...(desc ? { desc } : {}),
          ...(selector ? { selector } : {}),
        });
        if (renamed && baseline) {
          await runWrite(client, "models.roles.delete", { roleId: baseline.id });
        }
      } else {
        await runWrite(client, "models.roles.set", { roleId: id, selector });
      }
      setRoleBaseline(next);
      toast((next.thinkingAdjustment ? `${next.thinkingAdjustment} · ` : "") + t("modelConfig.savedToConfigToast"));
      if (close) {
        setRoleId(null);
        setRoleDraft(null);
      }
      if (refreshAfter) await refresh();
      return true;
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const [loginFlowByProvider, setLoginFlowByProvider] = useState<Record<string, string>>({});
  const startLogin = async (providerId: string, loginId?: string) => {
    if (!providerId.trim()) {
      toast(t("modelConfig.fillProviderId"));
      return;
    }
    if (preview) {
      if (!await nativeAuth.login(loginId ?? providerId)) return;
      mutateLocal((current) => {
        const known = current.loginProviders.some((item) => item.id === providerId);
        const loginProviders = known
          ? current.loginProviders.map((item) => item.id === providerId ? { ...item, authenticated: true } : item)
          : [...current.loginProviders, {
              id: providerId,
              name: current.providers.find((item) => item.id === providerId)?.name ?? providerId,
              available: true,
              authenticated: true,
            }];
        return {
          ...current,
          loginProviders,
          providers: current.providers.map((item) => item.id === providerId
            ? {
                ...item,
                status: item.enabled ? "available" : item.status,
                statusDetail: t("modelConfig.statusDemoAccount"),
                auth: { ...item.auth, type: "oauth", hasSecret: true, account: item.auth.account ?? "demo@local" },
              }
            : item),
        };
      });
      if (marks) toast(t("modelConfig.toastDemoLogin"));
      return;
    }
    if (!nativeAuth.canLogin) {
      toast(resolvedLanguage === "zh" ? "此 Runtime 未提供原生 GUI 登录与风险确认能力。现有凭据保持不变。" : "This Runtime does not provide native GUI login and risk challenges. Existing credentials are unchanged.");
      return;
    }
    setBusy(true);
    try {
      if (await nativeAuth.login(loginId ?? providerId)) {
        toast(t("modelConfig.toastLoginCompleted"));
        await refresh();
      }
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.toastLoginFailed", { providerId })));
    } finally {
      setBusy(false);
    }
  };

  const EDITOR_PENDING_KEY = "__editor__";

  const onTest = async (source: "list" | "editor", providerId?: string, api?: string, endpointUrl?: string, apiKey?: string) => {
    if (preview) {
      // 演示：本地模拟结果，不调 Host、不写 reducer。
      setTestResult({
        source,
        providerId,
        ok: true,
        latencyMs: 23 + Math.floor(Math.random() * 60),
        detail: marks ? t("modelConfig.detailDemoConnectHttp200") : "HTTP 200",
      });
      return;
    }
    const key = providerId || EDITOR_PENDING_KEY;
    const targetEditorId = source === "editor" ? editorIdRef.current : null;
    const epoch = testEpochRef.current;
    const seq = (testSeqRef.current.get(key) ?? 0) + 1;
    testSeqRef.current.set(key, seq);
    setTesting((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setTestResult((prev) => (prev?.source === source && prev?.providerId === providerId ? null : prev));
    try {
      const result = await runTest(client, {
        ...(providerId ? { providerId } : {}),
        ...(api ? { api } : {}),
        ...(endpointUrl ? { endpointUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
      });
      if (epoch !== testEpochRef.current || testSeqRef.current.get(key) !== seq) return;
      if (source === "editor" && editorIdRef.current !== targetEditorId) return;
      setTestResult({ source, providerId, ...result });
    } catch (error) {
      if (epoch !== testEpochRef.current || testSeqRef.current.get(key) !== seq) return;
      if (source === "editor" && editorIdRef.current !== targetEditorId) return;
      setTestResult({ source, providerId, ok: false, latencyMs: 0, detail: hostErrorMessage(error, t("modelConfig.detailTestFailed")) });
    } finally {
      if (epoch === testEpochRef.current && testSeqRef.current.get(key) === seq) {
        setTesting((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  };

  const previewProbeResult = (providerId: string): ModelDiscoveryResult => ({
    ok: true,
    found: 3,
    usable: 3,
    models: [
      { id: "qwen2.5", name: "qwen2.5" },
      { id: "llama3.2", name: "llama3.2" },
      { id: "deepseek-r1", name: "deepseek-r1" },
    ],
    latencyMs: 28,
    detail: marks ? t("modelConfig.detailDemoProbeSuccess", { providerId }) : t("modelConfig.probeSuccess"),
  });

  const onProbe = async (providerId: string, endpointUrl?: string, apiKey?: string, discoveryType?: string, timeoutMs?: number) => {
    if (preview) {
      setProbeResult(previewProbeResult(providerId));
      if (marks) toast(t("modelConfig.toastDemoDiscoveryNoHost"));
      return;
    }
    const key = providerId || EDITOR_PENDING_KEY;
    const targetEditorId = editorIdRef.current;
    const epoch = testEpochRef.current;
    const seq = (probeSeqRef.current.get(key) ?? 0) + 1;
    probeSeqRef.current.set(key, seq);
    setProbing((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setProbeResult(null);
    try {
      const result = await runProbe(client, {
        providerId,
        ...(editorState ? { api: providerDraftApi(editorState), transport: editorState.transport || "direct" } : {}),
        ...(endpointUrl !== undefined ? { endpointUrl } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(discoveryType ? { discoveryType } : {}),
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      });
      if (epoch !== testEpochRef.current || probeSeqRef.current.get(key) !== seq || editorIdRef.current !== targetEditorId) return;
      setProbeResult(result);
    } catch (error) {
      if (epoch !== testEpochRef.current || probeSeqRef.current.get(key) !== seq || editorIdRef.current !== targetEditorId) return;
      setProbeResult({
        ok: false,
        found: 0,
        usable: 0,
        models: [],
        latencyMs: 0,
        detail: hostErrorMessage(error, t("modelConfig.detailProbeFailed")),
      });
    } finally {
      if (epoch === testEpochRef.current && probeSeqRef.current.get(key) === seq) {
        setProbing((prev) => {
          if (!prev.has(key)) return prev;
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  };

  const updateModelCatalog = async () => {
    if (preview) { if (marks) toast(t("modelAdaptation.demoUpdate")); return; }
    setCatalogUpdating(true);
    try {
      const handle = await client.command("models.catalog.refresh", {});
      const result = await waitReceipt<import("@omp-studio/client-contract").ModelCatalogRefreshResult>(client, handle.requestId);
      setData(current => current ? { ...current, catalog: result.catalog } : current);
      toast(result.message);
      if ((result.backfilledModels ?? 0) > 0) void refresh();
    } catch (error) { toast(hostErrorMessage(error, t("modelConfig.toastRefreshFailed"))); }
    finally { setCatalogUpdating(false); }
  };

  const refreshAvailability = async () => {
    if (preview) { if (marks) toast(t("modelConfig.toastDemoNoRefresh")); return; }
    setAvailabilityRefreshing(true);
    try {
      let message: string;
      if (sessionId && modelServiceAvailable(modelContext, "models.available.refresh")) {
        const handle = await client.command("models.available.refresh", { sessionId });
        await waitReceipt(client, handle.requestId);
        message = zhRef.current ? "已刷新当前 Runtime 的授权目录" : "Refreshed the current Runtime’s authorized models";
      } else {
        // The Host connects the workspace Runtime first; only standalone hosts use the CLI cache.
        const result = await runWrite(client, "models.discovery.refresh", {});
        message = result.message ?? t("modelConfig.toastRescannedDiscovery");
      }
      if (currentRead.current?.client !== client) return;
      toast(message);
      await currentRead.current.reload();
    } catch (error) {
      if (currentRead.current?.client === client) toast(hostErrorMessage(error, t("modelConfig.toastRefreshFailed")));
    } finally {
      setAvailabilityRefreshing(false);
    }
  };

  const setRoleStorage = async (storage: ModelRoleStorage) => {
    if (preview) {
      mutateLocal(current => ({ ...current, modelRoleStorage: storage }));
      if (marks) toast(t("modelConfig.toastScopeUpdated"));
      return;
    }
    setBusy(true);
    try {
      if (sessionRoles.canSwitch) await sessionRoles.setStorage(storage);
      else if (storage !== "session") await runWrite(client, "models.roleStorage.set", { storage });
      toast(t("modelConfig.toastScopeUpdated"));
      modelRead.invalidate();
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.toastScopeUpdateFailed")));
    } finally {
      setBusy(false);
    }
  };

  const createCustomRole = async () => {
    const id = newRole.id.trim();
    const name = newRole.name.trim() || id;
    if (!id) {
      toast(t("modelConfig.toastFillRoleId"));
      return;
    }
    if (preview) {
      mutateLocal((current) => ({
        ...current,
        roles: [...current.roles, {
          id,
          alias: `@${id}`,
          name,
          desc: newRole.desc.trim() || t("modelConfig.defaultCustomRoleDesc"),
          builtin: false,
          primary: "",
          scope: current.modelRoleStorage,
        }],
      }));
      setCreateRoleOpen(false);
      setNewRole({ id: "", name: "", desc: "" });
      if (marks) toast(t("modelConfig.toastDemoCustomRoleCreated"));
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.roles.create", {
        id,
        name,
        ...(newRole.desc.trim() ? { desc: newRole.desc.trim() } : {}),
      });
      toast(result.message ?? t("modelConfig.toastRoleCreatedNamed", { id }));
      setCreateRoleOpen(false);
      setNewRole({ id: "", name: "", desc: "" });
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.toastRoleCreateFailed")));
    } finally {
      setBusy(false);
    }
  };

  const deleteCustomRole = async (roleId: string) => {
    if (preview) {
      mutateLocal((current) => ({ ...current, roles: current.roles.filter((role) => role.id !== roleId) }));
      setRoleDraft(null);
      setRoleId(null);
      if (marks) toast(t("modelConfig.toastDemoCustomRoleDeleted"));
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.roles.delete", { roleId });
      toast(result.message ?? t("modelConfig.toastRoleDeletedNamed", { roleId }));
      setRoleDraft(null);
      setRoleId(null);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.toastRoleDeleteFailed")));
    } finally {
      setBusy(false);
    }
  };

  const saveFallback = async (role: string, primary: string, opts?: { refreshAfter?: boolean; announce?: boolean }): Promise<boolean> => {
    const refreshAfter = opts?.refreshAfter !== false;
    const announce = opts?.announce !== false;
    const chains = { ...(data?.fallbackChains ?? {}) };
    const nextChain = fallbackDraft !== null
      ? [...fallbackDraft]
      : [...(chains[role] ?? chains[primary] ?? [])];
    if (fallbackDraft !== null || role in chains || Boolean(primary)) {
      chains[role] = nextChain;
    }
    const revertPolicy = revertPolicyDraft ?? data?.fallbackRevertPolicy ?? "cooldown-expiry";
    if (preview) {
      mutateLocal((current) => {
        const currentChains = { ...current.fallbackChains };
        const updatedChain = fallbackDraft !== null
          ? [...fallbackDraft]
          : [...(currentChains[role] ?? currentChains[primary] ?? [])];
        if (fallbackDraft !== null || role in currentChains || Boolean(primary)) {
          currentChains[role] = updatedChain;
        }
        return { ...current, fallbackChains: currentChains, fallbackRevertPolicy: revertPolicy };
      });
      if (fallbackDraft !== null || Boolean(primary)) setFallbackDraft(nextChain);
      setRevertPolicyDraft(revertPolicy);
      if (announce && marks) toast(t("modelConfig.toastDemoFallbackUpdated"));
      return true;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.fallback.set", { chains, revertPolicy });
      if (announce) toast(result.message ?? t("modelConfig.toastFallbackSaved"));
      if (fallbackDraft !== null || Boolean(primary)) setFallbackDraft(nextChain);
      setRevertPolicyDraft(revertPolicy);
      if (refreshAfter) await refresh();
      return true;
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.toastFallbackSaveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  };

  const onSaveRoles = async () => {
    if (!roleDraftState || sessionRoles.disabled) return;
    const roleDraft = roleDraftState;
    if (sessionOnly) {
      await saveRole(roleDraft);
      return;
    }
    const targetRoleId = roleDraft.id.trim();
    const needRoleWrite = roleFormDirty || (!configYmlDirty && !fallbackDirty);
    if (configYmlDirty) {
      const ok = await persistConfigYml(configYmlValue, true, false, !needRoleWrite && !fallbackDirty);
      if (!ok) return;
    }
    if (needRoleWrite) {
      const ok = await saveRole(roleDraft, {
        close: false,
        refreshAfter: !fallbackDirty,
      });
      if (!ok) return;
    }
    if (fallbackDirty) {
      const ok = await saveFallback(targetRoleId, roleDraft.primary, {
        refreshAfter: true,
        announce: !needRoleWrite && !configYmlDirty,
      });
      if (!ok) return;
    }
    setRoleId(null);
    setRoleDraft(null);
  };

  const saveProviderOrder = async () => {
    if (preview) {
      mutateLocal((current) => ({ ...current, modelProviderOrder: orderDraft.slice() }));
      if (marks) toast(t("modelConfig.toastDemoModelProviderOrderUpdated"));
      setOrderEdit(false);
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.providerOrder.set", { order: orderDraft.slice() });
      toast(result.message ?? t("modelConfig.toastModelProviderOrderSaved"));
      setOrderEdit(false);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const closeProviderEditor = () => discard.guard(providerFormDirty || modelsYmlDirty || providerLimitDirty, () => setEditor(null));

  const closeRoleEditor = () => discard.guard(roleFormDirty || configYmlDirty || fallbackDirty, () => {
    setRoleDraft(null);
    setRoleId(null);
  });

  const saveCycle = async () => {
    if (preview) {
      mutateLocal((current) => ({ ...current, cycleOrder: cycleDraft.slice() }));
      if (marks) toast(t("modelConfig.toastDemoLocalOrderUpdated"));
      setCycleEdit(false);
      return;
    }
    setBusy(true);
    try {
      const result = await runWrite(client, "models.cycleOrder.set", { order: cycleDraft.slice() });
      toast(result.message ?? t("modelConfig.toastOrderSaved"));
      setCycleEdit(false);
      await refresh();
    } catch (error) {
      toast(hostErrorMessage(error, t("modelConfig.saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const usable = useMemo(() => {
    const models = data?.availableModels ?? [];
    const merged = new Map(models.filter(model => (preview && !providers.some(provider => provider.id === model.provider)) || providers.some(provider => provider.id === model.provider && provider.enabled && provider.status !== "disabled")).map(model => [model.selector, model]));
    for (const model of runtimeModels) if (!providers.some(provider => provider.id === model.provider && !provider.enabled)) merged.set(model.selector, { ...merged.get(model.selector), ...model });
    return [...merged.values()];
  }, [data, providers, runtimeModels, preview]);
  const roleGroups = useMemo(() => {
    const groups = new Map<string, ReturnType<typeof groupModelsByProvider>>();
    return (role: string) => {
      if (!groups.has(role)) groups.set(role, groupModelsByProvider(usable.filter(model => modelAcceptsRole(role, model)), orderedProviders));
      return groups.get(role)!;
    };
  }, [usable, orderedProviders]);
  const fallbackGroups = useMemo(() => {
    if (!roleDraft) return [];
    const chain = fallbackDraft ?? data?.fallbackChains[roleDraft.id] ?? data?.fallbackChains[roleDraft.primary] ?? [];
    return groupModelsByProvider(usable.filter(model => modelAcceptsRole(roleDraft.id, model) && model.selector !== roleDraft.primary && !chain.includes(model.selector)), orderedProviders);
  }, [usable, orderedProviders, roleDraft, fallbackDraft, data]);
  const availableBySelector = useMemo(() => {
    const map = new Map<string, AvailableModelRecord>();
    for (const model of data?.availableModels ?? []) map.set(model.selector, model);
    for (const provider of providers) {
      for (const entry of provider.models) {
        const current = map.get(entry.selector);
        if (entry.thinking && entry.thinking.length > 0) {
          map.set(entry.selector, {
            provider: provider.id,
            id: entry.id,
            selector: entry.selector,
            name: entry.name,
            reasoning: entry.reasoning,
            ...(entry.kind === undefined ? {} : { kind: entry.kind }),
            ...(entry.webSearch === undefined ? {} : { webSearch: entry.webSearch }),
            image: entry.image,
            tools: entry.tools,
            ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
            ...(entry.maxTokens === undefined ? {} : { maxTokens: entry.maxTokens }),
            ...(entry.cost ? { cost: entry.cost } : {}),
            thinking: entry.thinking,
            ...(entry.thinkingConfig === undefined ? {} : { thinkingConfig: entry.thinkingConfig }),
          });
        } else if (!current) {
          map.set(entry.selector, {
            provider: provider.id,
            id: entry.id,
            selector: entry.selector,
            name: entry.name,
            reasoning: entry.reasoning,
            ...(entry.kind === undefined ? {} : { kind: entry.kind }),
            ...(entry.webSearch === undefined ? {} : { webSearch: entry.webSearch }),
            image: entry.image,
            tools: entry.tools,
            ...(entry.contextWindow === undefined ? {} : { contextWindow: entry.contextWindow }),
            ...(entry.maxTokens === undefined ? {} : { maxTokens: entry.maxTokens }),
            ...(entry.cost ? { cost: entry.cost } : {}),
            ...(entry.thinkingConfig === undefined ? {} : { thinkingConfig: entry.thinkingConfig }),
          });
        }
      }
    }
    for (const model of runtimeModels) map.set(model.selector, { ...map.get(model.selector), ...model });
    return map;
  }, [data, providers, runtimeModels]);

  const catalogStatus = preview && marks ? t("modelAdaptation.demo") : data?.catalog?.version ?? t("modelAdaptation.catalogUnknown");

  /* Provider editor. A provider is an endpoint (address, credentials and an
     optional chat protocol); purpose and protocol belong to each model. */
  const editorApi = editor ? providerDraftApi(editor) : "";
  const editorPurposes = editor ? purposeCounts(editor.models, editorApi) : [];
  // A new model starts as the purpose the user started from, else as the
  // provider's most common one.
  const addPurpose: ModelPurpose = editorStart ?? [...editorPurposes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (editorApi ? "chat" : "image");
  const starterOf = (purpose: ModelPurpose | null) => PROVIDER_STARTERS.find((item) => item.purpose === purpose);
  const pickStarter = (starter: ProviderStarter) => {
    if (!editorState) return;
    setEditorStart(starter.purpose);
    setStartExpanded(false);
    setPresetSel(null);
    setPresetOpen(false);
    setModelsTab(starter.api ? "catalog" : "custom");
    setEditor({ ...editorState, api: starter.api, endpointUrl: editorState.endpointUrl.trim() ? editorState.endpointUrl : (starter.endpoint ?? "") });
  };
  /** Arrow keys move the starter radio group, as in any radio group. */
  const onStarterKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const tiles = [...(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(".mc-purpose-tile") ?? [])];
    const next = tiles[(tiles.indexOf(event.currentTarget) + step + tiles.length) % tiles.length];
    const starter = starterOf((next?.dataset.purpose as ModelPurpose | undefined) ?? null);
    if (!next || !starter) return;
    pickStarter(starter);
    next.focus();
  };
  const startChosen = editorStart !== null || presetSel !== null;
  const startOpen = !editExisting && (!startChosen || startExpanded);
  // What OMP would reject on load. Saving is blocked until these are fixed,
  // because one bad provider fails the whole models.yml.
  const editorIssues: string[] = [];
  if (editor) {
    if (!editorApi && editor.discoveryType) editorIssues.push(t("modelConfig.purposeUi.issueDiscovery"));
    for (const model of editor.models) {
      const issue = modelProtocolIssue(model, editorApi);
      if (issue === "missing") editorIssues.push(t("modelConfig.purposeUi.issueMissing", { id: model.id || t("modelConfig.newModel") }));
      else if (issue === "mismatch") editorIssues.push(t("modelConfig.purposeUi.issueMismatch", { id: model.id, api: effectiveModelApi(model, editorApi) ?? "" }));
    }
  }
  const editorSteps = editor ? [
    { id: "mpStepConnect", label: t("modelConfig.purposeUi.stepConnect"), hint: t("modelConfig.purposeUi.stepConnectHint"), done: Boolean(editor.id.trim() && editor.name.trim() && (editor.endpointUrl.trim() || editExisting || editor.authType === "oauth")) },
    { id: "mpStepModels", label: t("modelConfig.purposeUi.stepModels"), hint: t("modelConfig.purposeUi.stepModelsHint"), done: (editor.models.length > 0 || Boolean(editor.discoveryType)) && editorIssues.length === 0 },
    { id: "mpStepVerify", label: t("modelConfig.purposeUi.stepVerify"), hint: t("modelConfig.purposeUi.stepVerifyHint"), done: testResult?.source === "editor" && testResult.ok },
  ] : [];
  const stepsDone = editorSteps.filter((step) => step.done).length;
  const scrollToStep = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: motionReduced() ? "auto" : "smooth", block: "start" });
  };
  const editorRequestLines = editor ? providerRequestLines(editor.endpointUrl, editorApi, editor.models) : [];
  const editorNeedsVersion = editor ? [editorApi, ...editor.models.map((model) => effectiveModelApi(model, editorApi) ?? "")].some((api) => baseUrlLacksVersion(editor.endpointUrl, api)) : false;
  const addModelDraft = (purpose: ModelPurpose = addPurpose) => {
    const draft = blankCustomForm();
    // Chat follows the provider's protocol when it has one; any other purpose
    // gets its own runner protocol, which implies the purpose without `kind:`.
    const api = purpose === "chat" ? (editorApi ? "inherit" : defaultApiFor("chat")) : defaultApiFor(purpose);
    return { ...draft, api, kind: kindFor(purpose, api === "inherit" ? editorApi : api) };
  };
  /** Purpose, protocol and address tags for one model row, plus what OMP would reject. */
  const modelTags = (model: ModelCatalogEntry) => {
    const api = effectiveModelApi(model, editorApi);
    const issue = modelProtocolIssue(model, editorApi);
    return (
      <>
        <PurposeChip purpose={modelPurpose(model, editorApi)} />
        {api && api !== editorApi ? <span className="mc-proto-tag mono" data-tip={t("modelConfig.purposeUi.ownProtocolTip")}>{api}</span> : null}
        {model.baseUrl ? <span className="mc-proto-tag is-addr" data-tip={model.baseUrl}><Icon name="globe" extra="sm" />{t("modelConfig.purposeUi.ownAddress")}</span> : null}
        {issue ? <span className="mc-proto-tag is-issue" role="note"><Icon name="alert" extra="sm" />{issue === "missing" ? t("modelConfig.purposeUi.tagMissing") : t("modelConfig.purposeUi.tagMismatch")}</span> : null}
      </>
    );
  };
  /** Models in purpose order, with a heading per purpose once there is more than one. */
  const groupedModels = (models: readonly ModelCatalogEntry[], render: (model: ModelCatalogEntry) => ReactNode) => {
    const groups = MODEL_PURPOSES.map((purpose) => [purpose, models.filter((model) => modelPurpose(model, editorApi) === purpose)] as const).filter(([, rows]) => rows.length > 0);
    if (groups.length < 2) return models.map(render);
    return groups.map(([purpose, rows]) => (
      <div className="mc-model-group" key={purpose} data-purpose={purpose}>
        <div className="mc-model-group-head"><PurposeChip purpose={purpose} showChat count={rows.length} /></div>
        {rows.map(render)}
      </div>
    ));
  };
  return (
    <div className="page-wide" id="mcRoot">
      <a className="skip-link" href="#mcPanels">{t("common.skipToContent")}</a>
      <PageTabBar<McTab>
        id="mcTabs"
        ariaLabel={t("modelConfig.modelConfigView")}
        value={tab}
        onChange={setTab}
        items={[
          { id: "providers", icon: "server", label: t("modelConfig.providersTab"), buttonId: TAB_BUTTON_ID.providers, panelId: "mcPanelProviders", badge: <span className={`chip ${availCount === 0 && providers.length > 0 ? "amber" : "gray"} xs`}>{providers.length}<span className="sr-only"> {t("modelConfig.providersCountAria", { count: providers.length })}</span></span> },
          { id: "roles", icon: "steering", label: t("modelConfig.rolesTab"), buttonId: TAB_BUTTON_ID.roles, panelId: "mcPanelRoles", badge: <span className={`chip ${roleIssues ? "red" : "gray"} xs`}>{roles.length}<span className="sr-only"> {t("modelConfig.rolesCountAria", { count: roles.length })}</span></span> },
          { id: "subagents", icon: "bot", label: t("modelConfig.subagentsTab"), buttonId: TAB_BUTTON_ID.subagents, panelId: "mcPanelSubagents", badge: <span className="chip gray xs">{agentCount}<span className="sr-only"> {t("modelConfig.subagentsCountAria", { count: agentCount })}</span></span> },
          { id: "websearch", icon: "globe", label: t("modelConfig.webSearchTab"), buttonId: TAB_BUTTON_ID.websearch, panelId: "mcPanelWebSearch", badge: <span className={`chip ${webSearchReadyCount === 0 ? "amber" : "gray"} xs`}>{webSearchReadyCount}<span className="sr-only"> {t("modelConfig.webSearchCountAria", { count: webSearchReadyCount })}</span></span> },
          { id: "presets", icon: "layers", label: resolvedLanguage === "zh" ? "预设" : "Presets", buttonId: TAB_BUTTON_ID.presets, panelId: "mcPanelPresets" },
          { id: "accounts", icon: "user", label: resolvedLanguage === "zh" ? "账户" : "Accounts", buttonId: TAB_BUTTON_ID.accounts, panelId: "mcPanelAccounts" },
        ]}
        actions={
          <div className="mc-catalog-update">
            <span className="mc-catalog-status" data-tip={`${t("modelAdaptation.catalogHint")} ${catalogStatus}`}>
              <span>{t("modelAdaptation.catalog")}</span>
              <span className="mc-catalog-version" aria-live="polite">{catalogStatus}</span>
            </span>
            <button type="button" className="icon-btn mc-catalog-refresh" aria-label={t(catalogUpdating ? "modelAdaptation.updating" : "modelAdaptation.update")} data-tip={t(catalogUpdating ? "modelAdaptation.updating" : "modelAdaptation.update")} disabled={catalogUpdating || (!preview && !data)} onClick={() => void updateModelCatalog()}>
              {catalogUpdating ? <span className="spinner" aria-hidden="true" /> : <Icon name="refresh" extra="sm" />}
            </button>
          </div>
        }
      />

      <ToastHost message={flash} onDismiss={() => setFlash(null)} />
      {discard.dialog}
      {preview && marks ? (
        <div className="role-issue-banner mc-page-banner">
          <Icon name="info" extra="sm" />
          <div>
            <div className="rib-title">{t("modelConfig.previewBannerTitle")}</div>
            <div className="rib-text">{t("modelConfig.previewBannerText")}</div>
          </div>
        </div>
      ) : null}
      {!preview && loadError ? <div className="role-issue-banner mc-page-banner"><Icon name="alert" extra="sm" /><div><div className="rib-title">{t("modelConfig.loadErrorTitle")}</div><div className="rib-text">{loadError}</div></div></div> : null}

      <TargetModelAccess />
      <div id="mcPanels" tabIndex={-1}>
        {visited.has("presets") && (<section id="mcPanelPresets" role="tabpanel" aria-labelledby="mcTabPresets" hidden={shownTab !== "presets"} {...tabPanelMotion("presets")}>
          <ModelPresetsPane client={client} sessionId={sessionId} available={runtimeAvailable} capabilities={capabilities} visible={shownTab === "presets"} models={roleCandidates}
            sessionStorage={storage === "session"} unnamedEdits={!sessionRoles.preset && Object.keys(sessionRoles.overrides ?? {}).length > 0}
            storageBlocked={sessionRoles.blocked ?? (sessionRoles.disabled ? t("common.loading") : undefined)}
            onChanged={row => {
              // A draft from a session preset must never become a YAML edit after clearing that preset.
              setRoleId(null);
              setRoleDraft(null);
              setRoleBaseline(null);
              setConfigYmlDraft(null);
              setRoleAssignDraft({});
              setFallbackDraft(null);
              setRevertPolicyDraft(null);
              sessionRoles.presetChanged(row);
            }} />
        </section>)}
        {visited.has("accounts") && (<section id="mcPanelAccounts" role="tabpanel" aria-labelledby="mcTabAccounts" hidden={shownTab !== "accounts"} {...tabPanelMotion("accounts")}>
          <AccountStatusPane sessionId={sessionId} standalone visible={shownTab === "accounts"} client={client} available={runtimeAvailable} capabilities={capabilities} />
          <SessionOptionsPane client={client} sessionId={sessionId} available={runtimeAvailable} capabilities={capabilities} visible={shownTab === "accounts"} />
          <NativeModelAccessPane context={modelContext} auth={nativeAuth} visible={shownTab === "accounts"} accounts selected={nativeProvider} onSelect={setNativeProvider} onChanged={() => { void refresh(); }} />
        </section>)}
        {visited.has("providers") && (<section id="mcPanelProviders" role="tabpanel" aria-labelledby="mcTabProviders" hidden={shownTab !== "providers"} {...tabPanelMotion("providers")}>
          <div className={editorLive ? `mc-view ${pagePhaseClass(editorPhase)}` : "mc-view"} data-page-dir={pageDir(editorDir)}>
          {editor ? (
            <>
            <form className="mp-editor" onSubmit={(event) => void saveProvider(event)}>
              <div className="mp-hero" data-purpose={addPurpose}>
                <button type="button" className="icon-btn" aria-label={t("common.back")} onClick={closeProviderEditor}><Icon name="arrow-l" /></button>
                {editor.id.trim() || editor.name.trim()
                  ? <ProviderIcon variant="hero" id={editor.id.trim()} name={editor.name} website={editor.website} endpointUrl={editor.endpointUrl} pref={editExisting ? undefined : pendingIcon}
                      fallback={editor.icon.trim() ? <RuntimeProviderIcon id={editor.id.trim()} icon={editor.icon} client={client} preview={preview} variant="hero" /> : undefined} />
                  : <span className="mp-hero-mark" aria-hidden="true"><Icon name={PURPOSE_ICON[addPurpose]} extra="lg" /></span>}
                <div className="mp-hero-title">
                  <b>{editExisting ? t("modelConfig.editProviderNamed", { name: editor.name }) : t("modelConfig.newProvider")}</b>
                  <span className="mp-hero-chips">
                    {presetSel ? <span className="chip blue xs">{t("modelConfig.presetTemplateNamed", { name: presetSel })}</span> : <span className="chip purple xs">{t("modelConfig.customProviderBadge")}</span>}
                    {editorPurposes.map(([purpose, count]) => <PurposeChip key={purpose} purpose={purpose} showChat count={count} />)}
                  </span>
                </div>
                <ol className="mp-steps" aria-label={t("modelConfig.purposeUi.stepsAria")} style={{ "--mp-progress": stepsDone / Math.max(1, editorSteps.length) } as CSSProperties}>
                  {editorSteps.map((step, index) => (
                    <li key={step.id} className={step.done ? "is-done" : undefined}>
                      <button type="button" data-tip={step.hint} onClick={() => scrollToStep(step.id)}>
                        <span className="mp-step-dot" aria-hidden="true">{step.done ? <Icon name="check" extra="sm" /> : index + 1}</span>
                        <span>{step.label}</span>
                        {step.done ? <span className="sr-only"> · {t("modelConfig.purposeUi.stepDone")}</span> : null}
                      </button>
                    </li>
                  ))}
                </ol>
              </div>

              {!editExisting ? (
                <div className={`mp-sec mp-start${startOpen ? " is-open" : ""}`}>
                  {startOpen ? (
                    <>
                      <h3>{t("modelConfig.purposeUi.startTitle")}</h3>
                      <p className="sec-desc">{t("modelConfig.purposeUi.startHint")}</p>
                      <div className="mp-purpose-tiles" role="radiogroup" aria-label={t("modelConfig.purposeUi.startTitle")}>
                        {PROVIDER_STARTERS.map((starter, index) => {
                          const on = editorStart === starter.purpose;
                          return (
                            <button key={starter.purpose} type="button" role="radio" aria-checked={on} tabIndex={on || (editorStart === null && index === 0) ? 0 : -1} data-lit="" data-purpose={starter.purpose}
                              className={`mc-purpose-tile${on ? " is-on" : ""}`} onClick={() => pickStarter(starter)} onKeyDown={onStarterKey}>
                              <span className="mc-purpose-tile-ic"><Icon name={PURPOSE_ICON[starter.purpose]} /></span>
                              <span className="mc-purpose-tile-name">{t(`modelConfig.purposeUi.starter.${starter.purpose}`)}</span>
                              <span className="mc-purpose-tile-desc">{t(`modelConfig.purposeUi.starter.${starter.purpose}Desc`)}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className={`preset-entry${presetOpen ? " open" : ""}`}>
                        <button type="button" className="preset-toggle" aria-expanded={presetOpen} onClick={() => setPresetOpen((value) => !value)}>
                          <span className="tw"><Icon name="chevron-r" /></span>
                          <Icon name="layers" extra="sm" />
                          <b>{t("modelConfig.createFromPresetTemplate")}</b>
                          <span className="hint">{t("modelConfig.createFromPresetHint")}</span>
                          <span className="spacer" />
                          <span className="chip gray xs">{t("modelConfig.presetsCount", { count: presets.reduce((n, group) => n + group.items.length, 0) })}</span>
                        </button>
                        {presetOpen ? (
                          <div className="preset-body">
                            <input className="input preset-search" placeholder={t("modelConfig.searchPresetPlaceholder")} value={presetQuery} onChange={(event) => setPresetQuery(event.target.value)} />
                            {presets.map((group) => {
                              const items = group.items.filter((item) => !presetQuery || item.name.toLowerCase().includes(presetQuery.toLowerCase()) || item.id.includes(presetQuery.toLowerCase()));
                              if (!items.length) return null;
                              return (
                                <div key={group.group}>
                                  <div className="preset-group-label">{formatPresetGroup(group.group, resolvedLanguage === "zh")} · {items.length}</div>
                                  <div className="preset-grid">
                                    {items.map((item) => (
                                      <button type="button" key={item.id} className={`preset-item${presetSel === item.id ? " sel" : ""}`} onClick={() => { setProviderBaseline(null); setEditorStart(null); setStartExpanded(false); setModelsTab("catalog"); setEditor(draftFromPreset(item)); setPresetSel(item.id); }}>
                                        <span className="pi-name">{hasBrand(item.id) ? <Brand id={item.id} extra="sm" /> : null}{formatPresetName(item.id, item.name, resolvedLanguage === "zh")}{item.popular ? <span className="chip purple xs">{t("modelConfig.popularBadge")}</span> : null}{item.local ? <span className="chip blue xs">{t("modelConfig.localBadge")}</span> : null}</span>
                                        <span className="pi-desc">{formatPresetDesc(item.id, item.desc, resolvedLanguage === "zh")}</span>
                                        <span className="pi-desc">{item.auth.map((auth) => getModelAuthTypes(zh).find((entry) => entry.id === auth)?.label ?? auth).join(" · ")}</span>
                                      </button>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : null}
                      </div>
                    </>
                  ) : (
                    <div className="mp-start-summary">
                      <span className="mp-start-label">{t("modelConfig.purposeUi.startedFrom")}</span>
                      {presetSel ? (
                        <b>{hasBrand(presetSel) ? <Brand id={presetSel} extra="sm" /> : null}{formatPresetName(presetSel, presets.flatMap((group) => group.items).find((item) => item.id === presetSel)?.name ?? presetSel, resolvedLanguage === "zh")}</b>
                      ) : editorStart ? (
                        <b><Icon name={PURPOSE_ICON[editorStart]} extra="sm" />{t(`modelConfig.purposeUi.starter.${editorStart}`)}</b>
                      ) : null}
                      <span className="mp-start-hint">{t("modelConfig.purposeUi.startedFromHint")}</span>
                      <button type="button" className="btn small outline" onClick={() => setStartExpanded(true)}>{t("modelConfig.purposeUi.changeStart")}</button>
                    </div>
                  )}
                </div>
              ) : null}

              <div className="mp-sec" id="mpStepConnect">
                <h3><span className="mp-sec-num" aria-hidden="true">1</span>{t("modelConfig.basicInfoSection")}</h3>
                <div className="f-grid">
                  <div className="field"><label htmlFor="f-name">{t("modelConfig.providerNameLabel")}</label><input className="input" id="f-name" value={editor.name} onChange={(event) => setEditor({ ...editor, name: event.target.value })} /></div>
                  <div className="field">
                    <label htmlFor="f-id">Provider ID</label>
                    <input className="input mono" id="f-id" value={editor.id} readOnly={editExisting} onChange={(event) => {
                      const id = event.target.value;
                      const prevConv = `${editor.id.replace(/-/g, "_").toUpperCase()}_API_KEY`;
                      const nextConv = `${id.replace(/-/g, "_").toUpperCase()}_API_KEY`;
                      setEditor({
                        ...editor,
                        id,
                        envName: !editor.envName.trim() || editor.envName === prevConv ? nextConv : editor.envName,
                      });
                    }} />
                    <span className="desc">{t("modelConfig.providerIdHelper", { format: `${editor.id || "provider-id"}/model-id` })}</span>
                  </div>
                  <div className="field"><label htmlFor="f-site">{t("modelConfig.websiteLabel")}</label><input className="input mono" id="f-site" value={editor.website} onChange={(event) => setEditor({ ...editor, website: event.target.value })} /></div>
                  <div className="field"><label htmlFor="f-note">{t("modelConfig.notesLabel")}</label><input className="input" id="f-note" value={editor.note} onChange={(event) => setEditor({ ...editor, note: event.target.value })} /></div>
                  <div className="field prov-icon-field">
                    <label>{t("modelConfig.providerIcon.label")}</label>
                    <ProviderIconEditor
                      subject={{ id: editor.id.trim(), name: editor.name, website: editor.website, endpointUrl: editor.endpointUrl }}
                      value={pendingIcon ?? undefined} storedId={editExisting ? editor.id : undefined}
                      onChange={(next) => editExisting ? iconStore.setPref(editor.id, next) : setPendingIcon(next)}
                      fallback={editor.icon.trim() ? <RuntimeProviderIcon id={editor.id.trim()} icon={editor.icon} client={client} preview={preview} variant="hero" /> : undefined}
                    />
                  </div>
                  {editExisting && <ProviderLimitField ref={limitEdit} key={`${workspaceId}/${sessionId}/${editor.id}/${preview}`} providerId={editor.id} limits={providerLimits} onDirtyChange={setProviderLimitDirty} />}
                </div>

                <div className="mp-sec-divider" aria-hidden="true" />

                <h3>{t("modelConfig.authSection")}</h3>
                <AuthTypeSelect
                  value={editor.authType}
                  onChange={(authType) => {
                    const envName = editor.envName.trim()
                      || `${(editor.id || "provider").replace(/-/g, "_").toUpperCase()}_API_KEY`;
                    setEditor({ ...editor, authType, envName });
                  }}
                />
                <div className="auth-box">
                  {editor.authType === "oauth" ? (() => {
                    if (isOpenCodeProvider(editor.id)) return (
                      <div className="auth-actions">
                        <button type="button" className="btn small outline" onClick={() => { setNativeProvider(editor.id); setTab("accounts"); }}>
                          <Icon name="key" extra="sm" />{t("modelConfig.openCode.configure")}
                        </button>
                      </div>
                    );
                    const login = preview ? data?.loginProviders.find(item => item.id === editor.id) : nativeAuth.providers?.find(item => item.id === editor.id);
                    const authed = Boolean(login?.authenticated);
                    const account = marks ? data?.providers.find((item) => item.id === editor.id)?.auth.account : undefined;
                    return (
                      <>
                        <div className="auth-status">
                          <Icon name={authed ? "check" : nativeAuth.canLogin ? "key" : "info"} extra="sm" />
                          <span>
                            {authed
                              ? <>{t("modelConfig.loginCompleted", { account: account ? ` ${account}` : ` ${t("modelConfig.localOauthCredential")}` })}</>
                              : nativeAuth.canLogin
                                ? t("modelConfig.loginPrompt")
                                : <>{resolvedLanguage === "zh" ? "原生 GUI 登录不可用；现有凭据保持不变。" : "Native GUI login unavailable; existing credentials are unchanged."}</>}
                          </span>
                          <span className={`chip ${authed ? "green" : "gray"} xs`}>{authed ? t("modelConfig.credentialValid") : t("modelConfig.notLoggedIn")}</span>
                        </div>
                        <div className="auth-actions">
                          {preview && data?.loginProviders.find(item => item.id === editor.id)?.flows?.length ? <AppSelect aria-label={resolvedLanguage === "zh" ? "登录方式" : "Login method"} className="select" value={loginFlowByProvider[editor.id] ?? ""} disabled={busy} onChange={event => setLoginFlowByProvider(current => ({ ...current, [editor.id]: event.target.value }))}>{data.loginProviders.find(item => item.id === editor.id)?.flows?.map(flow => <option key={flow.id} value={flow.id}>{flow.name}</option>)}</AppSelect> : null}
                          <button type="button" className={`btn small ${authed ? "outline" : "primary"}`} disabled={busy || !nativeAuth.canLogin || (!preview && !login?.available)} onClick={() => void startLogin(editor.id, loginFlowByProvider[editor.id])}>
                            <Icon name="key" extra="sm" />
                            {authed ? t("modelConfig.relogin") : t("modelConfig.login")}
                          </button>
                          {authed ? (
                            <button type="button" className="btn small outline" disabled={busy} onClick={() => discard.guard(providerFormDirty || modelsYmlDirty || providerLimitDirty, () => { setEditor(null); setTab("accounts"); })}>{resolvedLanguage === "zh" ? "管理账户" : "Manage accounts"}</button>
                          ) : null}
                        </div>
                        <NativeModelSignInStatus auth={nativeAuth} providerId={loginFlowByProvider[editor.id] ?? editor.id} />
                        {nativeAuth.error ? <p role="alert" className="small">{nativeAuth.error}</p> : null}
                      </>
                    );
                  })() : null}
                  {editor.authType === "api-key" ? (
                    <div className="field">
                      <label htmlFor="f-key">API Key</label>
                      <div className="pwd-input">
                        <input
                          className="input mono"
                          id="f-key"
                          type={showKey ? "text" : "password"}
                          value={editor.apiKey}
                          placeholder={t("modelConfig.apiKeyPlaceholder")}
                          autoComplete="off"
                          onChange={(event) => setEditor({ ...editor, apiKey: event.target.value })}
                        />
                        <button
                          type="button"
                          className="pwd-toggle"
                          aria-label={showKey ? t("modelConfig.hideApiKeyAria") : t("modelConfig.showApiKeyAria")}
                          aria-pressed={showKey}
                          data-tip={showKey ? t("common.hide") : t("common.show")}
                          onClick={() => setShowKey((value) => !value)}
                        >
                          <Icon name={showKey ? "eye-off" : "eye"} extra="sm" />
                        </button>
                      </div>
                      <span className="desc">{editor.apiKey ? t("modelConfig.apiKeyHelperConfigured") : t("modelConfig.apiKeyHelperNotConfigured")}</span>
                    </div>
                  ) : null}
                  {editor.authType === "env" ? (() => {
                    const name = editor.envName.trim();
                    const valid = !name || isModelEnvConfigName(name);
                    const saved = data?.providers.find((item) => item.id === editor.id);
                    const detected = saved?.auth.type === "env" && saved.auth.envName === name && saved.auth.hasSecret;
                    return (
                      <div className="field">
                        <label htmlFor="f-env">Environment Variable Name</label>
                        <input
                          className="input mono"
                          id="f-env"
                          value={editor.envName}
                          placeholder={t("modelConfig.envVarPlaceholder")}
                          aria-invalid={!valid}
                          onChange={(event) => setEditor({ ...editor, envName: event.target.value })}
                        />
                        <span className="desc">
                          {!valid
                            ? t("modelConfig.envVarInvalidDesc")
                            : name
                              ? detected
                                ? <span className="auth-env-ok">{t("modelConfig.envVarDetectedDesc", { name })}</span>
                                : preview && marks
                                  ? t("modelConfig.envVarPreviewDesc", { name })
                                  : t("modelConfig.envVarRealDesc", { name })
                              : t("modelConfig.envVarDefaultDesc")}
                        </span>
                      </div>
                    );
                  })() : null}
                  {editor.authType === "command" ? (
                    <div className="field">
                      <label htmlFor="f-cmd">{t("modelConfig.commandAuthLabel")}</label>
                      <input className="input mono" id="f-cmd" value={editor.command} placeholder="!op read op://dev/openai/api-key" onChange={(event) => setEditor({ ...editor, command: event.target.value })} />
                      <span className="desc">{t("modelConfig.commandAuthDesc")}</span>
                    </div>
                  ) : null}
                  {editor.authType === "none" ? (
                    <div className="auth-status" style={{ marginBottom: 0 }}>
                      <Icon name="check" extra="sm" />
                      <span>{t("modelConfig.noneAuthDesc")}</span>
                    </div>
                  ) : null}
                </div>

                <div className="mp-sec-divider" aria-hidden="true" />

                <h3>Endpoint</h3>
                <div className="field">
                  <label htmlFor="f-url">Base URL</label>
                  <input className="input mono" id="f-url" value={editor.endpointUrl} placeholder={(starterOf(editorStart) ?? PROVIDER_STARTERS[0]!).placeholder} onChange={(event) => setEditor({ ...editor, endpointUrl: event.target.value })} />
                  <span className="desc">{t("modelConfig.purposeUi.baseUrlDesc")}</span>
                </div>
                <div className="field mp-proto-field">
                  <label htmlFor="f-api">{t("modelConfig.purposeUi.chatProtocol")}</label>
                  <AppSelect id="f-api" className="select" value={editor.api} onChange={(event) => setEditor({ ...editor, api: event.target.value })}>
                    <option value="">{t("modelConfig.purposeUi.noChatProtocol")}</option>
                    {apiTypesFor("chat", editor.api || undefined).map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </AppSelect>
                  <span className="desc">{editor.api ? t("modelConfig.purposeUi.chatProtocolDesc")
                    : editor.type ? (zh ? "由服务引擎默认使用 OpenAI Chat Completions。" : "This engine defaults to OpenAI Chat Completions.")
                    : t("modelConfig.purposeUi.noChatProtocolDesc")}</span>
                </div>
                <ProviderEngineFields
                  client={client} preview={preview} id={editor.id} type={editor.type} icon={editor.icon}
                  engine={providerBaseline?.id === editor.id && providerBaseline.endpointUrl === editor.endpointUrl &&
                    providerBaseline.discoveryType === editor.discoveryType && providerBaseline.type === editor.type
                    ? providers.find(item => item.id === editor.id)?.engine : undefined}
                  onType={type => setEditor({ ...editor, type })}
                  onIcon={icon => setEditor({ ...editor, icon })}
                />
                {editorRequestLines.length ? (
                  <div className="mp-req-preview" aria-live="polite">
                    <span className="mp-req-label">{t("modelConfig.purposeUi.requestPreview")}</span>
                    {editorRequestLines.map((line) => (
                      <span className="mp-req-line" key={line.url}>
                        <PurposeChip purpose={line.purpose} showChat />
                        <code>POST {line.url}</code>
                      </span>
                    ))}
                  </div>
                ) : null}
                {editorNeedsVersion ? <span className="desc mp-warn"><Icon name="alert" extra="sm" />{t("modelConfig.purposeUi.needsVersionHint")}</span> : null}
              </div>

              <div className="mp-sec" id="mpStepModels">
                <h3><span className="mp-sec-num" aria-hidden="true">2</span>{t("modelConfig.modelsSection")}{editorPurposes.length ? <span className="mp-purpose-sum">{editorPurposes.map(([purpose, count]) => <PurposeChip key={purpose} purpose={purpose} showChat count={count} />)}</span> : null}</h3>
                <p className="sec-desc">{t("modelConfig.purposeUi.modelsDesc", { prefix: editor.id || "provider-id" })}</p>
                <div className="mc-models-bar">
                  <div className="seg" role="tablist" aria-label={t("modelConfig.modelsSourceAria")}>
                    <button type="button" role="tab" aria-selected={modelsTab === "catalog"} className={modelsTab === "catalog" ? "active" : undefined} onClick={() => setModelsTab("catalog")}>OMP Catalog</button>
                    {editor.discoveryType ? (
                      <button type="button" role="tab" aria-selected={modelsTab === "discovery"} className={modelsTab === "discovery" ? "active" : undefined} onClick={() => setModelsTab("discovery")}>Runtime Discovery</button>
                    ) : null}
                    <button type="button" role="tab" aria-selected={modelsTab === "custom"} className={modelsTab === "custom" ? "active" : undefined} onClick={() => setModelsTab("custom")}>Custom Models</button>
                  </div>
                  {(() => {
                    const missing = !editor.id.trim() ? t("modelConfig.fillProviderIdFirst") : !editor.endpointUrl.trim() ? t("modelConfig.fillBaseUrlFirst") : !editorApi ? t("modelConfig.purposeUi.fetchNeedsChat") : "";
                    return (
                      <span className="mc-fetch-group">
                        {missing ? <span className="mc-fetch-reason" role="note"><Icon name="info" extra="sm" />{t("modelConfig.purposeUi.fetchBlocked", { reason: missing })}</span> : null}
                        <button
                          type="button"
                          className="btn small outline mc-fetch-btn"
                          disabled={busy || fetching || missing !== ""}
                          data-tip={missing || t("modelConfig.readProviderModelsTip")}
                          onClick={() => void onFetchModels(editor)}
                        >
                          {fetching ? <><span className="spinner" />{t("modelConfig.fetchingModels")}</> : <><Icon name="refresh" extra="sm" />{t("modelConfig.autoFetchModels")}</>}
                        </button>
                      </span>
                    );
                  })()}
                </div>

                {fetchDetail && !candidates ? (
                  <div className={`test-result ${fetchDetail.ok ? "ok" : "fail"}`} role="status">
                    <Icon name={fetchDetail.ok ? "check" : "alert"} extra="sm" />
                    <div className="tr-lines"><b>{fetchDetail.ok ? t("modelConfig.fetchSuccess") : t("modelConfig.fetchFailed")}</b><span className="mono">{fetchDetail.text}</span></div>
                  </div>
                ) : null}

                {candidates ? (
                  <FetchedModelsPanel
                    providerId={editor.id}
                    editExisting={editExisting}
                    fetchDetail={fetchDetail}
                    candidates={candidates}
                    setCandidates={setCandidates}
                    onImport={(picked) => importCandidates(editor, picked)}
                    onClose={() => { setCandidates(null); setFetchDetail(null); }}
                  />
                ) : null}

                {modelsTab === "catalog" ? (() => {
                  const catalog = editor.models.filter((m) => m.source === "catalog" || m.source === "extension");
                  if (catalog.length === 0) {
                    return <div className="pm-empty"><Icon name="box" extra="sm" />{t("modelConfig.noCatalogModels")}</div>;
                  }
                  return groupedModels(catalog, (model) => {
                    const sel = model.selector || `${editor.id}/${model.id}`;
                    return (
                      <div className={`mdl-edit${model.status !== "available" ? " is-off" : ""}`} key={sel}>
                        <div className="me-head">
                          <span className="mono">{model.id}</span>
                          <span className="muted small">{model.name}</span>
                          {modelTags(model)}
                          <span className="spacer" />
                          <button type="button" className="icon-btn small" data-tip={t("common.edit")} onClick={() => setModelEdit({ kind: "override", modelId: model.id, draft: blankOverrideForm(editor.modelOverrides[model.id]) })}><Icon name="pencil" extra="sm" /></button>
                          <RoleAssignControl
                            selector={sel}
                            open={assignPopSel === sel}
                            roles={rolesForModel(model, editorApi, sel)}
                            disabled={roleBlocked}
                            modCount={roleAssignModCount(roleAssignDraft[sel], roles, sel)}
                            showSave={false}
                            {...(roleAssignDraft[sel] ? { initialPicked: roleAssignDraft[sel] } : {})}
                            onToggle={(next) => setAssignPopSel(next)}
                            onDraftChange={onRoleAssignDraft}
                            onError={toast}
                          />
                        </div>
                        <ModelCaps model={model} />
                      </div>
                    );
                  });
                })() : null}

                {modelsTab === "discovery" ? (
                  <div className="kv-list">
                    <div className="kv-row"><span className="k">Discovery Type</span><span className="v"><span className="chip-code">{editor.discoveryType}</span></span></div>
                    <div className="kv-row"><span className="k">{resolvedLanguage === "zh" ? "采用服务端 reasoning 配置" : "Use server reasoning config"}</span><span className="v"><input type="checkbox" checked={editor.advertisedReasoning !== false} onChange={event => setEditor({ ...editor, advertisedReasoning: event.target.checked })} /><span className="tiny muted">{resolvedLanguage === "zh" ? "读取 /v1/models 的 ladder、none 和 reasoning:false；关闭则沿用目录推断。" : "Read ladder, none, and reasoning:false from /v1/models; when off, infer from the catalog."}</span></span></div>
                    <div className="kv-row"><span className="k">{resolvedLanguage === "zh" ? "Timeout（ms）" : "Timeout (ms)"}</span><span className="v">
                      <input className="input mono" type="number" style={{ width: 120 }} value={editor.discoveryTimeoutMs ?? ""} onChange={(event) => {
                        const next = { ...editor };
                        if (event.target.value === "") delete next.discoveryTimeoutMs;
                        else next.discoveryTimeoutMs = Number(event.target.value);
                        setEditor(next);
                      }} />
                    </span></div>
                    <div className="kv-row">
                      <span className="k">{t("modelConfig.probeScan")}</span>
                      <span className="v" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button type="button" className="btn small outline" disabled={busy || probing.has(editor.id || EDITOR_PENDING_KEY)} onClick={() => void onProbe(editor.id, editor.endpointUrl || undefined, editorTestSecret(editor), editor.discoveryType || undefined, editor.discoveryTimeoutMs)}>
                          {probing.has(editor.id || EDITOR_PENDING_KEY) ? t("modelConfig.probing") : t("modelConfig.probe")}
                        </button>
                        <button type="button" className="btn small outline" disabled={busy || availabilityRefreshing} onClick={() => void refreshAvailability()}>{t("modelConfig.rescan")}</button>
                      </span>
                    </div>
                    {probeResult ? <DiscoveryResultBlock result={probeResult} /> : null}
                    <p className="sec-desc" style={{ marginTop: 8 }}>{t("modelConfig.probeNotice")}</p>
                  </div>
                ) : null}

                {modelsTab === "custom" ? (
                  <>
                    {editor.models.some((m) => m.source === "custom") ? null : (
                      <div className="mc-models-empty" data-purpose={addPurpose}>
                        <span className="mc-models-empty-ic" aria-hidden="true"><Icon name={PURPOSE_ICON[addPurpose]} /></span>
                        <div><b>{t("modelConfig.purposeUi.emptyTitle", { purpose: purposeLabel(addPurpose) })}</b><span>{addPurpose === "chat" && editorApi ? t("modelConfig.purposeUi.emptyChat") : t("modelConfig.purposeUi.runnerNoModelList")}</span></div>
                      </div>
                    )}
                    {groupedModels(editor.models.filter((m) => m.source === "custom"), (model) => {
                      const index = editor.models.indexOf(model);
                      const sel = model.selector || `${editor.id}/${model.id}`;
                      return (
                        <div className="mdl-edit" key={`${model.id}-${index}`}>
                          <div className="me-head">
                            <span className="mono">{model.id || t("modelConfig.newModel")}</span>
                            <span className="muted small">{model.name}</span>
                            {modelTags(model)}
                            <span className="spacer" />
                            <button type="button" className="icon-btn small" data-tip={t("common.edit")} onClick={() => setModelEdit({ kind: "custom", index, draft: blankCustomForm(model) })}><Icon name="pencil" extra="sm" /></button>
                            <RoleAssignControl
                              selector={sel}
                              open={assignPopSel === sel}
                              roles={rolesForModel(model, editorApi, sel)}
                              disabled={roleBlocked || !model.id}
                              modCount={roleAssignModCount(roleAssignDraft[sel], roles, sel)}
                              showSave={false}
                              {...(roleAssignDraft[sel] ? { initialPicked: roleAssignDraft[sel] } : {})}
                              onToggle={(next) => setAssignPopSel(next)}
                              onDraftChange={onRoleAssignDraft}
                              onError={toast}
                            />
                            <button type="button" className="icon-btn small" data-tip={t("common.delete")} onClick={() => {
                              const models = editor.models.filter((_, i) => i !== index);
                              setEditor({ ...editor, models });
                            }}><Icon name="trash" extra="sm" /></button>
                          </div>
                          <ModelCaps model={model} />
                        </div>
                      );
                    })}
                    <button type="button" className={`btn mc-add-model ${editor.models.some((m) => m.source === "custom") ? "outline" : "primary"}`} onClick={() => setModelEdit({ kind: "add", draft: addModelDraft() })}><Icon name="plus" extra="sm" />{addPurpose === "chat" ? t("modelConfig.addModel") : t("modelConfig.purposeUi.addPurposeModel", { purpose: purposeLabel(addPurpose) })}</button>
                  </>
                ) : null}
              </div>

              <details className="mp-advanced">
                <summary data-marker="none"><span className="tw"><Icon name="chevron-r" extra="sm" /></span>{t("modelConfig.advancedSettingsSummary")} <span className="hint">Custom Headers · Strict Tools · Transport · Remote Compaction</span></summary>
                <div className="adv-body">
                  <div className="f-grid">
                    <div className="field span2">
                      <label>{t("modelConfig.customHeadersLabel")}</label>
                      <textarea className="input mono" rows={3} value={editor.headersText} placeholder={"X-Org-Id: org-123\nX-Api-Version: 2"} onChange={(event) => setEditor({ ...editor, headersText: event.target.value })} />
                    </div>
                    <div className="kv-row" style={{ border: "none", padding: "4px 0" }}>
                      <span className="k">Disable Strict Tools</span>
                      <span className="v">
                        <button type="button" className={`switch${editor.disableStrictTools ? " on" : ""}`} role="switch" aria-checked={editor.disableStrictTools} onClick={() => setEditor({ ...editor, disableStrictTools: !editor.disableStrictTools })} />
                        <span className="desc">{t("modelConfig.disableStrictToolsDesc")}</span>
                      </span>
                    </div>
                    <div className="field">
                      <label>Transport</label>
                      <AppSelect className="select" value={editor.transport} onChange={(event) => setEditor({ ...editor, transport: event.target.value as "" | "pi-native" })}>
                        <option value="">{t("modelConfig.httpSseDefault")}</option>
                        <option value="pi-native">pi-native</option>
                      </AppSelect>
                    </div>
                    <div className="kv-row span2" style={{ border: "none", padding: "4px 0" }}>
                      <span className="k">Remote Compaction</span>
                      <span className="v">
                        <button type="button" className={`switch${editor.remoteCompactionEnabled ? " on" : ""}`} role="switch" aria-checked={editor.remoteCompactionEnabled} onClick={() => setEditor({ ...editor, remoteCompactionEnabled: !editor.remoteCompactionEnabled })} />
                        <span className="desc">{t("modelConfig.remoteCompactionDesc")}</span>
                      </span>
                    </div>
                    {editor.remoteCompactionEnabled ? (
                      <>
                        <div className="field"><label>Compaction Endpoint</label><input className="input mono" value={editor.remoteCompactionEndpoint} onChange={(event) => setEditor({ ...editor, remoteCompactionEndpoint: event.target.value })} /></div>
                        <div className="field"><label>Compaction Model</label><input className="input mono" value={editor.remoteCompactionModel} onChange={(event) => setEditor({ ...editor, remoteCompactionModel: event.target.value })} /></div>
                      </>
                    ) : null}
                  </div>
                </div>
              </details>

              <ModelOverrideRules key={editor.id} keys={Object.keys(editor.modelOverrides)}
                onEdit={modelId => setModelEdit({ kind: "override", modelId, draft: blankOverrideForm(editor.modelOverrides[modelId]) })}
                onRemove={modelId => {
                  const modelOverrides = { ...editor.modelOverrides };
                  delete modelOverrides[modelId];
                  setEditor({ ...editor, modelOverrides });
                }} />

              <StructuredEditor
                language="yaml"
                value={modelsYmlValue}
                onChange={setModelsYmlDraft}
                allowEmpty={false}
                readOnly={providerCardLocked}
                disabled={providerCardLocked}
                title={providerYamlId || t("modelConfig.providerYamlTitle")}
                path={providerYamlId ? `models.yml · providers.${providerYamlId}` : "models.yml"}
                minHeight={320}
                maxHeight={420}
                dirty={modelsYmlEdited}
                saving={busy}
                saveDisabled={!providerYamlId || (!modelsYmlDirty && !providerFormDirty) || providerCardLocked}
                saveHint={!providerYamlId ? t("modelConfig.fillProviderIdSaveHint") : ""}
                onSave={(text) => void persistModelsYml(text, providerFormDirty, false)}
              />

              {editorIssues.length ? (
                <div className="mp-issues" role="alert">
                  <b><Icon name="alert" extra="sm" />{t("modelConfig.purposeUi.issuesTitle")}</b>
                  <ul>{editorIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul>
                </div>
              ) : null}
              <div className="mp-foot" id="mpStepVerify">
                <span className="mp-foot-step" aria-hidden="true"><span className="mp-sec-num">3</span></span>
                <button type="button" className="btn outline" onClick={closeProviderEditor}>{t("common.cancel")}</button>
                <span className="mp-foot-path mono ellipsis" data-tip={data?.modelsPath ?? "models.yml"}><Icon name="file" extra="sm" />{t("modelConfig.purposeUi.writesTo", { file: data?.modelsPath ?? "models.yml" })}</span>
                {editExisting && !preview ? (
                  confirmDelete ? (
                    <span className="confirm-delete" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <span className="desc">{t("modelConfig.deleteProviderNotice")}</span>
                      <button type="button" className="btn danger" disabled={busy} onClick={() => void deleteProvider(editor.id)}>{t("modelConfig.confirmDelete")}</button>
                      <button type="button" className="btn outline" onClick={() => setConfirmDelete(false)}>{t("common.cancel")}</button>
                    </span>
                  ) : (
                    <button type="button" className="btn danger" disabled={busy} onClick={() => setConfirmDelete(true)}><Icon name="trash" extra="sm" />{t("common.delete")}</button>
                  )
                ) : null}
                <span className="right">
                  {testResult && testResult.source === "editor" ? (
                    <span className={`test-result inline ${testResult.ok ? "ok" : "fail"}`} role="status">
                      <Icon name={testResult.ok ? "check" : "alert"} extra="sm" />
                      <div className="tr-lines">
                        <b>{testResult.ok ? t("modelConfig.connectionSuccess") : t("modelConfig.connectionFailed")}</b>
                        <span className="mono">{testResult.detail} · {testResult.latencyMs}ms</span>
                      </div>
                    </span>
                  ) : null}
                  <button type="button" className="btn outline" disabled={busy || testing.has(editExisting ? editor.id : EDITOR_PENDING_KEY)} onClick={() => void onTest("editor", editExisting ? editor.id : undefined, editorApi, editor.endpointUrl, editorTestSecret(editor))}>{testing.has(editExisting ? editor.id : EDITOR_PENDING_KEY) ? t("modelConfig.testingConnection") : t("modelConfig.testConnection")}</button>
                  <button type="submit" className="btn primary" disabled={busy || editorIssues.length > 0} data-tip={editorIssues[0]}><Icon name="check" extra="sm" />{editExisting ? t("modelConfig.saveChanges") : t("modelConfig.addProvider")}</button>
                </span>
              </div>
            </form>

            </>
          ) : (
            <>
              {/* One refresh: the Runtime refresh re-reads local configuration afterwards, so a separate "reload" would only duplicate it. */}
              <ModelAvailabilityStrip
                counts={availCount === undefined ? t("modelConfig.providersCountAria", { count: providers.length })
                  : t("modelConfig.providerCounts", { total: providers.length, available: availCount })}
                availability={availability}
                refreshing={availabilityRefreshing} canRefresh={!busy && (preview || !!data)} runtimeRefresh={preview || runtimeAvailable}
                demo={preview && marks} onRefresh={() => void refreshAvailability()}>
                <button type="button" className="btn primary" onClick={() => { setModelEdit(null); setEditor(blankDraft()); setEditExisting(false); setPresetOpen(false); setPresetSel(null); setConfirmDelete(false); setTestResult(null); }}><Icon name="plus" extra="sm" />{t("modelConfig.addProvider")}</button>
              </ModelAvailabilityStrip>
              {data ? <ImageBudgetField value={data.fallbackImageCountBudget} draft={budgetDraft} busy={busy}
                onChange={setBudgetDraft} onSave={saveImageBudget} /> : null}
              <div className="mr-toolbar mc-pv-filters">
                <input className="input" placeholder={t("modelConfig.searchProviderPlaceholder")} aria-label={t("modelConfig.searchProviderPlaceholder")} value={query} onChange={(event) => setQuery(event.target.value)} />
                <span className="spacer" />
                <span className="seg src-filter" role="tablist" aria-label={t("modelConfig.sourceFilterAria")}>
                  <button type="button" className={sourceFilter === "all" ? "active" : undefined} onClick={() => setSourceFilter("all")}>{t("common.all")}</button>
                  <button type="button" className={sourceFilter === "native" ? "active" : undefined} onClick={() => setSourceFilter("native")}>{t("modelConfig.nativeFilter")}</button>
                  <button type="button" className={sourceFilter === "third" ? "active" : undefined} onClick={() => setSourceFilter("third")}>{t("modelConfig.customFilter")}</button>
                </span>
                {presentPurposes.some((purpose) => purpose !== "chat") ? (
                  <span className="seg mc-purpose-filter" role="tablist" aria-label={t("modelConfig.purposeUi.filterAria")}>
                    <button type="button" role="tab" aria-selected={purposeFilter === "all"} className={purposeFilter === "all" ? "active" : undefined} onClick={() => setPurposeFilter("all")}>{t("modelConfig.purposeUi.filterAll")}</button>
                    {presentPurposes.map((purpose) => (
                      <button type="button" role="tab" key={purpose} aria-selected={purposeFilter === purpose} data-purpose={purpose} className={purposeFilter === purpose ? "active" : undefined} onClick={() => setPurposeFilter(purpose)}>
                        <Icon name={PURPOSE_ICON[purpose]} extra="sm" />{purposeLabel(purpose)}
                      </button>
                    ))}
                  </span>
                ) : null}
              </div>
              {!data && !loadError ? (
                <div className="pv-list is-pending" role="status">
                  <Icon name="refresh" extra="sm" />
                  <span>{t("modelConfig.readingLocalConfig")}</span>
                </div>
              ) : (
              <>
              {filtered.length === 0 ? <div className="empty"><Icon name="search" />{providers.length === 0 ? t("modelConfig.noProviders") : purposeFilter !== "all" ? t("modelConfig.purposeUi.noPurposeMatch") : t("modelConfig.noMatchingProviders")}</div> : null}
              <div className={`pv-list${draggingId && dragPhase === "dragging" ? " is-sorting" : ""}`} ref={listRef}>
              {filtered.map((provider) => {
                const inFlightCap = providerLimits.values?.[provider.id];
                const open = expanded.has(provider.id);
                const modelCountLabel = t("modelConfig.modelCount", { count: provider.models.length });
                const toggleModels = () => setExpanded((current) => {
                  const next = new Set(current);
                  if (next.has(provider.id)) next.delete(provider.id);
                  else next.add(provider.id);
                  return next;
                });
                // The Host also uses offline for configured providers missing from a registry snapshot.
                const status = !provider.enabled ? "disabled"
                  : provider.status !== "offline" || preview ? provider.status
                  : catalogComplete ? "no-models" : "unverified";
                const st = STATUS_META[status];
                const cardCls = status === "disabled" ? "is-disabled"
                  : st.chip === "red" ? "is-error" : st.chip === "amber" ? "is-warn" : "";
                const custom = SOURCE_GROUP(provider.source) !== "native";
                const subline = provider.endpointUrl || (provider.enabled && formatProviderStatusDetail(provider.statusDetail, t, marks, resolvedLanguage === "zh"));
                const dragging = draggingId === provider.id;
                const dragClass = dragging ? (dragPhase === "settling" ? " is-settling" : " is-dragging") : "";
                return (
                  <div className={`pv-card ${cardCls}${dragClass}`} data-id={provider.id} key={provider.id}>
                    <div className="pv-head" onClick={(event) => {
                      if (!(event.target as Element).closest("button")) toggleModels();
                    }}>
                      <button
                        type="button"
                        className="pv-drag"
                        aria-label={t("modelConfig.dragAdjustOrder", { name: provider.name })}
                        data-tip={t("modelConfig.drag")}
                        onPointerDown={(event) => onProviderDragPointerDown(event, provider.id)}
                      />
                      <ProviderIcon variant="tile" id={provider.id} name={provider.name} website={provider.website} endpointUrl={provider.endpointUrl}
                        fallback={provider.icon?.trim() ? <RuntimeProviderIcon id={provider.id} icon={provider.icon} client={client} preview={preview} /> : undefined} />
                      <div className="pv-title">
                        <div className="pv-name">
                          <span className="pv-name-text">{provider.name}</span>
                          {custom ? <span className="chip gray xs">{t("modelConfig.customProviderBadge")}</span> : null}
                          {status !== "available" ? <span className={`chip ${st.chip} xs`}>{t(status === "disabled" ? "modelConfig.disabled" : `modelConfig.providerStatus.${status}`)}</span> : null}
                          {(providerPurposes.get(provider.id) ?? []).filter(([purpose]) => purpose !== "chat").map(([purpose, count]) => <PurposeChip key={purpose} purpose={purpose} count={count || undefined} />)}
                          {inFlightCap ? <span className="chip gray xs" data-tip={t("modelConfig.inFlightCapTooltip", { count: inFlightCap })}>{t("modelConfig.inFlightCapBadge", { count: inFlightCap })}</span> : null}
                        </div>
                        <div className="pv-sub">
                          <span className="pv-id">{provider.id}</span>
                          {subline ? <span className="pv-url ellipsis" data-tip={provider.endpointUrl || undefined}>{subline}</span> : null}
                        </div>
                        {provider.engine ? <div className="pv-engine"><ProviderEngineStatus engine={provider.engine} /></div> : null}
                      </div>
                      {/* At rest the tail shows the model count; on hover or focus the row tools take its place. */}
                      <div className="pv-tail">
                        <span className="pv-count"><span className={`pv-dot dot ${st.dot || "gray"}`} />{modelCountLabel}</span>
                        <span className="pv-tools">
                          <button type="button" className={`pv-act is-action${testing.has(provider.id) ? " is-testing" : ""}`} disabled={busy || testing.has(provider.id)} data-tip={t("common.test")} aria-label={t("modelConfig.testConnection")} onClick={() => void onTest("list", provider.id)}><Icon name="pulse" /></button>
                          <button type="button" className="pv-act is-action" disabled={busy || availabilityRefreshing} data-tip={t("common.refresh")} aria-label={t("modelConfig.refreshModels")} onClick={() => void refreshAvailability()}><Icon name="refresh" /></button>
                          <button type="button" className="pv-act is-action is-edit" data-tip={t("common.edit")} aria-label={t("modelConfig.editProvider")} onClick={() => { setModelEdit(null); setEditor(draftFromProvider(provider)); setEditExisting(true); setConfirmDelete(false); setTestResult(null); }}><Icon name="pencil" /></button>
                          <button type="button" className="pv-act is-action is-copy" data-tip={t("common.copy")} aria-label={t("modelConfig.copyProviderId")} onClick={() => { void navigator.clipboard.writeText(provider.id); toast(`${t("common.copied")} ${provider.id}`); }}><Icon name="copy" /></button>
                        </span>
                      </div>
                      <div className="pv-acts">
                        <span className="pv-act is-switch">
                          <button
                            type="button"
                            className={`switch${provider.enabled ? " on" : ""}`}
                            role="switch"
                            aria-checked={provider.enabled}
                            aria-label={provider.enabled ? t("modelConfig.disableProvider", { name: provider.name }) : t("modelConfig.enableProvider", { name: provider.name })}
                            disabled={busy}
                            onClick={(event) => {
                              event.stopPropagation();
                              void toggleEnabled(provider);
                            }}
                          />
                        </span>
                        <button
                          type="button"
                          className="pv-act is-expand"
                          aria-label={`${provider.name} · ${modelCountLabel}`}
                          aria-expanded={open}
                          onClick={toggleModels}
                        >
                          <span className={`pv-expand-chev${open ? " open" : ""}`}><Icon name="chevron-r" /></span>
                        </button>
                      </div>
                    </div>
                    <ProviderDeprecation info={provider.deprecation} />
                    {testResult && testResult.source === "list" && testResult.providerId === provider.id ? (
                      <ProviderTestRow result={testResult} />
                    ) : null}
                    <div className={`pv-models-shell${open ? " open" : ""}`} aria-hidden={!open}>
                      <div className="pv-models">
                        {open && (provider.models.length === 0 ? <div className="pm-empty"><Icon name="box" extra="sm" />{t("modelConfig.noModels")}</div> : <ModelRows models={provider.models}>{(model, index) => (
                          <div className={`pm-row${status !== "unverified" && model.status !== "available" ? " is-off" : ""}`} key={model.selector} style={{ "--pm-i": index } as CSSProperties}>
                            <span className="pm-name"><span className={`dot ${status === "unverified" ? "gray" : model.status === "available" ? "green" : "amber"}`} />{model.name}</span>
                            <span className="pm-sel ellipsis">{model.selector}</span>
                            <span className="pm-meta">
                              <PurposeChip purpose={modelPurpose(model, provider.api)} />
                              {modelPurpose(model, provider.api) === "chat" ? <span className="chip gray xs">{fmtK(model.contextWindow)} ctx</span> : null}
                              {model.image && modelPurpose(model, provider.api) === "chat" ? <span className="chip blue xs chip-icon" data-tip={t("modelConfig.purposeUi.imageInputLabel")}><Icon name="eye" extra="sm" /></span> : null}
                              {model.reasoning ? <span className="chip purple xs chip-icon" data-tip={t("modelConfig.badgeReasoning")}><Icon name="brain" extra="sm" /></span> : null}
                              {model.tools ? <span className="chip gray xs chip-icon" data-tip={t("modelConfig.badgeTools")}><Icon name="wrench" extra="sm" /></span> : null}
                            </span>
                            <button type="button" className="icon-btn small" data-tip={t("common.copy")} onClick={() => { void navigator.clipboard.writeText(model.selector); toast(t("modelConfig.copiedSelector", { selector: model.selector })); }}><Icon name="copy" extra="sm" /></button>
                            {(model.source === "catalog" || model.source === "extension") ? (
                              <button type="button" className="icon-btn small" data-tip={t("common.edit")} onClick={() => {
                                setModelEdit({ kind: "override", modelId: model.id, draft: blankOverrideForm(provider.modelOverrides?.[model.id]), providerId: provider.id });
                              }}><Icon name="pencil" extra="sm" /></button>
                            ) : model.source === "custom" ? (
                              <button type="button" className="icon-btn small" data-tip={t("common.edit")} onClick={() => {
                                const index = provider.models.findIndex((item) => item.id === model.id && item.source === "custom");
                                if (index >= 0) setModelEdit({ kind: "custom", index, draft: blankCustomForm(model), providerId: provider.id });
                              }}><Icon name="pencil" extra="sm" /></button>
                            ) : null}
                            <RoleAssignControl
                              selector={model.selector}
                              open={assignPopSel === model.selector}
                              roles={rolesForModel(model, provider.api, model.selector)}
                              modCount={assignModCounts[model.selector] ?? 0}
                              showSave={true}
                              onToggle={(next) => setAssignPopSel(next)}
                              disabled={roleBlocked}
                              onCommit={commitRoleAssign}
                              onError={toast}
                            />
                          </div>
                        )}</ModelRows>)}
                      </div>
                    </div>
                  </div>
                );
              })}
              </div>
              </>
              )}
              {/* Native sign-in and authorized rosters are a secondary tool here (the Accounts tab owns sign-in), so they sit after the list, folded. */}
              <NativeModelAccessPane context={modelContext} auth={nativeAuth} visible={shownTab === "providers"} selected={nativeProvider} onSelect={setNativeProvider} onChanged={() => { void refresh(); }} />
              <ModelFrontierSection providers={providers} roles={roles} initiallyOpen={openFrontier} />
              <div className="mp-sec">
                <h3>{t("modelConfig.providerOrderTitle")} <span className="chip-code">modelProviderOrder</span></h3>
                <p className="sec-desc">{t("modelConfig.providerOrderSubtitle")}</p>
                {orderEdit ? (
                  <>
                    <div className="cycle-pool">
                      {orderDraft.map((id, index) => (
                        <span key={id} className="cycle-chip" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                          <span className="mono">{id}</span>
                          <button type="button" className="icon-btn small" disabled={index === 0} aria-label={t("modelConfig.moveUp")} onClick={() => setOrderDraft((current) => {
                            if (index === 0) return current;
                            const next = current.slice();
                            const prev = next[index - 1]!;
                            next[index - 1] = next[index]!;
                            next[index] = prev;
                            return next;
                          })}><Icon name="arrow-l" extra="sm" /></button>
                          <button type="button" className="icon-btn small" disabled={index === orderDraft.length - 1} aria-label={t("modelConfig.moveDown")} onClick={() => setOrderDraft((current) => {
                            if (index >= current.length - 1) return current;
                            const next = current.slice();
                            const after = next[index + 1]!;
                            next[index + 1] = next[index]!;
                            next[index] = after;
                            return next;
                          })}><Icon name="arrow-r" extra="sm" /></button>
                          <span className="chip-remove" role="button" tabIndex={0} onClick={() => setOrderDraft((current) => current.filter((item) => item !== id))}><Icon name="x" /></span>
                        </span>
                      ))}
                    </div>
                    <div className="cycle-pool">
                      <span className="cycle-pool-label">{t("modelConfig.availableToAdd")}</span>
                      {providers.filter((provider) => !orderDraft.includes(provider.id)).map((provider) => (
                        <button type="button" key={provider.id} className="btn small outline" onClick={() => setOrderDraft((current) => [...current, provider.id])}>{provider.name}</button>
                      ))}
                    </div>
                    <div className="cycle-edit-actions">
                      <button type="button" className="btn small primary" disabled={busy} onClick={() => void saveProviderOrder()}><Icon name="check" extra="sm" />{t("modelConfig.saveOrder")}</button>
                      <button type="button" className="btn small outline" onClick={() => setOrderEdit(false)}>{t("common.cancel")}</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="cycle-flow">
                      {(data?.modelProviderOrder ?? []).length === 0 ? <span className="muted small">{t("modelConfig.notConfigured")}</span> : (data?.modelProviderOrder ?? []).map((id, index) => (
                        <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                          {index ? <span className="cycle-arrow"><Icon name="arrow-r" extra="sm" /></span> : null}
                          <span className="cycle-chip"><span className="mono">{id}</span></span>
                        </span>
                      ))}
                    </div>
                    <div style={{ marginTop: 12 }}><button type="button" className="btn small outline" onClick={() => { setOrderEdit(true); setOrderDraft([...(data?.modelProviderOrder ?? [])]); }}><Icon name="pencil" extra="sm" />{t("modelConfig.editOrder")}</button></div>
                  </>
                )}
              </div>
            </>
          )}
            {modelEditView && modelEditHost ? createPortal(
              <ModelParametersDialog context={modelContext} availableModels={usable} modelEditLeaving={modelEditLeaving} setModelEdit={setModelEdit} modelEditView={modelEditView} t={t} client={client} preview={preview} modelEditHost={modelEditHost} data={data} persistProviderDraft={persistProviderDraft} setEditor={setEditor} toast={toast} setModelsTab={setModelsTab} />
            , document.body) : null}
          </div>
        </section>)}

        {visited.has("roles") && (<section id="mcPanelRoles" role="tabpanel" aria-labelledby="mcTabRoles" hidden={shownTab !== "roles"} {...tabPanelMotion("roles")}>
          <div className={roleLive ? `mc-view ${pagePhaseClass(rolePhase)}` : "mc-view"} data-page-dir={pageDir(roleDir)}>
          {roleDraft ? (
            <>
              <div className="mr-toolbar">
                <button type="button" className="icon-btn" onClick={closeRoleEditor}><Icon name="arrow-l" /></button>
                <b style={{ fontSize: "var(--fs-14)" }}>{roleDraft.name}</b>
                <span className="chip-code">{roleDraft.alias}</span>
                <span className={`chip ${roleDraft.builtin ? "gray" : "purple"} xs`}>{roleDraft.builtin ? t("modelConfig.builtinRole") : t("modelConfig.customRole")}</span>
                <span className="chip blue xs">{scopeLabel}</span>
                {!sessionOnly && !roleDraft.builtin ? (
                  <button type="button" className="btn small danger" disabled={roleBlocked} onClick={() => void deleteCustomRole(roleDraft.id)}>{t("common.delete")}</button>
                ) : null}
              </div>
              {roleDraft.issue ? (
                <div className={`role-issue-banner${roleDraft.issue.kind === "model-missing" || roleDraft.issue.kind === "provider-down" ? " err" : ""}`}>
                  <Icon name="alert" extra="sm" />
                  <div><div className="rib-title">{roleDraft.issue.detail}</div></div>
                </div>
              ) : null}
              {!sessionOnly && !roleDraft.builtin ? (
                <div className="mp-sec">
                  <h3>{t("modelConfig.identity")}</h3>
                  <p className="sec-desc">{t("modelConfig.identityDesc", { id: roleDraft.id || "id" })}</p>
                  <div className="f-grid">
                    <div className="field">
                      <label htmlFor="role-id">id</label>
                      <input
                        className="input mono"
                        id="role-id"
                        value={roleDraft.id}
                        onChange={(event) => {
                          const nextId = event.target.value;
                          setRoleDraft({ ...roleDraft, id: nextId, alias: `@${nextId.trim()}` });
                        }}
                      />
                      <span className="desc">{t("modelConfig.roleIdHint")}</span>
                    </div>
                    <div className="field">
                      <label htmlFor="role-name">{t("modelConfig.roleName")}</label>
                      <input className="input" id="role-name" value={roleDraft.name} onChange={(event) => setRoleDraft({ ...roleDraft, name: event.target.value })} />
                    </div>
                    <div className="field span2">
                      <label htmlFor="role-desc">{t("modelConfig.roleDesc")}</label>
                      <textarea className="input" id="role-desc" rows={2} value={roleDraft.desc} onChange={(event) => setRoleDraft({ ...roleDraft, desc: event.target.value })} />
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="mp-sec">
                <h3>{t("modelConfig.modelRouting")}</h3>
                <p className="sec-desc">{roleHint ?? t("modelConfig.modelRoutingDesc", { scope: scopeLabel })}</p>
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="k">{t("modelConfig.primaryModel")}</span>
                    <span className="v">
                      <RoleModelPicker
                        value={roleDraft.primary}
                        disabled={roleBlocked}
                        allowClear
                        catalogComplete={catalogComplete}
                        unavailableReason={roleDraft.issue?.detail}
                        groups={roleGroups(roleDraft.id)}
                        onChange={(primary) => setRoleDraft(withRoleModel(roleDraft, primary, availableBySelector.get(primary)))}
                      />
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="k">{t("modelConfig.thinkingEffort")}</span>
                    <span className="v">
                      <RoleThinkingSeg sessionOnly={sessionOnly} role={roleDraft} model={availableBySelector.get(roleDraft.primary)} onChange={setRoleDraft} />
                    </span>
                  </div>
                </div>
              </div>
              {roleDraft.id === "judge" ? <RuntimeCredentials client={client} preview={preview} controller={nativeAuth} visible={shownTab === "roles"} onChanged={refresh} /> : <><ModelSystemTemplateInspector context={modelContext} selector={roleDraft.primary} visible={shownTab === "roles" && !!roleDraft.primary} /><ModelCompactionPane client={client} context={{ sessionId, available: runtimeAvailable, capabilities }} visible={shownTab === "roles"} models={usable} providers={orderedProviders} initialSelector={roleDraft.primary} onSaved={refresh} /></>}
              {roleDraft.id === "image" || roleDraft.id === "speech" ? (
                <div className="mp-sec mc-role-tool" data-purpose={roleDraft.id === "image" ? "image" : "tts"}>
                  <h3><Icon name={roleDraft.id === "image" ? "image" : "speaker"} extra="sm" />{t("modelConfig.purposeUi.chatToolTitle")}</h3>
                  <p className="sec-desc">{roleDraft.id === "image" ? t("modelConfig.purposeUi.imageChainDesc") : t("modelConfig.purposeUi.speechChainDesc")}</p>
                  <FeatureSettingsPane group="models" keys={[roleDraft.id === "image" ? "generate_image.enabled" : "speechgen.enabled"]} client={client} context={{ sessionId, available: runtimeAvailable, capabilities }} visible={shownTab === "roles"} />
                </div>
              ) : null}
              {!sessionOnly && !sessionRoles.disabled && <>
              <div className="mp-sec">
                <h3>{t("modelConfig.fallbackChains")}</h3>
                <p className="sec-desc">{t("modelConfig.fallbackChainsDesc")}</p>
                <div className="kv-list">
                  <div className="kv-row">
                    <span className="k">Recovery</span>
                    <span className="v">
                      <AppSelect
                        className="select"
                        value={revertPolicyDraft ?? data?.fallbackRevertPolicy ?? "cooldown-expiry"}
                        onChange={(event) => setRevertPolicyDraft(event.target.value as ModelFallbackRevertPolicy)}
                      >
                        <option value="cooldown-expiry">cooldown-expiry</option>
                        <option value="never">never</option>
                      </AppSelect>
                    </span>
                  </div>
                </div>
                <div className="cycle-pool" style={{ marginTop: 8 }}>
                  {(fallbackDraft ?? data?.fallbackChains[roleDraft.id] ?? data?.fallbackChains[roleDraft.primary] ?? []).map((selector, index, chain) => (
                    <span key={selector} className="cycle-chip">
                      <span className="mono">{selector}</span>
                      <button type="button" className="icon-btn small" aria-label={t("modelConfig.moveUp")} disabled={index === 0} onClick={() => { const next = [...chain]; [next[index - 1], next[index]] = [next[index]!, next[index - 1]!]; setFallbackDraft(next); }}><Icon name="chevron-u" extra="sm" /></button>
                      <button type="button" className="icon-btn small" aria-label={t("modelConfig.moveDown")} disabled={index === chain.length - 1} onClick={() => { const next = [...chain]; [next[index + 1], next[index]] = [next[index]!, next[index + 1]!]; setFallbackDraft(next); }}><Icon name="chevron-d" extra="sm" /></button>
                      <span className="chip-remove" role="button" tabIndex={0} onClick={() => {
                        const current = fallbackDraft ?? data?.fallbackChains[roleDraft.id] ?? data?.fallbackChains[roleDraft.primary] ?? [];
                        setFallbackDraft(current.filter((item) => item !== selector));
                      }}><Icon name="x" /></span>
                    </span>
                  ))}
                </div>
                <div className="cycle-pool">
                  <span className="cycle-pool-label">{t("modelConfig.addToFallback")}</span>
                  <RoleModelPicker ariaLabel={t("modelConfig.addToFallback")} value="" groups={fallbackGroups} onChange={selector => { if (selector) setFallbackDraft([...(fallbackDraft ?? data?.fallbackChains[roleDraft.id] ?? data?.fallbackChains[roleDraft.primary] ?? []), selector]); }} />

                </div>
                <div style={{ marginTop: 10 }}>
                  <button type="button" className="btn small outline" disabled={busy || (!roleDraft.primary && revertPolicyDraft === null)} onClick={() => void saveFallback(roleDraft.id, roleDraft.primary)}>{t("modelConfig.saveFallback")}</button>
                </div>
              </div>
              <StructuredEditor
                language="yaml"
                value={configYmlValue}
                onChange={setConfigYmlDraft}
                allowEmpty={false}
                readOnly={roleCardLocked}
                disabled={roleCardLocked}
                title={roleDraft.id}
                path={`config.yml · modelRoles.${roleDraft.id}`}
                minHeight={280}
                maxHeight={400}
                dirty={configYmlEdited}
                saving={busy}
                saveDisabled={(!configYmlDirty && !roleFormDirty) || roleCardLocked}
                onSave={(text) => void persistConfigYml(text, roleFormDirty, false)}
              />
              </>}
              <div className="mp-foot">
                <button type="button" className="btn outline" onClick={closeRoleEditor}>{t("common.back")}</button>
                <span className="right"><button type="button" className="btn primary" disabled={roleBlocked} onClick={() => void onSaveRoles()}><Icon name="check" extra="sm" />{t("modelConfig.saveToStorage", { storage: scopeLabel })}</button></span>
              </div>
            </>
          ) : (
            <>
              <div className="mr-toolbar mc-role-toolbar">
                <RoleStorageControls roles={sessionRoles} busy={busy} projectAvailable={!!data?.projectScopeAvailable} onChange={setRoleStorage} />
                <b>{t("modelConfig.roleRouting")}</b>
                <span className="mr-count">{roles.length}</span>
                <span className="spacer" />
                {!sessionOnly && <button type="button" className="btn primary" disabled={roleBlocked} onClick={() => setCreateRoleOpen(true)}><Icon name="plus" extra="sm" />{t("modelConfig.createCustomRole")}</button>}
              </div>
              {roleHint && <div className="preset-banner" role="status"><Icon name="layers" extra="sm" /><span>{roleHint}</span>
                {sessionRoles.retry && <button type="button" className="btn small outline" onClick={sessionRoles.refresh}>{zh ? "重试" : "Retry"}</button>}
                {sessionRoles.preset && <button type="button" className="btn small outline" onClick={() => setTab("presets")}>{zh ? "管理预设" : "Manage presets"}</button>}
              </div>}
              {createRoleOpen && !sessionOnly && !roleBlocked ? (
                <div className="preset-banner" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                  <input className="input mono" placeholder={t("modelConfig.roleIdPlaceholder")} value={newRole.id} onChange={(event) => setNewRole({ ...newRole, id: event.target.value })} style={{ width: 140 }} />
                  <input className="input" placeholder={t("modelConfig.roleNamePlaceholder")} value={newRole.name} onChange={(event) => setNewRole({ ...newRole, name: event.target.value })} style={{ width: 140 }} />
                  <input className="input" placeholder={t("modelConfig.roleDescPlaceholder")} value={newRole.desc} onChange={(event) => setNewRole({ ...newRole, desc: event.target.value })} style={{ flex: 1, minWidth: 160 }} />
                  <button type="button" className="btn small primary" disabled={busy} onClick={() => void createCustomRole()}>{t("common.create")}</button>
                  <button type="button" className="btn small outline" onClick={() => setCreateRoleOpen(false)}>{t("common.cancel")}</button>
                </div>
              ) : null}
              <div className="mc-role-list">
              <div className="mc-role-columns" aria-hidden="true"><span>{t("modelConfig.rolesTab")}</span><span>{t("modelConfig.primaryModel")}</span><span>{t("modelConfig.thinkingEffort")}</span></div>
              {roles.length === 0 ? <div className="mc-role-empty">{t(data ? "modelConfig.noRoles" : "common.loading")}</div> : null}
              {roles.map((role) => {
                const thinking = roleThinkingUi(role, availableBySelector.get(role.primary), sessionOnly);
                const overridden = Object.hasOwn(sessionRoles.overrides ?? {}, role.id);
                const restoreLabel = zh ? `恢复 ${role.name} 的继承值` : `Restore inherited ${role.name} assignment`;
                return (
                <div className={`role-row${role.issue ? " has-issue" : ""}`} data-tint={ROLE_TINTS[role.id] ?? "purple"} key={role.id}>
                  <button type="button" className="role-row-nav" disabled={roleBlocked} onClick={() => { setRoleId(role.id); setRoleDraft({ ...role }); }}>
                    <span className="role-icon-area"><span className={`a-ic${role.issue ? " amber" : ""}`}><Icon name={ROLE_ICONS[role.id] ?? "cpu"} extra="sm" /></span></span>
                    <span className="role-name-section">
                      <span className="role-header"><span className="r-name">{role.name}</span><span className="alias">{role.alias}</span></span>
                      <span className="role-meta"><span className="r-desc" title={formatRoleDesc(role, t)}>{formatRoleDesc(role, t)}</span>{overridden ? <span className="role-tag">{zh ? "会话覆盖" : "Override"}</span> : role.scope === "project" ? <span className="role-tag">{t("modelConfig.projectScope")}</span> : null}{role.builtin ? null : <span className="role-tag">{t("modelConfig.customRole")}</span>}</span>
                    </span>
                  </button>
                  <span className="role-model-section">
                        <RoleModelPicker
                          value={role.primary}
                          allowClear
                          catalogComplete={catalogComplete}
                          unavailableReason={role.issue?.detail}
                          disabled={roleBlocked}
                          groups={roleGroups(role.id)}
                          onChange={(primary) => { void saveRole(withRoleModel(role, primary, availableBySelector.get(primary))); }}
                        />
                        <AppSelect className="effort-select" value={thinking.value} disabled={roleBlocked || thinking.disabled || Boolean(role.issue) || !role.primary} aria-label={t("modelConfig.thinkingEffort")} onChange={(event) => {
                          const { thinkingAdjustment: _mapping, ...next } = role as ModelRoleDraft;
                          if (event.target.value === "") delete next.thinking;
                          else next.thinking = event.target.value;
                          void saveRole(next);
                        }}>
                          <option value="">{t("modelAdaptation.defaultThinking")}</option>
                          {thinking.items.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                        </AppSelect>
                  </span>
                  <span className="role-actions">
                    {overridden ? (
                      <button type="button" className="icon-btn small" aria-label={restoreLabel}
                        disabled={roleBlocked || !sessionRoles.canRestore} data-tip={sessionRoles.canRestore ? restoreLabel : sessionRoles.unavailable}
                        onClick={() => void sessionRoles.restore(role.id).catch(error => toast(hostErrorMessage(error, t("modelConfig.saveFailed"))))}>
                        <Icon name="undo" extra="sm" />
                      </button>
                    ) : !sessionOnly && !role.builtin ? (
                      <button
                        type="button"
                        className="role-delete"
                        aria-label={t("modelConfig.deleteRoleAria", { name: role.name })}
                        disabled={roleBlocked}
                        onClick={(event) => { event.stopPropagation(); void deleteCustomRole(role.id); }}
                      >
                        <Icon name="trash" extra="sm" />
                      </button>
                    ) : null}
                  </span>
                  <button type="button" className="role-chevron" aria-label={t("modelConfig.editRoleAria", { name: role.name })} onClick={() => { setRoleId(role.id); setRoleDraft({ ...role }); }}>
                    <Icon name="chevron-r" extra="sm" />
                  </button>
                </div>
                );
              })}
              </div>
              <div className="mc-role-settings">
              <section className="mc-role-cycle">
                <header className="mc-role-section-head"><span className="mc-role-section-icon"><Icon name="steering" /></span><div><h3>{t("modelConfig.cycleOrderTitle")}</h3><p>{t("modelConfig.cycleOrderDesc")}</p></div>{!cycleEdit ? <button type="button" className="btn small outline" onClick={() => { setCycleEdit(true); setCycleDraft([...(data?.cycleOrder ?? [])]); }}><Icon name="pencil" extra="sm" />{t("modelConfig.editCycleOrder")}</button> : null}</header>
                {cycleEdit ? (
                  <>
                    <div className="cycle-flow">
                      {cycleDraft.map((id, index) => {
                        const role = roles.find((item) => item.id === id);
                        if (!role) return null;
                        return (
                          <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                            {index ? <span className="cycle-arrow"><Icon name="arrow-r" extra="sm" /></span> : null}
                            <span className="cycle-chip"><Icon name={ROLE_ICONS[role.id] ?? "cpu"} extra="sm" />{role.name} <span className="mono">{role.alias}</span>
                              <span className="chip-remove" role="button" tabIndex={0} onClick={() => setCycleDraft((current) => current.filter((x) => x !== id))}><Icon name="x" /></span>
                            </span>
                          </span>
                        );
                      })}
                    </div>
                    <div className="cycle-pool">
                      <span className="cycle-pool-label">{t("modelConfig.cyclePoolLabel")}</span>
                      {roles.filter((role) => !cycleDraft.includes(role.id)).map((role) => (
                        <button type="button" key={role.id} className="btn small outline" onClick={() => setCycleDraft((current) => [...current, role.id])}><Icon name="plus" extra="sm" />{role.name} <span className="mono">{role.alias}</span></button>
                      ))}
                    </div>
                    <div className="cycle-edit-actions">
                      <button type="button" className="btn small primary" disabled={busy} onClick={() => void saveCycle()}><Icon name="check" extra="sm" />{t("modelConfig.saveCycleOrder")}</button>
                      <button type="button" className="btn small outline" onClick={() => setCycleEdit(false)}>{t("common.cancel")}</button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="cycle-flow">
                      {(data?.cycleOrder ?? []).map((id, index) => {
                        const role = roles.find((item) => item.id === id);
                        if (!role) return null;
                        return (
                          <span key={id} style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                            {index ? <span className="cycle-arrow"><Icon name="arrow-r" extra="sm" /></span> : null}
                            <span className="cycle-chip"><Icon name={ROLE_ICONS[role.id] ?? "cpu"} extra="sm" />{role.name} <span className="mono">{role.alias}</span></span>
                          </span>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>
              <ModelCompactionPane client={client} context={{ sessionId, available: runtimeAvailable, capabilities }} visible={shownTab === "roles"} models={usable} providers={orderedProviders} initialSelector={roles.find(role => role.id === "default")?.primary} onSaved={refresh} />
              </div>
              {assignSel ? (
                <div className="preset-banner">
                  <Icon name="user" extra="sm" />
                  <span>{t("modelConfig.selectRoleForModel", { model: assignSel })}</span>
                  <span className="spacer" />
                  {roles.map((role) => (
                    <button type="button" key={role.id} disabled={roleBlocked} className="btn small outline" onClick={() => { void saveRole({ ...role, primary: assignSel }); setAssignSel(null); }}>{role.alias}</button>
                  ))}
                  <button type="button" className="icon-btn small" onClick={() => setAssignSel(null)}><Icon name="x" extra="sm" /></button>
                </div>
              ) : null}
            </>
          )}
          </div>
          <ModelBehaviorPanes context={modelContext} visible={shownTab === "roles" && !roleDraft} models={usable} onDirty={setInstructionsDirty} />
          <ModelSystemTemplates context={modelContext} visible={shownTab === "roles" && !roleDraft} models={usable} onDirty={setSystemTemplatesDirty} onSaved={() => { void refresh(); }} />
</section>)}
        {visited.has("subagents") && (<section id="mcPanelSubagents" role="tabpanel" aria-labelledby="mcTabSubagents" hidden={shownTab !== "subagents"} {...tabPanelMotion("subagents")}>
          <SubagentsPanel
            client={client}
            preview={preview}
            models={data}
            onCount={setAgentCount}
            context={{ sessionId, available: runtimeAvailable, capabilities }}
            visible={shownTab === "subagents"}
            onAccountDirtyChange={setAccountPoolsDirty}
            onManageAccounts={() => setTab("accounts")}
            {...(agentIntent === undefined ? {} : { initialAgent: agentIntent })}
          />
</section>)}
        {visited.has("websearch") && (<section id="mcPanelWebSearch" role="tabpanel" aria-labelledby="mcTabWebSearch" hidden={shownTab !== "websearch"} {...tabPanelMotion("websearch")}>
          {data?.webSearch ? (
            <WebSearchPanel
              models={usable}
              sessionId={sessionId}
              visible={shownTab === "websearch"}
              onReadyCount={setWebSearchReadyCount}
              onDirtyChange={setWebSearchDirty}
              client={client}
              preview={preview}
              webSearch={data.webSearch}
              routingLocked={sessionOnly || sessionRoles.disabled}
              onOpenRoles={() => setTab("roles")}
              runtimeAvailable={runtimeAvailable}
              capabilities={capabilities}
              loginAvailable={nativeAuth.canLogin}
              onSaved={() => void refresh()}
              onPreviewSave={(next) => mutateLocal((current) => ({ ...current, webSearch: next }))}
            />
          ) : (
            <div className="wsx-empty wsx-empty-page">{t("modelConfig.loadErrorTitle")}</div>
          )}
        </section>)}
      </div>
    </div>
  );
}


function ModelRows({ models, children }: {
  models: ModelProviderRecord["models"];
  children: (model: ModelProviderRecord["models"][number], index: number) => ReactNode;
}) {
  const [limit, setLimit] = useState(80);
  useEffect(() => {
    if (limit >= models.length) return;
    const frame = requestAnimationFrame(() => setLimit(current => current + 80));
    return () => cancelAnimationFrame(frame);
  }, [limit, models.length]);
  return models.slice(0, limit).map(children);
}

const ModelCompactionPane = lazyPanel(() => import("./models/ModelCompactionPane").then(module => ({ default: module.ModelCompactionPane })));

const ModelPresetsPane = lazyPanel(() => import("./models/ModelPresetsPane").then(module => ({ default: module.ModelPresetsPane })));

const SessionOptionsPane = lazyPanel(() => import("./models/SessionOptionsPane").then(module => ({ default: module.SessionOptionsPane })));

const AccountStatusPane = lazyPanel(() => import("./models/AccountStatusPane").then(module => ({ default: module.AccountStatusPane })));

const ModelFrontierSection = lazyPanel(() => import("./models/ModelFrontierChart").then(module => ({ default: module.ModelFrontierSection })));
const ModelBehaviorPanes = lazyPanel(() => import("./models/ModelBehaviorPanes").then(module => ({ default: module.ModelBehaviorPanes })));
const ModelSystemTemplates = lazyPanel(() => import("./models/ModelSystemTemplates").then(module => ({ default: module.ModelSystemTemplates })));
const ModelSystemTemplateInspector = lazyPanel(() => import("./models/ModelSystemTemplates").then(module => ({ default: module.ModelSystemTemplateInspector })));

const RuntimeCredentials = lazyPanel(() => import("./models/RuntimeCredentials").then(module => ({ default: module.RuntimeCredentials })));

const SubagentsPanel = lazyPanel(() => import("./SubagentsPanel").then(module => ({ default: module.SubagentsPanel })));

const WebSearchPanel = lazyPanel(() => import("./models/WebSearchPanel").then(module => ({ default: module.WebSearchPanel })));

const FeatureSettingsPane = lazyPanel(() => import("./settings/FeatureSettingsPane").then(module => ({ default: module.FeatureSettingsPane })));

const ModelParametersDialog = lazyPanel(() => import("./models/config/ModelParametersDialog").then(module => ({ default: module.ModelParametersDialog })));

const ProviderIconEditor = lazyPanel(() => import("./models/providerIcon/ProviderIconEditor").then(module => ({ default: module.ProviderIconEditor })));

const StructuredEditor = lazyPanel(() => import("./structured-editor/StructuredEditor").then(module => ({ default: module.StructuredEditor })));
