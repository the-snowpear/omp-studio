/**
 * Composer 右下角的「选择模型」「思考强度」pill 与弹出菜单。
 *
 * 模型菜单第一层列出已设置模型的角色；底部「更多模型」和「高级采样」
 * 共用侧边浮窗，一次只打开一项，
 * 底边与主菜单对齐，默认在右侧展开、右侧放不下才翻到左侧。
 * 思考强度按当前模型能力（roleThinkingControl）过滤档位。
 *
 * 数据：预览开 = modelConfigFixtures 演示数据 + 纯本地选择；预览关 = models.get
 * 提供目录，已有会话的 pill 来自 snapshot.model，未绑定草稿展示默认角色，切换走
 * session.model.set / session.thinking.set，不做乐观填值。流式期间也可以换模型，
 * Runtime 把选择记到下一轮用户对话，当前请求和自动重试仍用原模型。
 */

import { useComposerPopover } from "./composer/useComposerPopover";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { useOwnerState, useSessionLifetime } from "./conversationWorkspace/SessionSurface";
import { beginConnectionDisplay, connectionDisplaySource, getConnectionCached } from "./conversationWorkspace/projectReads";

import type {
  CommandInput,
  CommandName,
  ModelConfigReadModel,
  ModelRoleRecord,
  SessionThinkingSelector,
  StudioClient,
} from "@omp-studio/client-contract";
import { SESSION_THINKING_SELECTORS, clampRoleThinking, roleThinkingControl } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, SessionModelRoleState, StudioSpeed } from "@omp-studio/studio-protocol";
import { readWorkbench } from "./workbenchRead";
import { useConversationView } from "./conversationWorkspace/Context";
import { isUnboundDraftRef, type DraftSessionPreset } from "./conversationWorkspace/model";

import { Icon, type IconName } from "./icons";
import { useI18n } from "./i18n";
import { hostErrorMessage } from "./hostError";
import { MODEL_THINKING } from "./models/config/modelOptions";
import { usePreviewMode } from "./preview/PreviewContext";
import { ModelPickCaps, ModelPickCopy, ModelThinkingBadge, ProviderGlyph, ROLE_ICONS, ROLE_TINTS, groupModelsByProvider } from "./models/modelPresentation";
import { providerIconStore } from "./models/providerIcon/providerIconStore";
import { ThinkingSliderPopover, ThinkingTrack } from "./composer/ThinkingSlider";
import { AdvancedSampling } from "./composer/AdvancedSampling";
import { configuredPickerCatalog, pickableModels, projectSessionRoles, resolveModelSelector, roleModels, type DraftPickerCatalog, type PickerCatalog } from "./models/modelSelector";

type MenuKind = "none" | "model" | "thinking";

const DRAFT_CATALOG = "models.picker.configured";
const DRAFT_CATALOG_TTL = 5 * 60_000;

interface ComposerPick {
  readonly roleId: string | null;
  readonly selector: string;
  readonly thinking?: string;
}

const FLYOUT_GRACE_MS = 200;
const FLYOUT_WIDTH = 300;

/** exactOptionalPropertyTypes：thinking 为空时不能显式携带 undefined 键。 */
function pickWith(roleId: string | null, selector: string, thinking: string | undefined): ComposerPick {
  return thinking === undefined ? { roleId, selector } : { roleId, selector, thinking };
}

/** Runtime 的 model 投影 → pill 选择；roleId 由目录反查（同 selector + 同档位）。 */
function snapshotPick(
  snapshot: OperatorStateSnapshot | undefined,
  roles: ReadonlyArray<ModelRoleRecord>,
): ComposerPick | null {
  const model = snapshot?.model;
  if (!model) return null;
  const level = model.configuredThinking ?? model.thinking;
  const thinking = level === undefined || level === "off" ? undefined : level;
  const role = roles.find(
    (item) => item.primary === model.selector && (item.thinking ?? undefined) === thinking,
  ) ?? roles.find((item) => item.primary === model.selector);
  return pickWith(role?.id ?? null, model.selector, thinking);
}

/** 会话级思考档位只接受 contract 里的字面量；`off` 也是合法档位。 */
function asThinkingSelector(value: string | undefined): SessionThinkingSelector | undefined {
  if (value === undefined) return undefined;
  return SESSION_THINKING_SELECTORS.includes(value as SessionThinkingSelector)
    ? (value as SessionThinkingSelector)
    : undefined;
}

/** Expand aliases and speed suffixes for display only, not in the editable role or shared catalog. */
function pickerRoles(data: ModelConfigReadModel, state: SessionModelRoleState) {
  const models = roleModels(data);
  const roles = projectSessionRoles(data.roles, state.roles, state.overrides, models);
  const aliases = new Map(roles.map(role => [role.alias, role]));
  return roles.map(role => {
    if (!role.primary.startsWith("@") && !role.primary.includes(":")) return role;
    let target = role;
    let thinking = role.thinking;
    const seen = new Set<string>();
    while (target.primary.startsWith("@")) {
      const next = aliases.get(target.primary);
      if (!next || seen.has(next.id)) return role;
      seen.add(next.id);
      target = next;
      thinking ??= target.thinking;
    }
    const resolved = resolveModelSelector(target.primary, models);
    thinking ??= resolved?.thinking;
    const { issue: _aliasIssue, ...rest } = role;
    return { ...rest, primary: resolved?.model.selector ?? target.primary, ...(thinking && { thinking }), ...(target.issue && { issue: target.issue }) };
  });
}

function modelShortName(selector: string): string {
  return selector.split("/").pop() || selector;
}

