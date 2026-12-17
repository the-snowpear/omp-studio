import { SlidingTabs } from "./SlidingTabs";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { StudioClient } from "@omp-studio/client-contract";
import { Icon, type IconName } from "./icons";
import { pluginToPreview, toDrawerItems } from "./extensibilityMap";
import {
  createPreviewDrawerItems,
  drawerItemIcon,
  drawerItemKey,
  isDrawerItemAdded,
  isDrawerItemEnabled,
  isDrawerItemError,
  isDrawerItemUsed,
  itemTone,
  matchesDrawerQuery,
  withUniqueDrawerKeys,
  type DrawerCat,
  type DrawerItem,
  type SkillPreview,
  type SkillScope,
  type SkillTone,
} from "./skillsPreview";
import { usePreviewMode } from "./preview/PreviewContext";
import { useI18n } from "./i18n";
import { availableDraftSkill, loadLearnedSkills, loadRuntimeSkills, runtimeSkillToPreview, useRuntimeSkillsRefresh } from "./skills/runtimeSkills";
import { ForgetSkillDialog } from "./skills/ForgetSkillDialog";
import { ManagedSkillProvenance } from "./skills/ManagedSkillProvenance";
import { MOTION_MS, MOTION_SLACK_MS, STAGGER_MS, motionReduced } from "./motion";
import { hostErrorMessage } from "./hostError";

type GroupKey = "workspace" | "global" | "builtin-plugin" | "runtime" | "learned";

const GROUPS: Array<{ key: GroupKey; labelKey: string }> = [
  { key: "runtime", labelKey: "skills.groupRuntime" },
  { key: "learned", labelKey: "skills.learned" },
  { key: "workspace", labelKey: "skills.groupWorkspace" },
  { key: "global", labelKey: "skills.groupGlobal" },
  { key: "builtin-plugin", labelKey: "skills.groupBuiltinPlugin" },
];

const SCOPE_SHORT: Record<string, string> = {
  runtime: "OMP",
  learned: "LRN",
  workspace: "PRJ",
  global: "GLB",
  builtin: "SYS",
  plugin: "PLG",
};

const SCOPE_LABEL: Record<string, string> = {
  runtime: "skills.scopeRuntime",
  learned: "skills.scopeLearned",
  workspace: "skills.scopeWorkspace",
  global: "skills.scopeGlobal",
  builtin: "skills.scopeBuiltin",
  plugin: "skills.scopePlugin",
};

/* 悬停意图：停多久才出简介、离开多久才收。是等待，不是动画时长。 */
const HOVER_PREVIEW_MS = 420;
const HOVER_HIDE_MS = 180;
const STAGGER_MAX = 3;
/* 以下几项等的是 sidebar.css `.sk-group-items` 里的同一组 token。 */
/** `.sk-fly` 收起（--dur-fast）后再卸载。 */
const FLY_EXIT_MS = MOTION_MS.fast + MOTION_SLACK_MS;
/** 进场行开始滑入的时刻（--sk-enter-slide-delay）。 */
const FILTER_ENTER_AT_MS = MOTION_MS.slow + MOTION_MS.base;
/** 一次筛选全部落定：进场延迟 + 滑入（--sk-enter-slide-d）+ 最大错峰。 */
const FILTER_SETTLE_MS = FILTER_ENTER_AT_MS + MOTION_MS.hero + STAGGER_MAX * STAGGER_MS + MOTION_SLACK_MS;
/** 「已添加」标记重播：留下的行与进场行同时起跳，进场行等自己到位。 */
const ADDED_REPLAY_STAY_MS = FILTER_ENTER_AT_MS;
const ADDED_REPLAY_ENTER_MS = FILTER_ENTER_AT_MS + MOTION_MS.slow;

type SlotPhase = "stay" | "enter" | "leave";

type FilterSlot = {
  item: DrawerItem;
  phase: SlotPhase;
  stagger: number;
};


function mergeVisible(prev: DrawerItem[], next: DrawerItem[]): Array<{ item: DrawerItem; phase: SlotPhase }> {
  const nextIds = new Set(next.map(drawerItemKey));
  const prevIds = new Set(prev.map(drawerItemKey));
  const result: Array<{ item: DrawerItem; phase: SlotPhase }> = [];
  let pi = 0;
  for (const item of next) {
    const id = drawerItemKey(item);
    if (prevIds.has(id)) {
      while (pi < prev.length) {
        const candidate = prev[pi];
        if (!candidate || drawerItemKey(candidate) === id) break;
        if (!nextIds.has(drawerItemKey(candidate))) {
          result.push({ item: candidate, phase: "leave" });
        }
        pi += 1;
      }
      const matched = prev[pi];
      if (matched && drawerItemKey(matched) === id) pi += 1;
      result.push({ item, phase: "stay" });
    } else {
      result.push({ item, phase: "enter" });
    }
  }
  while (pi < prev.length) {
    const leftover = prev[pi];
    if (leftover && !nextIds.has(drawerItemKey(leftover))) {
      result.push({ item: leftover, phase: "leave" });
    }
    pi += 1;
  }
  return result;
}