type ModelFlyout = "models" | "sampling";
type FlyoutSide = "right" | "left";

function ModelMenuFlyout({ open, side, onHover, onOpen, onLeave, icon, label, badge, role, panelLabel = label, children }: {
  open: boolean;
  side: FlyoutSide;
  onHover: () => void;
  onOpen: () => void;
  onLeave: () => void;
  icon: IconName;
  label: string;
  badge?: ReactNode;
  role: "listbox" | "dialog";
  panelLabel?: string;
  children: ReactNode;
}) {
  const panelId = useId();
  return <div className={`cmp-more-zone${open ? " is-open" : ""}`} onMouseEnter={onHover} onMouseLeave={onLeave}
    onBlur={event => {
      if (open && !event.currentTarget.contains(event.relatedTarget) && !event.currentTarget.matches(":hover")) onLeave();
    }}>
    <button type="button" className="cmp-more" aria-haspopup={role} aria-expanded={open} aria-controls={panelId} onClick={onOpen}>
      <Icon name={icon} extra="sm" /><span>{label}</span><span className="spacer" />{badge}
      <Icon name={side === "right" ? "chevron-r" : "chevron-l"} extra="sm" />
    </button>
    <div id={panelId} hidden={!open} className={`menu rms-pop rms-picker-pop cmp-flyout side-${side}`} role={role} aria-label={panelLabel}>
      {children}
    </div>
  </div>;
}