function assignStagger(slots: Array<{ item: DrawerItem; phase: SlotPhase }>): FilterSlot[] {
  let leaveI = 0;
  let enterI = 0;
  return slots.map((slot) => {
    if (slot.phase === "leave") {
      const stagger = Math.min(leaveI, STAGGER_MAX);
      leaveI += 1;
      return { ...slot, stagger };
    }
    if (slot.phase === "enter") {
      const stagger = Math.min(enterI, STAGGER_MAX);
      enterI += 1;
      return { ...slot, stagger };
    }
    return { ...slot, stagger: 0 };
  });
}

function staySlots(items: DrawerItem[]): FilterSlot[] {
  return items.map((item) => ({ item, phase: "stay" as const, stagger: 0 }));
}

function syncSlots(current: FilterSlot[], visible: DrawerItem[]): FilterSlot[] {
  const visById = new Map(visible.map((item) => [drawerItemKey(item), item]));
  const kept: FilterSlot[] = [];
  const keptIds = new Set<string>();
  for (const slot of current) {
    const id = drawerItemKey(slot.item);
    const nextItem = visById.get(id);
    if (nextItem) {
      kept.push({ ...slot, item: nextItem });
      keptIds.add(id);
      continue;
    }
    if (slot.phase === "leave") {
      kept.push(slot);
      keptIds.add(id);
    }
  }
  const added = visible
    .filter((item) => !keptIds.has(drawerItemKey(item)))
    .map((item) => ({ item, phase: "stay" as const, stagger: 0 }));
  return [...kept, ...added];
}

function useMotionArm(shouldAnimate: boolean): boolean {
  const [marker, setMarker] = useState(shouldAnimate);
  const [armed, setArmed] = useState(!shouldAnimate);
  if (shouldAnimate !== marker) {
    setMarker(shouldAnimate);
    setArmed(!shouldAnimate);
  }
  useLayoutEffect(() => {
    if (!shouldAnimate) return;
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setArmed(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [shouldAnimate]);
  return armed;
}

function groupOf(item: DrawerItem): GroupKey {
  if (item.kind === "plugin" || item.scope === "builtin") return "builtin-plugin";
  return item.scope;
}

function itemScope(item: DrawerItem): SkillScope | "plugin" {
  return item.kind === "skill" ? item.scope : "plugin";
}

function itemIcon(item: DrawerItem): IconName {
  return drawerItemIcon(item);
}

function itemDesc(item: DrawerItem, t: (key: string) => string): string {
  if (item.retrying) return t("skills.reloadingList");
  if (item.kind === "skill") return item.desc + (item.conflict ? ` · ${t("skills.nameConflict")}` : "");
  return item.err ?? "—";
}

function itemMeta(item: DrawerItem): string {
  if (item.kind !== "plugin") return "";
  return (item.src.split("·")[0] ?? "").trim();
}

export function SkillsDrawer({
  open,
  skillRequest,
  drawerRef,
  client,
  onClose,
  onEnabledCountChange,
  onOpenHub,
  draftSkills,
  usedSkills,
  onInsertSkill,
  onRemoveSkill,
  runtimeSessionId,
  useConfiguredSkills = false,
  managedSkillsAvailable = false,
}: {
  open: boolean;
  drawerRef?: RefObject<HTMLElement | null>;
  skillRequest?: { name: string } | undefined;
  client: StudioClient;
  onClose: () => void;
  onEnabledCountChange?: (count: number) => void;
  onOpenHub?: (intent?: { tab: "skills" | "plugins"; name?: string }) => void;
  draftSkills?: ReadonlySet<string>;
  usedSkills?: ReadonlySet<string>;
  onInsertSkill?: (skill: { name: string; desc?: string }) => void;
  onRemoveSkill?: (name: string) => void;
  runtimeSessionId?: string | null;
  useConfiguredSkills?: boolean;
  managedSkillsAvailable?: boolean;
}) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<DrawerCat>("all");
  const [collapsed, setCollapsed] = useState<Set<GroupKey>>(() => new Set());
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const [realItems, setRealItems] = useState<DrawerItem[]>([]);
  const [realLearned, setRealLearned] = useState<SkillPreview[]>([]);
  const [previewOverrides, setPreviewOverrides] = useState<Record<string, Partial<DrawerItem> | null>>({});
  const [forgetting, setForgetting] = useState<string>();
  const previewItems = useMemo(() => preview ? createPreviewDrawerItems(zh).flatMap(item => {
    const override = previewOverrides[drawerItemKey(item)];
    return override === null ? [] : [{ ...item, ...override } as DrawerItem];
  }) : [], [preview, previewOverrides, zh]);
  const items = preview ? previewItems : realItems;
  const learned = useMemo(() => preview
    ? previewItems.filter((item): item is SkillPreview => item.kind === "skill" && item.learned === true)
    : realLearned, [preview, previewItems, realLearned]);
  const [loadError, setLoadError] = useState<string | { key: string } | null>(null);
  const loadErrorText = loadError && (typeof loadError === "string" ? loadError : t(loadError.key));
  const [slots, setSlots] = useState<FilterSlot[]>([]);
  const [filterEpoch, setFilterEpoch] = useState(0);
  const queryRef = useRef(query);
  const slotsRef = useRef(slots);
  const epochAppliedRef = useRef(0);
  slotsRef.current = slots;

  // A deep link only selects the requested skill. Opening a drawer never
  // adds a capability to the draft or runs the skill.
  useLayoutEffect(() => {
    if (!skillRequest) return;
    setCat("skill");
    setQuery(skillRequest.name);
    setCollapsed(new Set());
  }, [skillRequest]);

  const refreshEpoch = useRef(0);
  const retryTimersRef = useRef(new Set<number>());

  useEffect(() => {
    const timers = retryTimersRef.current;
    return () => {
      refreshEpoch.current += 1;
      for (const timer of timers) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const refresh = useCallback(async () => {
    const epoch = ++refreshEpoch.current;
    if (preview) {
      setLoadError(null);
      return;
    }
    try {
      const next = await client.query("skills.get", {});
      if (epoch !== refreshEpoch.current) return;
      const learned = await loadLearnedSkills(client, next, managedSkillsAvailable && open && cat === "learned" ? runtimeSessionId ?? undefined : undefined);
      if (epoch !== refreshEpoch.current) return;
      setRealLearned(learned);
      if (!useConfiguredSkills && runtimeSessionId !== undefined) {
        const skills = runtimeSessionId ? await loadRuntimeSkills(client, runtimeSessionId) : [];
        if (epoch !== refreshEpoch.current) return;
        setRealItems([...skills.map(skill => runtimeSkillToPreview(skill, next)), ...next.plugins.map(pluginToPreview)]);
        setLoadError(runtimeSessionId ? null : { key: "skills.runtimeUnavailable" });
      } else {
        setRealItems(toDrawerItems(useConfiguredSkills ? { ...next, skills: next.skills.filter(availableDraftSkill) } : next));
        setLoadError(next.unavailableReason ?? null);
      }
    } catch (error) {
      if (epoch !== refreshEpoch.current) return;
      const message = hostErrorMessage(error, "") || { key: "skills.readFailed" };
      setRealItems([]);
      setRealLearned([]);
      setLoadError(message);
    }
  }, [cat, client, managedSkillsAvailable, open, preview, runtimeSessionId, useConfiguredSkills]);
  useRuntimeSkillsRefresh(client, refresh);

  useEffect(() => {
    void refresh();
    return () => { refreshEpoch.current += 1; };
  }, [refresh]);

  const skillAdded = (item: DrawerItem): boolean => {
    if (item.kind !== "skill") return isDrawerItemAdded(item);
    if (preview && !draftSkills) return item.session;
    return draftSkills?.has(item.name) === true;
  };

  const skillUsed = (item: DrawerItem): boolean => {
    if (item.kind !== "skill") return false;
    if (preview) return isDrawerItemUsed(item);
    return usedSkills?.has(item.name) === true;
  };

  useEffect(() => {
    const count = items.filter((item) => {
      if (item.kind === "plugin") return isDrawerItemEnabled(item);
      return skillAdded(item) || skillUsed(item);
    }).length;
    onEnabledCountChange?.(count);
  }, [items, onEnabledCountChange, preview, draftSkills, usedSkills]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    const drawer = searchRef.current?.closest("#skillsDrawer");
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
      const active = document.activeElement;
      if (previous instanceof HTMLElement && previous.isConnected && !previous.closest("[hidden], [inert]") && (active === document.body || drawer?.contains(active))) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.ctrlKey || event.metaKey || event.altKey) return;
      const active = document.activeElement;
      if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable)) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  const skillN = items.filter((item) => item.kind === "skill").length;
  const pluginN = items.filter((item) => item.kind === "plugin").length;
  const visible = useMemo(
    () =>
      (cat === "learned" ? learned : items).filter((item) => {
        if (cat === "skill" && item.kind !== "skill") return false;
        if (cat === "plugin" && item.kind !== "plugin") return false;
        return matchesDrawerQuery(item, query);
      }),
    [items, learned, cat, query],
  );

  useLayoutEffect(() => {
    const queryChanged = queryRef.current !== query;
    queryRef.current = query;

    if (queryChanged) {
      epochAppliedRef.current = filterEpoch;
      setSlots(staySlots(visible));
      return;
    }

    if (filterEpoch !== epochAppliedRef.current && filterEpoch > 0) {
      epochAppliedRef.current = filterEpoch;
      if (motionReduced()) {
        setSlots(staySlots(visible));
        return;
      }
      const prev = slotsRef.current.map((slot) => slot.item);
      setSlots(assignStagger(mergeVisible(prev, visible)));
      return;
    }

    setSlots((current) => syncSlots(current, visible));
  }, [visible, query, filterEpoch]);

  useEffect(() => {
    if (filterEpoch === 0) return;
    const timer = window.setTimeout(() => {
      setSlots((current) => {
        if (!current.some((slot) => slot.phase === "leave" || slot.phase === "enter")) return current;
        return current
          .filter((slot) => slot.phase !== "leave")
          .map((slot) => ({ ...slot, phase: "stay" as const, stagger: 0 }));
      });
    }, FILTER_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [filterEpoch]);

  const grouped = GROUPS.map((group) => ({
    ...group,
    label: t(group.labelKey),
    entries: slots.filter((slot) => groupOf(slot.item) === group.key),
  })).filter((group) => group.entries.length > 0);

  const patchItem = (target: DrawerItem, patch: Partial<DrawerItem>) => {
    const id = drawerItemKey(target);
    setPreviewOverrides(current => ({ ...current, [id]: { ...current[id], ...patch } }));
  };

  const retryItem = (item: DrawerItem) => {
    if (!preview || item.retrying) return;
    patchItem(item, { retrying: true });
    const timer = window.setTimeout(() => {
      retryTimersRef.current.delete(timer);
      patchItem(item, { retrying: false });
    }, 1600);
    retryTimersRef.current.add(timer);
  };

  const toggleItem = (item: DrawerItem) => {
    if (item.kind === "skill") {
      if (preview && !draftSkills) {
        patchItem(item, { session: !item.session });
        return;
      }
      if (skillAdded(item)) {
        onRemoveSkill?.(item.name);
        return;
      }
      onInsertSkill?.({ name: item.name, ...(item.desc ? { desc: item.desc } : {}) });
      return;
    }
    if (!preview) return;
    patchItem(item, { enabled: !isDrawerItemEnabled(item) });
  };

  const primaryItem = (item: DrawerItem) => {
    if (isDrawerItemError(item)) {
      retryItem(item);
      return;
    }
    if (item.kind === "plugin") return;
    toggleItem(item);
  };

  const toggleGroup = (key: GroupKey) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return createPortal(
    <aside
      ref={drawerRef}
      className={`sb-drawer-mask${open ? " open" : ""}`}
      id="skillsDrawer"
      role="dialog"
      aria-modal="false"
      aria-labelledby="sdTitle"
      aria-hidden={!open}
      inert={!open}
    >
      <div className="sd-head">
        <div className="sd-title" id="sdTitle">
          <Icon name="layers" extra="sm" />
          {t("skills.title")}
          <span className="count">{items.length}</span>
        </div>
        <span className="spacer" />
        <button
          className="icon-btn small"
          data-tip={t("nav.capabilities")}
          aria-label={t("shell.openCapabilities")}
          type="button"
          onClick={() => onOpenHub?.()}
        >
          <Icon name="external" extra="sm" />
        </button>
        <button className="icon-btn small" data-tip={t("common.close")} aria-label={t("skills.closeAria")} onClick={onClose}>
          <Icon name="x" extra="sm" />
        </button>
      </div>
      <label className="sd-search">
        <Icon name="search" extra="sm" />
        <input
          ref={searchRef}
          id="sdSearchInput"
          type="text"
          value={query}
          placeholder={t("skills.searchPlaceholder")}
          aria-label={t("skills.searchAria")}
          onChange={(event) => setQuery(event.target.value)}
        />
        <span className="kbd">/</span>
      </label>
      <SlidingTabs ariaLabel={t("skills.categoriesAria")} value={cat} orientation="horizontal" className="sd-tabs"
        items={([
          ["all", t("common.all"), items.length],
          ["skill", t("skills.tabSkills"), skillN],
          ["learned", t("skills.learned"), learned.length],
          ["plugin", t("skills.tabPlugins"), pluginN],
        ] as const).map(([id, label, count]) => ({ id, label, icon: id === "all" ? "layers" : id === "learned" ? "brain" : id === "skill" ? "sparkles" : "package", buttonId: `sd-tab-${id}`, panelId: "sdBody", badge: <span className="count">{count}</span> }))}
        onChange={key => { setCat(key); setFilterEpoch(epoch => epoch + 1); }} />
      <div className="sd-body" id="sdBody" tabIndex={-1}>
        {cat === "learned" && preview && marks ? <span className="chip gray xs">{t("skills.previewBadge")}</span> : null}
        {loadErrorText && grouped.length > 0 ? <div className="sd-empty" role="alert">{loadErrorText}<br />{t("skills.emptyLoadError")}</div> : null}
        {grouped.length === 0 ? (
          <div className="sd-empty">
            <Icon name="search" extra="lg" />
            {cat === "learned" && !query && !loadError ? t("skills.learnedEmpty") : preview
              ? t("skills.emptyNoMatch")
              : loadError
                ? loadErrorText
                : items.length === 0
                  ? t("skills.emptyNone")
                  : t("skills.emptyNoMatch")}
            {cat === "learned" && !loadError && !query ? null : <><br />
            {preview
              ? t("skills.emptyNoMatchHint")
              : loadError
                ? t("skills.emptyLoadError")
                : t("skills.emptyScannedHint")}</>}
          </div>
        ) : (
          grouped.map((group) => {
            const expanded = !collapsed.has(group.key);
            const leaving = group.entries.length > 0 && group.entries.every((slot) => slot.phase === "leave");
            const entering = group.entries.length > 0 && group.entries.every((slot) => slot.phase === "enter");
            const shownCount = group.entries.filter((slot) => slot.phase !== "leave").length;
            const keys = withUniqueDrawerKeys(group.entries.map((entry) => entry.item));
            const keyedEntries = group.entries.map((slot, index) => ({
              slot,
              key: keys[index]?.key ?? drawerItemKey(slot.item),
            }));
            return (
              <SkillGroup
                key={group.key}
                label={group.label}
                groupKey={group.key}
                expanded={expanded}
                leaving={leaving}
                entering={entering}
                count={shownCount}
                onToggle={() => toggleGroup(group.key)}
              >
                {expanded
                  ? keyedEntries.map(({ slot, key }) => (
                      <SkillSlot
                        key={key}
                        phase={slot.phase}
                        stagger={slot.stagger}
                      >
                        <SkillCard
                          item={slot.item}
                          added={skillAdded(slot.item)}
                          used={skillUsed(slot.item)}
                          insertDisabled={slot.item.kind === "skill" && (!onInsertSkill || (!preview && cat === "learned" && !items.some(item => item.kind === "skill" && item.name === slot.item.name && item.learned && item.loaded)))}
                          drawerOpen={open}
                          filterEpoch={filterEpoch}
                          phase={slot.phase}
                          onPrimary={() => primaryItem(slot.item)}
                          onToggle={() => (isDrawerItemError(slot.item) ? retryItem(slot.item) : toggleItem(slot.item))}
                          onOpenHub={() => onOpenHub?.({ tab: slot.item.kind === "plugin" ? "plugins" : "skills", name: slot.item.name })}
                          showProvenance={cat === "learned"}
                          canForget={preview || (managedSkillsAvailable && !!runtimeSessionId)}
                          onForget={() => setForgetting(slot.item.name)}
                        />
                      </SkillSlot>
                    ))
                  : null}
              </SkillGroup>
            );
          })
        )}
      </div>
      <div className="sd-foot">
        <a
          className="sd-foot-link"
          href="#!capabilities"
          aria-label={t("skills.enterHubAria")}
          onClick={(event) => {
            event.preventDefault();
            onOpenHub?.();
          }}
        >
          <Icon name="package" />
          <span className="label">{t("skills.enterHub")}</span>
        </a>
      </div>
      {open && forgetting ? <ForgetSkillDialog
        key={forgetting}
        name={forgetting}
        client={client}
        sessionId={runtimeSessionId}
        onCancel={() => setForgetting(undefined)}
        onForgot={() => {
          if (preview) {
            setPreviewOverrides(current => {
              const item = learned.find(skill => skill.name === forgetting);
              return item ? { ...current, [drawerItemKey(item)]: null } : current;
            });
          }
        }}
      /> : null}
    </aside>,
    document.body,
  );
}

function SkillGroup({
  label,
  groupKey,
  expanded,
  leaving,
  entering,
  count,
  onToggle,
  children,
}: {
  label: string;
  groupKey: GroupKey;
  expanded: boolean;
  leaving: boolean;
  entering: boolean;
  count: number;
  onToggle: () => void;
  children: ReactNode;
}) {
  const leaveArmed = useMotionArm(leaving);
  const enterArmed = useMotionArm(entering);

  const cls = ["sk-group"];
  if (!expanded) cls.push("is-collapsed");
  if (leaving && leaveArmed) cls.push("is-leave");
  if (entering) cls.push("is-enter");
  if (entering && enterArmed) cls.push("is-in");

  return (
    <section className={cls.join(" ")} aria-label={label}>
      <button
        className="sk-group-head"
        type="button"
        aria-expanded={expanded}
        data-scope={groupKey}
        onClick={onToggle}
      >
        <span className="sk-group-chevron">
          <Icon name="chevron-r" extra="sm" />
        </span>
        <span className="sk-group-label">{label}</span>
        <span className="sk-group-count">{count}</span>
        <span className="sk-group-rule" />
      </button>
      {children ? <div className="sk-group-items">{children}</div> : null}
    </section>
  );
}

function SkillSlot({
  phase,
  stagger,
  children,
}: {
  phase: SlotPhase;
  stagger: number;
  children: ReactNode;
}) {
  const armed = useMotionArm(phase !== "stay");

  const cls = ["sk-slot"];
  if (phase === "leave" && armed) cls.push("is-leave");
  if (phase === "enter") cls.push("is-enter");
  if (phase === "enter" && armed) cls.push("is-in");

  return (
    <div className={cls.join(" ")} style={{ "--sk-stagger": stagger } as CSSProperties}>
      <div className="sk-slot-clip">{children}</div>
    </div>
  );
}

function SkillCard({
  item,
  added,
  used,
  insertDisabled,
  drawerOpen,
  filterEpoch,
  phase,
  onPrimary,
  onToggle,
  onOpenHub,
  showProvenance,
  canForget,
  onForget,
}: {
  item: DrawerItem;
  added: boolean;
  used: boolean;
  insertDisabled?: boolean;
  drawerOpen: boolean;
  filterEpoch: number;
  phase: SlotPhase;
  onPrimary: () => void;
  onToggle: () => void;
  onOpenHub?: () => void;
  showProvenance: boolean;
  canForget: boolean;
  onForget: () => void;
}) {
  const { t } = useI18n();
  const err = isDrawerItemError(item);
  const retrying = Boolean(item.retrying);
  const scope = itemScope(item);
  const tone = itemTone(item);
  const desc = itemDesc(item, t);
  const meta = itemMeta(item);
  const glyph = retrying ? "refresh" : itemIcon(item);
  const epochRef = useRef(filterEpoch);
  const [addedPaint, setAddedPaint] = useState(() => {
    if (filterEpoch === 0 || phase === "leave" || !added) return added;
    if (typeof window !== "undefined" && motionReduced()) return added;
    return false;
  });
  const cls = ["sk-card"];
  if (addedPaint) cls.push("is-added");
  if (used) cls.push("is-used");
  if (err) cls.push("has-error");
  if (retrying) cls.push("is-retrying");
  const flyId = `sk-fly-${drawerItemKey(item).replaceAll(":", "-")}`;
  const cardRef = useRef<HTMLElement>(null);
  const showTimerRef = useRef(0);
  const hideTimerRef = useRef(0);
  const exitTimerRef = useRef(0);
  const insideRef = useRef({ card: false, fly: false });
  const suppressRef = useRef(false);
  const [flyRect, setFlyRect] = useState<DOMRect | null>(null);
  const [flyOpen, setFlyOpen] = useState(false);

  const hideFly = (immediate = false) => {
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(exitTimerRef.current);
    if (immediate) {
      setFlyOpen(false);
      setFlyRect(null);
      return;
    }
    setFlyOpen(false);
    exitTimerRef.current = window.setTimeout(() => setFlyRect(null), FLY_EXIT_MS);
  };

  const scheduleHide = () => {
    window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!insideRef.current.card && !insideRef.current.fly) hideFly();
    }, HOVER_HIDE_MS);
  };

  useEffect(() => {
    if (!drawerOpen) hideFly(true);
  }, [drawerOpen]);

  useEffect(() => {
    if (filterEpoch > 0) hideFly(true);
  }, [filterEpoch]);

  useEffect(() => {
    if (!added || phase === "leave") {
      epochRef.current = filterEpoch;
      setAddedPaint(Boolean(added && phase !== "leave"));
      return;
    }
    if (filterEpoch === 0 || motionReduced()) {
      epochRef.current = filterEpoch;
      setAddedPaint(true);
      return;
    }
    const epochChanged = epochRef.current !== filterEpoch;
    epochRef.current = filterEpoch;
    const shouldReplay = epochChanged || phase === "enter";
    if (!shouldReplay) {
      setAddedPaint(true);
      return;
    }
    if (phase === "enter") setAddedPaint(false);
    let first = 0;
    let second = 0;
    const timer = window.setTimeout(() => {
      setAddedPaint(false);
      first = window.requestAnimationFrame(() => {
        second = window.requestAnimationFrame(() => setAddedPaint(true));
      });
    }, phase === "enter" ? ADDED_REPLAY_ENTER_MS : ADDED_REPLAY_STAY_MS);
    return () => {
      window.clearTimeout(timer);
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [filterEpoch, added, phase]);

  const onHitEnter = () => {
    if (suppressRef.current) return;
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(exitTimerRef.current);
    const reveal = () => {
      const rect = cardRef.current?.getBoundingClientRect();
      if (!rect) return;
      setFlyRect(rect);
      setFlyOpen(true);
    };
    if (flyRect) {
      reveal();
      return;
    }
    showTimerRef.current = window.setTimeout(reveal, HOVER_PREVIEW_MS);
  };

  const onHitLeave = () => {
    window.clearTimeout(showTimerRef.current);
  };

  const onCardEnter = () => {
    insideRef.current.card = true;
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(exitTimerRef.current);
    if (flyRect) setFlyOpen(true);
  };

  const onCardLeave = () => {
    insideRef.current.card = false;
    suppressRef.current = false;
    scheduleHide();
  };

  const onFlyEnter = () => {
    insideRef.current.fly = true;
    window.clearTimeout(hideTimerRef.current);
  };

  const onFlyLeave = () => {
    insideRef.current.fly = false;
    scheduleHide();
  };

  useEffect(() => () => {
    window.clearTimeout(showTimerRef.current);
    window.clearTimeout(hideTimerRef.current);
    window.clearTimeout(exitTimerRef.current);
  }, []);

  useEffect(() => {
    if (!flyRect) return;
    const onScroll = () => hideFly(true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [flyRect]);

  return (
    <article
      ref={cardRef}
      className={cls.join(" ")}
      data-name={item.name}
      data-tone={tone}
      role="option"
      aria-selected={added}
      aria-describedby={flyOpen ? flyId : undefined}
      tabIndex={0}
      onPointerEnter={onCardEnter}
      onPointerLeave={onCardLeave}
      onClick={(event) => {
        if (insertDisabled) return;
        suppressRef.current = true;
        hideFly();
        onPrimary();
        if (event.detail > 0) event.currentTarget.blur();
      }}
      onKeyDown={(event) => {
        if (!insertDisabled && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onPrimary();
        }
      }}
    >
      <div
        className="sk-preview-hit"
        onPointerEnter={onHitEnter}
        onPointerLeave={onHitLeave}
      >
        <span
          className={`sk-icon${item.kind === "plugin" ? " sk-icon-plugin" : ""}`}
          data-icon={glyph}
        >
          <Icon name={glyph} />
          {used && !err ? (
            <span className="sk-used-mark" aria-hidden="true" data-tip={t("skills.usedTip")}>
              <Icon name="history" extra="sm" variant="bold" />
            </span>
          ) : null}
          {err && !retrying ? <span className="sk-error-mark" /> : (
            <span className="sk-added-mark" aria-hidden="true">
              <Icon name="check" extra="sm" variant="bold" />
            </span>
          )}
        </span>
        <div className="sk-content">
          <div className="sk-row1">
            <span className="sk-name">{item.name}</span>
            <span className={`sk-scope sk-scope-${scope}`}>{SCOPE_SHORT[scope]}</span>
            {item.kind === "skill" && item.src ? <span className="chip outline xs">{item.src}</span> : null}
            {item.kind === "plugin" ? (
              <span className="sk-external">
                <Icon name="external" extra="sm" />
              </span>
            ) : null}
          </div>
          <div className="sk-desc">
            {err && !retrying ? <Icon name="alert" extra="sm" /> : null}
            {desc || "—"}
          </div>
        </div>
      </div>
      <div className="sk-action-zone">
        <div className="sk-actions">
          {retrying ? <span className="sk-persistent">{t("skills.retrying")}</span> : null}
          {err ? (
            !retrying ? (
              <button
                className="add-btn hover-action retry-hover"
                type="button"
                aria-label={t("skills.retryAria", { name: item.name })}
                onClick={(event) => {
                  event.stopPropagation();
                  onToggle();
                  event.currentTarget.blur();
                }}
              >
                <Icon name="refresh" extra="sm" />
                {t("common.retry")}
              </button>
            ) : null
          ) : !retrying && added ? (
            <button
              className="add-btn hover-action"
              type="button"
              aria-label={t("skills.removeAria", { name: item.name })}
              onClick={(event) => {
                event.stopPropagation();
                onToggle();
                event.currentTarget.blur();
              }}
            >
              <Icon name="x" extra="sm" />
              {t("skills.remove")}
            </button>
          ) : !retrying ? (
            <button
              className="add-btn hover-action"
              type="button"
              aria-label={t("skills.addAria", { name: item.name })}
              disabled={insertDisabled}
              onClick={(event) => {
                event.stopPropagation();
                onToggle();
                event.currentTarget.blur();
              }}
            >
              <Icon name="plus" extra="sm" />
              {t("skills.add")}
            </button>
          ) : null}
          <button
            className="icon-btn open-hub"
            aria-label={t("skills.openHubViewAria", { name: item.name })}
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              onOpenHub?.();
              event.currentTarget.blur();
            }}
          >
            <Icon name="more" />
          </button>
          {!retrying && !added && !err && meta ? <span className="sk-meta">{meta}</span> : null}
        </div>
      </div>
      {showProvenance && item.kind === "skill" && item.learned ? <div className="managed-skill-drawer-meta">
        {item.provenance ? <ManagedSkillProvenance provenance={item.provenance} /> : null}
        <button type="button" className="btn small ghost danger managed-skill-forget" disabled={!canForget}
          data-tip={!canForget ? t("skills.forgetUnavailable") : undefined}
          aria-label={t("skills.forgetAria", { name: item.name })}
          onClick={event => { event.stopPropagation(); hideFly(true); onForget(); }}>
          <Icon name="trash" extra="sm" />{t("skills.forget")}
        </button>
      </div> : null}
      {flyRect
        ? createPortal(
            <SkillFlyout
              id={flyId}
              item={item}
              tone={tone}
              scope={scope}
              desc={desc}
              err={err}
              open={flyOpen}
              cardRect={flyRect}
              onPointerEnter={onFlyEnter}
              onPointerLeave={onFlyLeave}
            />,
            document.body,
          )
        : null}
    </article>
  );
}

function SkillFlyout({
  id,
  item,
  tone,
  scope,
  desc,
  err,
  open,
  cardRect,
  onPointerEnter,
  onPointerLeave,
}: {
  id: string;
  item: DrawerItem;
  tone: SkillTone;
  scope: SkillScope | "plugin";
  desc: string;
  err: boolean;
  open: boolean;
  cardRect: DOMRect;
  onPointerEnter: () => void;
  onPointerLeave: () => void;
}) {
  const { t } = useI18n();
  const glyph = itemIcon(item);
  const ref = useRef<HTMLDivElement>(null);
  const [entered, setEntered] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; side: "right" | "left" }>({
    top: cardRect.top,
    left: cardRect.right + 12,
    side: "right",
  });

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fly = el.getBoundingClientRect();
    let side: "right" | "left" = "right";
    let left = cardRect.right + 12;
    if (left + fly.width > window.innerWidth - 8) {
      left = Math.max(8, cardRect.left - fly.width - 12);
      side = "left";
    }
    let top = cardRect.top;
    if (top + fly.height > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - fly.height - 8);
    }
    setPos({ top, left, side });
  }, [cardRect]);

  useLayoutEffect(() => {
    if (!open) {
      setEntered(false);
      return;
    }
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [open]);

  return (
    <div
      ref={ref}
      id={id}
      className={`sk-fly${err ? " has-error" : ""}${entered ? " is-open" : ""}`}
      data-tone={tone}
      data-side={pos.side}
      role="tooltip"
      style={{ top: pos.top, left: pos.left }}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <span className="sk-fly-bridge" aria-hidden="true" />
      <span className="sk-fly-arrow" aria-hidden="true" />
      <div className="sk-fly-kicker">
        <span
          className={`sk-icon${item.kind === "plugin" ? " sk-icon-plugin" : ""}`}
          data-icon={glyph}
        >
          <Icon name={glyph} />
        </span>
        {SCOPE_LABEL[scope] ? t(SCOPE_LABEL[scope]) : t("skills.skillBadge")}
        {item.kind === "skill" && item.src ? <span className="chip outline xs">{item.src}</span> : null}
      </div>
      <div className="sk-fly-name">{item.name}</div>
      <div className="sk-fly-rule" aria-hidden="true" />
      <div className="sk-fly-desc">{desc || t("skills.noDesc")}</div>
    </div>
  );
}