/** Composer / 子代理编辑共用的模型菜单。只有会话模型使用采样浮窗。 */
export function ComposerModelMenu({
  data,
  loading,
  loadError,
  preview,
  disabled,
  placement = "up",
  note,
  header,
  sampling,
  inheritOption,
  isRoleSelected,
  isModelSelected,
  onChooseRole,
  onChooseModel,
  chooseEffort,
  allowConfigured = false,
  onClose,
}: {
  data: PickerCatalog | null;
  loading: boolean;
  loadError: string | null;
  preview: boolean;
  allowConfigured?: boolean;
  disabled?: boolean;
  placement?: "up" | "down";
  note?: ReactNode;
  /** 渲染在角色列表上方的模式切换行（如 Task 子代理模式）；不传则不渲染。 */
  header?: ReactNode;
  sampling?: Omit<ComponentProps<typeof AdvancedSampling>, "open" | "preview"> | null;
  /** 列表首位的「继承」选项；不传则不渲染（SubagentsPanel 等复用方不受影响）。 */
  inheritOption?: {
    label: string;
    selected: boolean;
    onChoose: () => void;
  };
  isRoleSelected: (role: ModelRoleRecord) => boolean;
  isModelSelected: (selector: string) => boolean;
  onChooseRole: (role: ModelRoleRecord) => void;
  onChooseModel: (selector: string, thinking?: SessionThinkingSelector) => void;
  chooseEffort?: boolean;
  onClose: () => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { marks } = usePreviewMode();
  const [flyout, setFlyout] = useState<ModelFlyout | null>(null);
  const [flyoutSide, setFlyoutSide] = useState<FlyoutSide>("right");
  if (flyout === "sampling" && !sampling) setFlyout(null);
  const flyoutTimer = useRef<number | undefined>(undefined);
  const menuRef = useComposerPopover(true, { align: placement === "down" ? "left" : "right", placement });

  useEffect(() => () => window.clearTimeout(flyoutTimer.current), []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const models = useMemo(() => pickableModels(data, allowConfigured), [data, allowConfigured]);
  const bySelector = useMemo(() => new Map(models.map(model => [model.selector, model])), [models]);
  const rolesWithModel = useMemo(() => {
    const unverified = data?.availability?.status === "unverified";
    const configured = unverified && data
      ? new Map(data.providers.flatMap(provider => provider.models.map(model => [model.selector, { model, enabled: provider.enabled }] as const)))
      : undefined;
    return (data?.roles ?? []).filter((role) => {
      if (!role.primary) return false;
      if (role.issue && !(unverified && role.issue.kind === "model-unavailable")) return false;
      const available = bySelector.get(role.primary);
      if (available) return (available.kind ?? "chat") === "chat";
      if (!unverified) return false;
      const known = configured?.get(role.primary);
      return known === undefined || (known.enabled && (known.model.kind ?? "chat") === "chat");
    });
  }, [data, bySelector]);
  /* Chat picker: Judge, speech, image and other role runners stay in their roles. */
  const groups = useMemo(() => {
    if (!data) return [];
    if (!("configuredOnly" in data)) return groupModelsByProvider(models.filter(model => (model.kind ?? "chat") === "chat"), data.providers);
    if (!allowConfigured) return [];
    return data.providers.filter(provider => provider.enabled).map(({ id, name, local, models }) => ({
      providerId: id, providerName: name, local, models: models.filter(model => model.listed && (model.kind ?? "chat") === "chat"),
    })).filter(group => group.models.length);
  }, [data, models, allowConfigured]);

  const [search, setSearch] = useState("");
  const [scope, setScope] = useState<string | undefined>();
  const [selectedEffort, setSelectedEffort] = useState("keep");
  const [effortScrub, setEffortScrub] = useState<number | null>(null);
  const parsedSelector = useMemo(() => resolveModelSelector(search, data?.availableModels ?? []), [search, data]);
  // 「保留当前」在最左，Auto 次之，其后按强度从 Off 到 Max：光谱从冷到热。
  const query = (parsedSelector?.model.selector ?? search.trim()).toLowerCase();
  const filtered = groups.filter(group => !scope || group.providerId.toLowerCase() === scope)
    .map(group => ({ ...group, models: group.models.filter(model => `${model.name} ${model.id} ${model.selector}`.toLowerCase().includes(query)) })).filter(group => group.models.length);
  const levels = useMemo(() => {
    const targets = parsedSelector ? [parsedSelector.model] : filtered.flatMap(group => group.models);
    return new Set(targets.flatMap(model => roleThinkingControl(data && "configuredOnly" in data ? undefined : bySelector.get(model.selector)).ids));
  }, [parsedSelector, filtered, bySelector, data]);
  const effortItems = [
    { id: "keep", label: zh ? "保留当前" : "Keep current" },
    { id: "auto", label: "Auto" },
    ...MODEL_THINKING.filter(item => levels.has(item.id)),
  ];
  const effortIndex = Math.max(0, effortItems.findIndex(item => item.id === selectedEffort));
  const effortId = effortItems[effortIndex]?.id;
  const effort = effortId === undefined || effortId === "keep" ? undefined : effortId as SessionThinkingSelector;
  const effortShown = effortItems[effortScrub ?? effortIndex];
  const flyoutProps = (kind: ModelFlyout) => ({
    open: flyout === kind,
    side: flyoutSide,
    onHover: () => {
      window.clearTimeout(flyoutTimer.current);
      // A diagonal path to the open panel may briefly cross the other trigger.
      if (flyout && flyout !== kind) flyoutTimer.current = window.setTimeout(() => setFlyout(kind), FLYOUT_GRACE_MS);
      else setFlyout(kind);
    },
    onOpen: () => {
      window.clearTimeout(flyoutTimer.current);
      setFlyout(kind);
    },
    onLeave: () => {
      window.clearTimeout(flyoutTimer.current);
      flyoutTimer.current = window.setTimeout(() => {
        // Keep the form open while typing, even if the pointer is elsewhere.
        if (!menuRef.current?.querySelector(".cmp-flyout:focus-within")) setFlyout(null);
      }, FLYOUT_GRACE_MS);
    },
  });

  useLayoutEffect(() => {
    if (!flyout) return;
    const place = () => {
      const rect = menuRef.current?.getBoundingClientRect();
      if (rect) setFlyoutSide(rect.right + 8 + FLYOUT_WIDTH <= window.innerWidth - 8 ? "right" : "left");
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [flyout]);

  return (
    <>
      <div className="approval-menu-backdrop" onClick={onClose} />
      <div
        className="cmp-menu"
        role="menu"
        aria-label={t("composer.selectModel")}
        ref={menuRef}
      >
        {header ? <div className="cmp-menu-header">{header}</div> : null}
        {!preview && data?.availability?.status === "unverified" ? <div className="cmp-menu-note">{t("composer.modelUnverifiedNote")}</div> : null}
        <div className="cmp-roles">
          {inheritOption ? (
            <button
              type="button"
              role="menuitemradio"
              aria-checked={inheritOption.selected}
              className={`cmp-role cmp-role-inherit${inheritOption.selected ? " selected" : ""}`}
              disabled={disabled}
              onClick={() => inheritOption.onChoose()}
            >
              <span className="cmp-role-ic" data-tint="gray" aria-hidden="true">
                <Icon name="link" extra="sm" />
              </span>
              <span className="cmp-role-copy">
                <b>{inheritOption.label}</b>
              </span>
              {inheritOption.selected ? <Icon name="check" extra="sm" /> : null}
            </button>
          ) : null}
          {loadError && <div className="cmp-empty cmp-error" role="status">{loadError}</div>}
          {loading && rolesWithModel.length === 0 ? (
            <div className="cmp-empty">{t("composer.loadingModels")}</div>
          ) : rolesWithModel.length === 0 ? (
            !loadError && <div className="cmp-empty">{t("composer.noRoleWithModel")}</div>
          ) : (
            rolesWithModel.map((role) => {
              const on = isRoleSelected(role);
              const model = bySelector.get(role.primary);
              const modelName = model?.name ?? modelShortName(role.primary);
              return (
                <button
                  type="button"
                  key={role.id}
                  role="menuitemradio"
                  aria-checked={on}
                  className={`cmp-role${on ? " selected" : ""}`}
                  disabled={disabled}
                  onClick={() => onChooseRole(role)}
                >
                  <span className="cmp-role-ic" data-tint={ROLE_TINTS[role.id] ?? "purple"} aria-hidden="true">
                    <Icon name={ROLE_ICONS[role.id] ?? "cpu"} extra="sm" />
                  </span>
                  <span className="cmp-role-copy">
                    <b>
                      {role.name}
                      <span className="cmp-role-alias">{role.alias}</span>
                    </b>
                    <span data-tip={role.primary}>{modelName}</span>
                  </span>
                  <ModelThinkingBadge model={model} />
                  {on ? <Icon name="check" extra="sm" /> : null}
                </button>
              );
            })
          )}
        </div>
        <div className="cmp-menu-sep" />
        <ModelMenuFlyout {...flyoutProps("models")} icon="more" label={t("composer.moreModels")} role="listbox" panelLabel={t("composer.allModels")}>
          {flyout === "models" ? <>
            <div className="cmp-model-filter">
              <label className="cmp-model-search">
                <Icon name="search" extra="sm" />
                <input aria-label={t("sampling.searchModel")} placeholder={t("sampling.searchModelPlaceholder")} value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => {
                  if (event.key === "Enter" && parsedSelector && !disabled && (parsedSelector.model.kind ?? "chat") === "chat") {
                    event.preventDefault(); onChooseModel(search.trim(), effort);
                  }
                }} />
                {search ? <button type="button" className="cmp-model-clear" aria-label={zh ? "清除搜索" : "Clear search"} onClick={() => setSearch("")}><Icon name="x" extra="xs" /></button> : null}
              </label>
              {groups.length > 1 ? <div className="cmp-model-scopes" role="group" aria-label={zh ? "按供应商筛选" : "Filter by provider"}>
                <button type="button" aria-pressed={!scope} onClick={() => setScope(undefined)}>{zh ? "全部" : "All"}</button>
                {groups.map(group => <button type="button" key={group.providerId} aria-pressed={scope === group.providerId.toLowerCase()} onClick={() => setScope(value => value === group.providerId.toLowerCase() ? undefined : group.providerId.toLowerCase())}>
                  <ProviderGlyph id={group.providerId} name={group.providerName} />{group.providerName}
                </button>)}
              </div> : null}
              {chooseEffort && <div className="cmp-model-effort">
                <span className="cmp-model-effort-head">
                  <Icon name="brain" extra="sm" />{zh ? "切换时的思考档位" : "Thinking on switch"}
                  <b className={effortShown?.id === "keep" ? "is-keep" : ""}>{effortShown?.label}</b>
                </span>
                <ThinkingTrack compact items={effortItems} index={effortIndex}
                  label={zh ? "切换时的思考档位" : "Thinking on switch"}
                  onPick={index => setSelectedEffort(effortItems[index]?.id ?? "keep")} onScrub={setEffortScrub} />
              </div>}
            </div>
            <div className="rms-scroll">
            {filtered.length === 0 ? (
              /* A filter that matches nothing is not an empty catalog: say so
                 separately, otherwise the list looks like the models are gone. */
              <div className="rms-empty">{groups.length > 0 && (scope || query) ? t("composer.noMatchingModels") : t("composer.noAvailableModels")}</div>
            ) : (
              filtered.map((group) => (
                <div className="rms-group" key={group.providerId} role="group" aria-label={group.providerName}>
                  <div className="rms-group-label">
                    <span className="rms-brand" aria-hidden="true">
                      <ProviderGlyph id={group.providerId} name={group.providerName} />
                    </span>
                    <span className="rms-group-name">{group.providerName}</span>
                    <span className="rms-group-count">{group.models.length}</span>
                  </div>
                  {group.models.map((model) => {
                    const on = isModelSelected(model.selector);
                    return (
                      <button
                        type="button"
                        key={model.selector}
                        role="option"
                        aria-selected={on}
                        className={`menu-item rms-option${on ? " is-on" : ""}`}
                        disabled={disabled}
                        onClick={() => onChooseModel(parsedSelector?.model.selector === model.selector ? search.trim() : model.selector, effort)}
                      >
                        <ModelPickCopy model={model} />
                        {data && !("configuredOnly" in data) && <ModelPickCaps model={model} />}
                        {on ? <Icon name="check" extra="sm" /> : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
            </div>
          </> : null}
        </ModelMenuFlyout>
        {sampling ? <ModelMenuFlyout {...flyoutProps("sampling")} icon="sliders" label={t("sampling.title")} role="dialog"
          badge={preview && marks ? <span className="chip gray xs">{t("sampling.demo")}</span> : null}>
          <AdvancedSampling {...sampling} preview={preview} open={flyout === "sampling"} />
        </ModelMenuFlyout> : null}
        {preview && marks ? (
          <div className="cmp-menu-note">
            <span className="chip gray xs">{t("common.demo")}</span>
            <span>{note ?? t("composer.previewModelNote")}</span>
          </div>
        ) : note ? (
          <div className="cmp-menu-note">{note}</div>
        ) : null}
      </div>
    </>
  );
}

export function ComposerModelPicker({
  preview,
  previewSpeed,
  onPreviewSpeedChange,
  client,
  workspaceId,
  refreshKey = "",
  snapshot,
  can,
  canStartSession = false,
  planSelected = false,
  onPlanModel,
  draftEditable = false,
  draftPreset,
  onDraftPresetChange,
  busy,
  onRun,
  onOpenFrontier,
  onOpenModels,
  openNonce = 0,
}: {
  preview: boolean;
  previewSpeed?: StudioSpeed;
  onPreviewSpeedChange?: (speed: StudioSpeed) => void;
  client: StudioClient;
  workspaceId?: string | undefined;
  /** 会话/对话标识：切换时重取数据，菜单关闭状态也保持 pill 新鲜。 */
  refreshKey?: string;
  /** 已有会话展示 Runtime 真值；未绑定草稿只读展示配置中的默认角色。 */
  snapshot?: OperatorStateSnapshot;
  can: (id: string) => boolean;
  /** Explicit selection may start or resume the viewed session. */
  canStartSession?: boolean;
  /** New drafts keep model and thinking choices local until the first prompt. */
  planSelected?: boolean;
  onPlanModel?: (preset: DraftSessionPreset | undefined) => void;
  draftEditable?: boolean;
  draftPreset?: DraftSessionPreset;
  onDraftPresetChange?: (preset: DraftSessionPreset) => void;
  busy: boolean;
  onRun: <T extends CommandName>(name: T, input: CommandInput<T>) => Promise<boolean>;
  onOpenModels?: () => void;
  /** Increment to open the model menu from `/model`. */
  onOpenFrontier?: (() => void) | undefined;
  openNonce?: number;
}) {
  const { scope } = useSessionLifetime();
  const [menu, setMenu] = useOwnerState<MenuKind>(scope, "none");
  const [menuRefresh, setMenuRefresh] = useOwnerState(scope, 0);
  const { t, resolvedLanguage } = useI18n();
  const displaySource = connectionDisplaySource(preview ? undefined : client);
  const generation = useSyncExternalStore(displaySource.subscribe, displaySource.getSnapshot);
  // Refresh localized draft errors without clearing the current model name or thinking choices.
  const draftLocale = snapshot ? undefined : resolvedLanguage;
  const subject = snapshot?.sessionId ?? refreshKey;
  const runtimeRoles = !preview && can("session.modelRoles.get");
  const roleSession = runtimeRoles && (draftEditable || planSelected) ? snapshot?.sessionId : undefined;
  const roleQuery = !!roleSession && can("runtime.views.workbenchRead");
  const readScope = useMemo(() => ({}), [
    scope, client, displaySource, generation, workspaceId, preview, subject, snapshot?.runtimeId, snapshot?.runtimeEpoch, roleSession,
  ]);
  const [roleRead, setRoleRead] = useOwnerState<{ state?: SessionModelRoleState; error?: unknown }>(readScope);
  const [realData, setRealData] = useOwnerState<ModelConfigReadModel | null>(readScope, null);
  const [catalogError, setLoadError] = useOwnerState<unknown>(readScope, null);
  const loadError = catalogError ?? roleRead?.error;
  const [loading, setLoading] = useOwnerState(readScope, false);
  const [previewPick, setPreviewPick] = useOwnerState<ComposerPick | null>(scope, null);
  // Task 子代理模式：菜单内切换，激活后列表选择的是会话级 Task 模型而非会话模型。
  const [taskPicking, setTaskPicking] = useOwnerState(scope, false);
  const [previewTaskPick, setPreviewTaskPick] = useOwnerState<ComposerPick | null>(scope, null);
  const [selecting, setSelecting] = useOwnerState(scope, false);
  const zh = resolvedLanguage === "zh";
  const languageRef = useRef(resolvedLanguage);
  languageRef.current = resolvedLanguage;
  const [fixtures, setFixtures] = useState<typeof import("./preview/modelConfigFixtures")>();
  useEffect(() => {
    if (preview) void import("./preview/modelConfigFixtures").then(setFixtures);
  }, [preview]);
  const previewData = useMemo(() => preview && fixtures ? fixtures.createPreviewModelConfig(zh) : null, [preview, fixtures, zh]);
  const view = useConversationView();
  const coldDraft = draftEditable && !snapshot && (!view || isUnboundDraftRef(view.document.ref));
  // Only overlay the owning session's view. The connection cache below always receives raw models.get.
  const sessionData = useMemo(() => {
    if (!roleSession || !realData) return realData;
    return { ...realData, roles: roleRead?.state ? pickerRoles(realData, roleRead.state) : [] };
  }, [roleSession, roleRead, realData]);
  const data = preview ? previewData : sessionData ?? (coldDraft && workspaceId
    ? getConnectionCached<DraftPickerCatalog>(client, DRAFT_CATALOG, { workspaceId, locale: resolvedLanguage }) ?? null : null);
  useEffect(() => {
    if (previewData) providerIconStore(true).remember(previewData.providers);
  }, [previewData]);

  const menuRef = useRef<MenuKind>(menu);
  menuRef.current = menu;
  const openMenu = (next: Exclude<MenuKind, "none">) => {
    if (menuRef.current === "none") setMenuRefresh((value) => value + 1);
    menuRef.current = next;
    setMenu(next);
  };

  useEffect(() => {
    if (openNonce > 0) openMenu("model");
  }, [openNonce]);

  // 取数：挂载、切预览、切对话（refreshKey）、打开菜单时都刷新，
  // 保证菜单关闭状态下 pill 标签也跟随当前数据源。
  useEffect(() => {
    if (preview) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    const locale = resolvedLanguage;
    const read = client.query("models.get", menuRef.current === "model" ? { revalidate: true } : {});
    const finishDisplay = workspaceId
      ? beginConnectionDisplay(client, DRAFT_CATALOG, { workspaceId, locale }, read, DRAFT_CATALOG_TTL)
      : undefined;
    const finish = (next: ModelConfigReadModel | null, error: unknown) => {
      if (cancelled || generation !== displaySource.getSnapshot()) return;
      if (locale !== languageRef.current) {
        setMenuRefresh(value => value + 1);
        return;
      }
      finishDisplay?.(next ? () => configuredPickerCatalog(next) : undefined);
      if (next) {
        providerIconStore(false).remember(next.providers);
        setRealData(next);
      }
      setLoadError(error);
      setLoading(false);
    };
    read.then(next => finish(next, next.unavailableReason ?? null), error => finish(null, error));
    return () => {
      cancelled = true;
      finishDisplay?.();
    };
  }, [readScope, menuRefresh, refreshKey, draftLocale, snapshot?.modelCatalogRevision]);

  const showRoles = planSelected || menu === "model";
  useEffect(() => {
    if (!roleSession || !showRoles) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      const input = { sessionId: roleSession };
      const read = roleQuery ? client.query("session.modelRoles.get", input) : readWorkbench(client, "session.modelRoles.get", input);
      void read.then(state => {
        if (request === revision) setRoleRead({ state });
      }, error => { if (request === revision) setRoleRead({ error }); });
    };
    refresh();
    const unsubscribe = client.subscribe?.({ scope: "all" }, event => {
      if (event.kind !== "command.receipt" || event.receipt.status !== "completed") return;
      if (/^(session\.modelRoles\.(set|restore)|session\.modelRoleStorage\.set|models\.presets\.(save|apply|clear|delete))$/.test(event.receipt.commandName)) refresh();
    });
    return () => { revision++; unsubscribe?.(); };
  }, [client, roleSession, roleQuery, showRoles, menuRefresh, setRoleRead]);

  // 预览：无显式选择时默认跟随 default 角色（退而求其次第一个有模型的角色）。
  useEffect(() => {
    if (!preview || !data || previewPick) return;
    const fallback = data.roles.find((role) => role.id === "default" && role.primary)
      ?? data.roles.find((role) => role.primary);
    if (fallback) setPreviewPick(pickWith(fallback.id, fallback.primary, fallback.thinking));
  }, [scope, preview, data, previewPick]);

  // 预览数据换源后选择失效则回到默认。
  useEffect(() => {
    if (!preview || !data || !previewPick) return;
    if (previewPick.roleId
      && data.roles.some((role) => role.id === previewPick.roleId && role.primary === previewPick.selector)) return;
    if (data.availableModels.some((model) => model.selector === previewPick.selector)) return;
    setPreviewPick(null);
  }, [preview, data, previewPick]);

  useEffect(() => {
    if (!preview) setPreviewPick(null);
  }, [preview]);

  useEffect(() => {
    if (!preview) setPreviewTaskPick(null);
  }, [preview]);

  const allowConfigured = draftEditable || (canStartSession && snapshot === undefined);
  const bySelector = useMemo(
    () => new Map(pickableModels(data, allowConfigured).map(model => [model.selector, model])),
    [data, allowConfigured],
  );

  // A saved transcript can be submitted before its Runtime reconnects. YAML
  // must not pin a different Plan model or effort while capabilities are unknown.
  const planRole = snapshot || coldDraft ? data?.roles.find(role => role.id === "plan" && role.primary.trim()) : undefined;
  const planFallback = !preview && snapshot && !runtimeRoles && can("turn.submit") ? planRole : undefined;
  useLayoutEffect(() => {
    if (!onPlanModel) return;
    const thinking = asThinkingSelector(planFallback?.thinking);
    onPlanModel(planFallback ? { model: { selector: planFallback.primary, roleId: "plan" }, ...(thinking && { thinking }) } : undefined);
    return () => onPlanModel(undefined);
  }, [onPlanModel, planFallback?.primary, planFallback?.thinking]);
  const automaticPlan = planSelected && !draftPreset?.model && planRole;
  const pick = useMemo(
    () => {
      if (preview) return previewPick;
      if (automaticPlan) {
        const current = snapshot?.model?.selector === automaticPlan.primary ? snapshot.model : undefined;
        return pickWith("plan", automaticPlan.primary, draftPreset?.thinking ?? asThinkingSelector(automaticPlan.thinking)
          ?? current?.configuredThinking ?? current?.thinking);
      }
      if (draftEditable && draftPreset?.model) {
        const { roleId, selector } = draftPreset.model;
        const configured = data?.roles.find(role => role.id === roleId && role.primary === selector)?.thinking;
        return pickWith(roleId, selector, draftPreset.thinking ?? asThinkingSelector(configured));
      }
      if (snapshot !== undefined) {
        const current = snapshotPick(snapshot, data?.roles ?? []);
        return current && draftEditable && draftPreset?.thinking !== undefined
          ? pickWith(current.roleId, current.selector, draftPreset.thinking)
          : current;
      }
      const fallback = data?.roles.find(role => role.id === "default" && role.primary && !role.issue);
      return fallback ? pickWith(fallback.id, fallback.primary, draftPreset?.thinking ?? fallback.thinking) : null;
    },
    [preview, previewPick, snapshot, data, draftPreset, draftEditable, automaticPlan],
  );
  const modelReady = preview || draftEditable || can("session.model.set") || canStartSession;
  const thinkingReady = preview || draftEditable || can("session.thinking.set");
  const draftBusy = draftEditable && busy;
  const taskReady = preview || can("session.taskModel.set");
  const needsModel = !preview && !pick && (snapshot !== undefined || (!loading && data?.availability?.status === "verified"));

  // Task 模型只认 Runtime 投影（或预览本地选择）；显示名同样走目录反查。
  const taskModel = preview ? previewTaskPick : snapshot?.taskModel ?? null;
  const taskLabel = taskModel
    ? bySelector.get(taskModel.selector)?.name ?? modelShortName(taskModel.selector)
    : null;

  const selectedModel = pick ? bySelector.get(pick.selector) : undefined;
  // Cached role labels do not attest to the new session's supported effort levels.
  const thinkingModel = data && "configuredOnly" in data ? undefined : selectedModel;
  const thinking = useMemo(() => {
    const control = roleThinkingControl(thinkingModel);
    const items = MODEL_THINKING.filter(item => control.ids.includes(item.id));
    if (!control.disabled && pick?.thinking === "auto") {
      return { items: [{ id: "auto", label: "Auto" }, ...items], disabled: false, value: "auto" };
    }
    return { items, disabled: control.disabled,
      value: clampRoleThinking(pick?.thinking ?? "off", thinkingModel) ?? control.ids[0] ?? "off",
    };
  }, [thinkingModel, pick]);

  const modelLabel = pick
    ? selectedModel?.name ?? modelShortName(pick.selector)
    : needsModel ? t("composer.noModelSelected") : "—";
  const modelSpeed = preview ? previewSpeed : snapshot?.model?.speed;
  const specialSpeed = modelSpeed === "normal" ? undefined : modelSpeed;
  const modelDescription = specialSpeed ? `${modelLabel} · ${t("sampling.currentSpeed")}: ${specialSpeed}` : modelLabel;
  const thinkingLabel = selectedModel?.thinkingConfig?.unverified ? (resolvedLanguage === "zh" ? "待探测" : "Awaiting probe") : thinking.items.find((item) => item.id === thinking.value)?.label ?? "—";

  const closeAll = () => {
    setMenu("none");
    setTaskPicking(false);
  };

  useEffect(() => {
    if (menu === "none") return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closeAll();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu]);

  /** 失败由父级 onRun 报错；pill 始终跟 snapshot，不做乐观回填。 */
  const apply = <T extends CommandName>(name: T, input: CommandInput<T>) => {
    setSelecting(true);
    void onRun(name, input).finally(() => setSelecting(false));
  };

  const selectPreviewModel = (next: ComposerPick, speed?: StudioSpeed) => {
    setPreviewPick(next);
    const tier = speed ?? (next.selector !== previewPick?.selector ? "normal" : undefined);
    if (tier !== undefined) onPreviewSpeedChange?.(tier);
  };

  const chooseRole = (role: ModelRoleRecord) => {
    closeAll();
    if (!modelReady || draftBusy) return;
    if (draftEditable) {
      const model = realData ? bySelector.get(role.primary) : undefined;
      const raw = role.thinking === "auto"
        ? (model?.reasoning === false ? undefined : "auto")
        : clampRoleThinking(role.thinking, model);
      const thinking = asThinkingSelector(raw);
      const preset: DraftSessionPreset = { ...draftPreset, model: { selector: role.primary, roleId: role.id } };
      delete preset.thinking;
      if (thinking !== undefined) preset.thinking = thinking;
      onDraftPresetChange?.(preset);
      return;
    }
    if (preview) {
      selectPreviewModel(pickWith(role.id, role.primary, role.thinking));
      return;
    }
    const thinking = asThinkingSelector(role.thinking);
    apply("session.model.set", thinking === undefined
      ? { selector: role.primary }
      : { selector: role.primary, thinking });
  };

  const chooseModel = (selector: string, effort?: SessionThinkingSelector) => {
    closeAll();
    if (!modelReady || draftBusy) return;
    if (draftEditable) {
      const model = realData ? bySelector.get(selector) : undefined;
      const base = effort ?? (model ? pick?.thinking : undefined);
      const clamped = base === "auto"
        ? (model?.reasoning === false ? undefined : "auto")
        : clampRoleThinking(base, model);
      const desired = asThinkingSelector(clamped);
      const preset: DraftSessionPreset = { ...draftPreset, model: { selector, roleId: null } };
      delete preset.thinking;
      if (desired !== undefined && (effort !== undefined || draftPreset?.thinking !== undefined || desired !== "off")) {
        preset.thinking = desired;
      }
      onDraftPresetChange?.(preset);
      return;
    }
    if (preview) {
      const parsed = resolveModelSelector(selector, data?.availableModels ?? []);
      const model = parsed?.model ?? bySelector.get(selector);
      const thinking = clampRoleThinking(effort ?? parsed?.thinking ?? previewPick?.thinking, model) || undefined;
      selectPreviewModel(pickWith(null, model?.selector ?? selector, thinking), parsed?.speed);
      return;
    }
    apply("session.model.set", { selector, ...(effort ? { thinking: effort } : {}) });
  };

  /** 滑动条提交一档：弹层保持打开，失败由父级 onRun 报错，滑块回到 Runtime 真值。 */
  const commitThinking = (id: string): Promise<boolean> => {
    if (!thinkingReady || draftBusy) return Promise.resolve(false);
    if (draftEditable) {
      const level = asThinkingSelector(id);
      if (level === undefined) return Promise.resolve(false);
      onDraftPresetChange?.({ ...draftPreset, thinking: level });
      return Promise.resolve(true);
    }
    if (preview) {
      setPreviewPick((prev) => (prev ? { ...prev, ...pickWith(prev.roleId, prev.selector, id === "off" ? undefined : id) } : prev));
      return Promise.resolve(true);
    }
    const level = asThinkingSelector(id);
    if (level === undefined) return Promise.resolve(false);
    setSelecting(true);
    return onRun("session.thinking.set", { level }).finally(() => setSelecting(false));
  };

  /** Task 模式下选模型：会话级 override，选完退出 Task 模式并收起菜单。 */
  const chooseTaskModel = (selector: string) => {
    closeAll();
    if (!taskReady) return;
    if (preview) {
      setPreviewTaskPick(pickWith(null, selector, undefined));
      return;
    }
    apply("session.taskModel.set", { selector });
  };

  /** Task 模式恢复继承：清掉会话级 override（持久化配置仍在则回落到它）。 */
  const chooseTaskInherit = () => {
    closeAll();
    if (!taskReady) return;
    if (preview) {
      setPreviewTaskPick(null);
      return;
    }
    apply("session.taskModel.set", { selector: null });
  };

  return (
    <>
      <span className="cmp-pill-wrap">
        <button
          type="button"
          className="pill-btn meta-model cmp-responsive-pill"
          aria-haspopup="menu"
          aria-expanded={menu === "model"}
          aria-label={t("composer.selectModel")}
          aria-description={modelDescription}
          disabled={selecting || draftBusy || (preview && !previewData)}
          aria-busy={selecting || (preview && !previewData) || undefined}
          data-tip={!modelReady ? t("common.notImplemented") : `${t("composer.model")}: ${modelDescription}`}
          onClick={() => {
            if (menu === "model") {
              closeAll();
              return;
            }
            openMenu("model");
          }}
        >
          <Icon name="cpu" extra="sm cmp-compact-icon" />
          <span className="cmp-pill-label">
            {specialSpeed && (
              <span className="cmp-model-speed" aria-hidden="true">
                <Icon name={specialSpeed === "slow" ? "clock" : "zap"} extra="sm" />
                {specialSpeed === "ultrafast" && <Icon name="zap" extra="sm" />}
              </span>
            )}
            {modelLabel}
          </span>
          {taskModel ? (
            <span
              className="cmp-task-dot"
              data-tip={`${t("composer.taskModelActive")}${taskLabel ? `：${taskLabel}` : ""}`}
              aria-label={t("composer.taskModelActive")}
            />
          ) : null}
          <Icon name="chevron-d" extra="sm cmp-pill-caret" />
        </button>
        {menu === "model" ? (
          <ComposerModelMenu
            data={data}
            loading={loading || (!!roleSession && !roleRead)}
            loadError={typeof loadError === "string" ? loadError : loadError == null ? null : hostErrorMessage(loadError, zh ? "模型目录读取失败" : "Could not load model catalog")}
            preview={preview}
            allowConfigured={allowConfigured && !taskPicking}
            disabled={selecting || draftBusy || (taskPicking ? !taskReady : !modelReady)}
            sampling={taskPicking ? null : { client, sessionId: snapshot?.sessionId, modelSelector: pick?.selector, can }}
            header={<>
              {needsModel && !taskPicking ? <>
                <div className="cmp-menu-note" role="status">{t("composer.pickModelHint")}</div>
                {onOpenModels && <button type="button" className="cmp-task-toggle" onClick={() => { closeAll(); onOpenModels(); }}>
                  <Icon name="server" extra="sm" /><span>{t("shell.openModelConfig")}</span>
                </button>}
              </> : null}
              {onOpenFrontier ? <button type="button" className="cmp-task-toggle" onClick={() => { closeAll(); onOpenFrontier(); }}>
                <Icon name="chart" extra="sm" /><span>{t("r195.frontier.title")}</span>
              </button> : null}
              <button
                type="button"
                className={`cmp-task-toggle${taskPicking ? " is-on" : ""}`}
                aria-pressed={taskPicking}
                disabled={!taskReady}
                data-tip={!taskReady ? t("common.notImplemented") : taskLabel ?? t("composer.taskModelInheritTip")}
                onClick={() => setTaskPicking((on) => !on)}
              >
                <Icon name="bot" extra="sm" />
                <span>{t("composer.taskModelToggle")}</span>
                <span className="spacer" />
                {taskLabel ? <span className="cmp-task-current">{taskLabel}</span> : null}
              </button>
            </>}
            {...(taskPicking
              ? {
                  inheritOption: {
                    label: t("composer.taskModelInherit"),
                    selected: taskModel === null,
                    onChoose: chooseTaskInherit,
                  },
                  isRoleSelected: (role: ModelRoleRecord) => taskModel?.selector === role.primary,
                  isModelSelected: (selector: string) => taskModel?.selector === selector,
                  onChooseRole: (role: ModelRoleRecord) => chooseTaskModel(role.primary),
                  onChooseModel: chooseTaskModel,
                  note: t("composer.taskModelNote"),
                }
              : {
                  ...(draftEditable && onDraftPresetChange && { inheritOption: {
                    label: zh ? "恢复自动选择" : "Restore automatic selection",
                    selected: !draftPreset?.model && !draftPreset?.thinking,
                    onChoose: () => { closeAll(); onDraftPresetChange({}); },
                  } }),
                  isRoleSelected: (role: ModelRoleRecord) => pick?.roleId === role.id,
                  isModelSelected: (selector: string) => pick?.selector === selector,
                  onChooseRole: chooseRole,
                  onChooseModel: chooseModel,
                  chooseEffort: true,
                })}
            {...(taskPicking ? {} : { note: t(modelReady ? "composer.modelNoteNextTurn" : "composer.runtimeNotExposedModelSet") })}
            onClose={closeAll}
          />
        ) : null}
      </span>
      <span className="cmp-pill-wrap">
        <button
          type="button"
          className="pill-btn cmp-responsive-pill"
          disabled={draftBusy || (selecting && menu !== "thinking") || !pick || thinking.disabled || !thinkingReady}
          aria-haspopup="dialog"
          aria-expanded={menu === "thinking"}
          aria-label={t("composer.reasoningEffort")}
          aria-description={thinkingLabel}
          data-tip={
            !thinkingReady
              ? t("common.notImplemented")
              : thinking.disabled
                ? t("composer.thinkingNotSupported")
                : `${t("composer.reasoningEffort")}: ${thinkingLabel}`
          }
          onClick={() => {
            if (menu === "thinking") {
              closeAll();
              return;
            }
            openMenu("thinking");
          }}
        >
          <Icon name="brain" extra="sm cmp-compact-icon" />
          <span className="cmp-pill-label">{thinkingLabel}</span>
          <Icon name="chevron-d" extra="sm cmp-pill-caret" />
        </button>
        <ThinkingSliderPopover
          key={`${preview}·${refreshKey}·${pick?.selector ?? ""}`}
          open={menu === "thinking"}
          items={thinking.items}
          value={thinking.value}
          unverified={selectedModel?.thinkingConfig?.unverified === true}
          onCommit={commitThinking}
          onClose={closeAll}
        />
      </span>
    </>
  );
}
