import { BOTTOM_PANEL_LIMITS, SIDEBAR_LIMITS, SIDE_PANEL_LIMITS } from "../layout/workbenchLayout";
import { sameValue as same, shallowEqual } from "./equality";
import { pickLocale } from "../i18n";
import { isDiagramPanelId, isTanPanelId, type DiagramPanelId, type TanPanelId } from "./types";
import { isFilePanelId, isFocusWindowPanel, isRepeatablePanelId, isScopedPanelId, panelBaseId, scopedPanelId, type FilePanelId, type FilePanelDescriptor, PANEL_IDS, agentPanelId, browserPagePanelId, isAgentPanelId, isBrowserPagePanelId, isConversationPanelId, type AgentPanelId, type AgentPanelTarget, type BrowserPagePanelId, type DockAction, type DockFloat, type DockGroup, type DockLayout, type DockLocation, type DockPreset, type DockRect, type DockTarget, type PanelId, type ScopedPanelId } from "./types";

const FLOAT_RECT: DockRect = { x: 80, y: 60, width: 560, height: 400 };
const isPanel = (value: unknown): value is PanelId => typeof value === "string" && (PANEL_IDS as readonly string[]).includes(value);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const number = (value: unknown, fallback: number) => typeof value === "number" && Number.isFinite(value) ? value : fallback;
const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const bool = (value: unknown, fallback: boolean) => typeof value === "boolean" ? value : fallback;
const DYNAMIC_VIEW_KEYS = ["fileViews", "diagramViews", "tanViews"] as const;
type DynamicViews = Pick<DockLayout, typeof DYNAMIC_VIEW_KEYS[number]>;

/** Dynamic views carry their descriptors with them, including when a pin lends them to another layout. */
export function dynamicViewDescriptors(sources: readonly Partial<DynamicViews>[], panels?: readonly PanelId[]): DynamicViews {
  const merge = <Descriptor,>(records: (Record<string, Descriptor> | undefined)[]): Record<string, Descriptor> => {
    const merged = Object.assign({}, ...records) as Record<string, Descriptor>;
    return panels ? Object.fromEntries(panels.flatMap(id => merged[id] ? [[id, merged[id]!]] : [])) : merged;
  };
  return { fileViews: merge(sources.map(source => source.fileViews)), diagramViews: merge(sources.map(source => source.diagramViews)), tanViews: merge(sources.map(source => source.tanViews)) };
}

export function createDefaultLayout(): DockLayout {
  return {
    version: 1,
    floatCoordinateVersion: 1,
    left: { visible: true, width: SIDEBAR_LIMITS.initial, ratio: 0.46, panels: ["files"] },
    rail: { mode: "expanded", lastMode: "expanded", width: 320, panels: ["environment", "context", "git-quick", "agents", "jobs"] },
    right: { visible: false, size: SIDE_PANEL_LIMITS.initial, ratio: 0.5, groups: [] },
    bottom: { visible: false, expanded: false, size: BOTTOM_PANEL_LIMITS.initial, ratio: 0.5, groups: [{ id: "bottom-main", panels: ["terminal", "problems", "tests", "output", "logs", "pvlogs"], active: "logs" }] },
    floats: [],
    hidden: { changes: { region: "right", groupId: "right-main", index: 0 }, git: { region: "right", groupId: "right-main", index: 1 }, browser: { region: "right", groupId: "right-main", index: 2 }, computer: { region: "right", groupId: "right-main", index: 3 }, commit: { region: "right", groupId: "right-main", index: 4 }, disassembler: { region: "right" }, "disassembler-quick": { region: "rail" }, btw: { region: "float", rect: { ...FLOAT_RECT } }, "agent-detail": { region: "right" }, "context-viewer": { region: "float" }, annotations: { region: "float" }, "local-files": { region: "float" }, "spill-output": { region: "float" }, "token-counter": { region: "float", rect: { x: 120, y: 90, width: 420, height: 460 } }, "file-browser": { region: "float", rect: { x: 96, y: 64, width: 960, height: 600 } }, "request-debug": { region: "float", rect: { x: 120, y: 80, width: 720, height: 520 } } },
    cards: Object.fromEntries(PANEL_IDS.map(id => [id, { collapsed: id === "context" || id === "git-quick" || id === "agents", height: id === "browser" || id === "computer" ? 320 : id === "terminal" ? 240 : null }])) as DockLayout["cards"],
    agentPanels: {},
    browserPages: {},
    fileViews: {},
    diagramViews: {},
    tanViews: {},
    presetId: "default",
  };
}

export function createChatLayout(): DockLayout {
  const layout = createDefaultLayout();
  layout.left.panels = [];
  layout.rail = { ...layout.rail, panels: ["context"], mode: "compact", lastMode: "compact" };
  layout.bottom.groups = [];
  return layout;
}

/** Hidden panels deliberately have no live location; their return address is in hidden. */
export function locatePanel(layout: DockLayout, id: PanelId): DockLocation | undefined {
  for (const region of ["left", "rail"] as const) {
    const index = layout[region].panels.indexOf(id);
    if (index >= 0) return { region, index };
  }
  for (const region of ["right", "bottom"] as const) {
    for (const group of layout[region].groups) {
      const index = group.panels.indexOf(id);
      if (index >= 0) return { region, groupId: group.id, index };
    }
  }
  for (const group of layout.floats) {
    const index = group.panels.indexOf(id);
    if (index >= 0) return { region: "float", groupId: group.id, index, rect: { ...group.rect } };
  }
  return undefined;
}

function copy(layout: DockLayout): DockLayout {
  return {
    ...layout,
    fileViews: { ...layout.fileViews },
    diagramViews: { ...layout.diagramViews },
    tanViews: { ...layout.tanViews },
    left: { ...layout.left, panels: [...layout.left.panels] },
    rail: { ...layout.rail, panels: [...layout.rail.panels] },
    right: { ...layout.right, groups: layout.right.groups.map(group => ({ ...group, panels: [...group.panels] })) },
    bottom: { ...layout.bottom, groups: layout.bottom.groups.map(group => ({ ...group, panels: [...group.panels] })) },
    floats: layout.floats.map(group => ({ ...group, panels: [...group.panels], rect: { ...group.rect } })),
    hidden: Object.fromEntries(Object.entries(layout.hidden).map(([id, location]) => [id, { ...location!, ...(location!.rect ? { rect: { ...location!.rect } } : {}) }])),
    cards: Object.fromEntries(Object.entries(layout.cards).map(([id, card]) => [id, { ...card }])) as DockLayout["cards"],
    agentPanels: Object.fromEntries(Object.entries(layout.agentPanels ?? {}).map(([id, descriptor]) => [id, { ...descriptor!, target: { ...descriptor!.target } }])),
    browserPages: Object.fromEntries(Object.entries(layout.browserPages ?? {}).map(([id, descriptor]) => [id, { ...descriptor! }])),
  };
}

const allGroups = (layout: DockLayout): DockGroup[] => [...layout.right.groups, ...layout.bottom.groups, ...layout.floats];

/** The live panels a dock target can collide with: a region as a whole, or one floating window. */
function regionPanels(layout: DockLayout, target: DockTarget): PanelId[] {
  if (target.region === "left" || target.region === "rail") return layout[target.region].panels;
  if (target.region === "right" || target.region === "bottom") return layout[target.region].groups.flatMap(group => group.panels);
  return (target.groupId ? layout.floats.find(group => group.id === target.groupId) : undefined)?.panels ?? [];
}

/** Every scoped instance the layout remembers, including closed ones with a return address. */
export function scopedPanelIds(layout: DockLayout): ScopedPanelId[] {
  const found = new Set<ScopedPanelId>();
  const add = (ids: Iterable<string>) => { for (const id of ids) if (isScopedPanelId(id)) found.add(id); };
  add(layout.left.panels);
  add(layout.rail.panels);
  for (const group of allGroups(layout)) add(group.panels);
  add(Object.keys(layout.hidden));
  add(Object.keys(layout.cards));
  const key = (id: string) => [id.slice(0, id.indexOf("@")), Number(id.slice(id.indexOf("@") + 1))] as const;
  return [...found].sort((a, b) => key(a)[0].localeCompare(key(b)[0]) || key(a)[1] - key(b)[1]);
}

/** The canonical tool plus every extra instance of it. */
export const panelInstanceIds = (layout: DockLayout, base: PanelId): PanelId[] => [base, ...scopedPanelIds(layout).filter(id => panelBaseId(id) === base)];

export const anyInstancePlaced = (layout: DockLayout, base: PanelId): boolean => panelInstanceIds(layout, base).some(id => !!locatePanel(layout, id));

/** A same-tool instance already sitting in the target region; tools stay unique per region. */
export function instancesInRegion(layout: DockLayout, base: PanelId, target: DockTarget): { panel: PanelId; location: DockLocation } | undefined {
  const panel = regionPanels(layout, target).find(id => panelBaseId(id) === panelBaseId(base));
  const location = panel ? locatePanel(layout, panel) : undefined;
  return panel && location ? { panel, location } : undefined;
}

/** Panels a move cannot place because their tool already owns the destination region. */
export function moveConflicts(layout: DockLayout, panels: readonly PanelId[], target: DockTarget): PanelId[] {
  const moving = new Set(panels);
  const bases = new Set(panels.map(panelBaseId));
  return regionPanels(layout, target).filter(id => !moving.has(id) && bases.has(panelBaseId(id)));
}

/** Extra instances are numbered; the canonical id has no suffix. */
export function allocateScopedId(layout: DockLayout, base: PanelId): PanelId {
  if (!isRepeatablePanelId(base)) return base;
  const used = new Set(panelInstanceIds(layout, base));
  let index = 2;
  while (used.has(scopedPanelId(base, index))) index++;
  return scopedPanelId(base, index);
}

export type OpenInResolution = { kind: "focus"; panel: PanelId; location: DockLocation } | { kind: "place"; panel: PanelId };

/** CSS view-transition names reject `@` (scoped ids) and `:` (instance ids). */
export const panelTransitionName = (id: PanelId): string => id.replace(/[@:]/g, "-");

/**
 * "Open this tool here" from a region: focus the region's own instance, reuse a
 * closed one, allocate a second instance when the tool already shows elsewhere,
 * and otherwise fall back to today's move/restore.
 */
export function resolveOpenIn(layout: DockLayout, panel: PanelId, target: DockTarget): OpenInResolution {
  const tool = panelsAtDockTarget([panelBaseId(panel)], target)[0] ?? panelBaseId(panel);
  const existing = instancesInRegion(layout, tool, target);
  if (existing) return { kind: "focus", ...existing };
  if (!isRepeatablePanelId(tool)) return { kind: "place", panel: tool };
  if (!anyInstancePlaced(layout, tool)) return { kind: "place", panel: tool };
  const hidden = panelInstanceIds(layout, tool).find(id => !!layout.hidden[id] && !locatePanel(layout, id));
  return { kind: "place", panel: hidden ?? allocateScopedId(layout, tool) };
}

function groupId(layout: DockLayout, base: string): string {
  const ids = new Set(allGroups(layout).map(group => group.id));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix++;
  return `${base}-${suffix}`;
}

function remove(layout: DockLayout, panels: PanelId[]): void {
  const selected = new Set(panels);
  layout.left.panels = layout.left.panels.filter(id => !selected.has(id));
  layout.rail.panels = layout.rail.panels.filter(id => !selected.has(id));
  for (const group of allGroups(layout)) {
    const activeIndex = group.panels.indexOf(group.active);
    group.panels = group.panels.filter(id => !selected.has(id));
    if (!group.panels.includes(group.active) && group.panels.length) group.active = group.panels[Math.min(activeIndex, group.panels.length - 1)]!;
  }
  for (const id of panels) delete layout.hidden[id];
}

function clean(layout: DockLayout): void {
  for (const region of ["right", "bottom"] as const) {
    layout[region].groups = layout[region].groups.filter(group => group.panels.length > 0);
    if (layout[region].groups.length < 2) layout[region].ratio = 0.5;
  }
  layout.floats = layout.floats.filter(group => group.panels.length > 0);
}

export function removePanels(layout: DockLayout, panels: PanelId[]): DockLayout {
  if (!panels.length) return layout;
  const next = relocation(layout);
  remove(next, panels);
  for (const id of panels) delete next.cards[id];
  clean(next);
  return shareLayout(layout, next);
}

const isEmpty = (layout: DockLayout, region: "right" | "bottom"): boolean => layout[region].groups.length === 0;

/** The live list holding a panel: a left/rail card list or a tab group. */
function holder(layout: DockLayout, id: PanelId): { list: PanelId[]; group?: DockGroup } | undefined {
  for (const region of ["left", "rail"] as const) if (layout[region].panels.includes(id)) return { list: layout[region].panels };
  const group = allGroups(layout).find(item => item.panels.includes(id));
  return group ? { list: group.panels, group } : undefined;
}

function replaceInPlace(layout: DockLayout, from: PanelId, to: PanelId): void {
  const found = holder(layout, from);
  if (!found) return;
  found.list[found.list.indexOf(from)] = to;
  if (found.group?.active === from) found.group.active = to;
}

const orderedPanels = (layout: DockLayout): PanelId[] => [...layout.left.panels, ...layout.rail.panels, ...allGroups(layout).flatMap(group => group.panels)];
const placedBrowserPages = (layout: DockLayout, sessionId: string): BrowserPagePanelId[] =>
  orderedPanels(layout).filter((id): id is BrowserPagePanelId => isBrowserPagePanelId(id) && layout.browserPages[id]?.sessionId === sessionId);

/** Passive placement at a remembered address: no region opens and no group changes its tab. */
function placeAt(layout: DockLayout, panel: PanelId, location: DockLocation): void {
  if (location.region === "left" || location.region === "rail") {
    const list = layout[location.region].panels;
    list.splice(clamp(location.index ?? list.length, 0, list.length), 0, panel);
    return;
  }
  const region = location.region === "float" ? "right" : location.region;
  const group = (location.region === "float" ? layout.floats.find(item => item.id === location.groupId) : undefined)
    ?? layout[region].groups.find(item => item.id === location.groupId) ?? layout[region].groups[0];
  if (group) group.panels.splice(clamp(location.index ?? group.panels.length, 0, group.panels.length), 0, panel);
  else layout[region].groups.push({ id: groupId(layout, `${region}-main`), panels: [panel], active: panel });
}

/**
 * A new page joins its opener, else the focused page, else the chat's other pages.
 * The chat's first page, or one opened from a showing start page, takes the generic
 * Browser tab's place so the tab strip does not keep an empty start page beside it.
 */
function landBrowserPage(layout: DockLayout, panel: BrowserPagePanelId, sessionId: string, reveal: boolean, after?: BrowserPagePanelId): void {
  const siblings = placedBrowserPages(layout, sessionId).filter(id => id !== panel);
  const insertAfter = (reference: PanelId) => { const found = holder(layout, reference)!; found.list.splice(found.list.indexOf(reference) + 1, 0, panel); };
  const anchor = locatePanel(layout, "browser");
  const takeAnchor = (location: DockLocation) => {
    layout.cards[panel] = { ...layout.cards.browser!, collapsed: false };
    replaceInPlace(layout, "browser", panel);
    layout.hidden.browser = location;
  };
  const showing = anchor && (anchor.region === "left" || anchor.region === "rail" ? !layout.cards.browser?.collapsed : allGroups(layout).find(group => group.id === anchor.groupId)?.active === "browser");
  if (after && siblings.includes(after)) insertAfter(after);
  else if (reveal && anchor && showing) takeAnchor(anchor);
  else if (layout.lastBrowserPage && siblings.includes(layout.lastBrowserPage)) insertAfter(layout.lastBrowserPage);
  else if (siblings.length) insertAfter(siblings.at(-1)!);
  else if (anchor) takeAnchor(anchor);
  else placeAt(layout, panel, layout.hidden.browser ?? { region: "right" });
}

/**
 * Visibility convergence, only ever applied to a final layout. A region that
 * lost its last module collapses, so an empty tab strip never keeps occupying
 * width (right) or height (bottom).
 *
 * Left cards and the conversation rail keep their state when empty: both are
 * deliberate empty states with their own "add a tool" affordance, and the rail
 * is an overlay that occupies no layout space.
 *
 * `before` is the layout the step started from: a region that was already
 * empty stays open, so an explicit "region visible" on an empty region still
 * shows its "add a tool" state. Without `before` (persisted data) every empty
 * region converges. Sizes, ratios, `bottom.expanded` and `rail.lastMode` are
 * user intent and survive; only `visible` changes.
 */
export function settle(layout: DockLayout, before?: DockLayout): void {
  for (const region of ["right", "bottom"] as const) {
    if (!isEmpty(layout, region)) continue;
    if (before && isEmpty(before, region)) continue;
    layout[region].visible = false;
  }
}

function reveal(layout: DockLayout, location: DockLocation, panel: PanelId): void {
  if (location.region === "left") layout.left.visible = true;
  else if (location.region === "rail") {
    if (layout.rail.mode === "hidden") layout.rail.mode = layout.rail.lastMode;
  } else if (location.region === "float") {
    const index = layout.floats.findIndex(group => group.id === location.groupId);
    if (index >= 0) {
      const group = layout.floats.splice(index, 1)[0]!;
      group.active = panel;
      group.minimized = false;
      layout.floats.push(group);
    }
  } else {
    layout[location.region].visible = true;
    if (location.region === "bottom") layout.bottom.expanded = true;
    const group = layout[location.region].groups.find(item => item.id === location.groupId);
    if (group) group.active = panel;
  }
}

/** target.index is a gap in the original list, before removing the moving panels. */
function move(layout: DockLayout, requested: PanelId[], target: DockTarget, preserveRequestedOrder = false): PanelId[] {
  const ordered = [...layout.left.panels, ...layout.rail.panels, ...allGroups(layout).flatMap(group => group.panels), ...Object.keys(layout.hidden) as PanelId[]];
  // A brand-new instance has no return address yet; it becomes known here.
  const known = new Set(ordered);
  for (const id of requested) if (isScopedPanelId(id) && !known.has(id)) { ordered.push(id); known.add(id); }
  const conflicts = moveConflicts(layout, requested, target);
  const conflictBases = new Set(conflicts.map(panelBaseId));
  const allowed = requested.filter(id => !conflictBases.has(panelBaseId(id)));
  if (!allowed.length) return [];
  const panels = preserveRequestedOrder ? allowed.filter(id => known.has(id)) : ordered.filter(id => allowed.includes(id));
  if (!panels.length) return [];
  const source = allGroups(layout).find(group => panels.every(id => group.panels.includes(id)));
  const active = source && panels.includes(source.active) ? source.active : panels[0]!;
  const wholeGroup = source && source.panels.length === panels.length ? source.id : undefined;
  const oldGroups = target.region === "right" || target.region === "bottom" ? layout[target.region].groups : [];
  let destination = target.region === "float"
    ? layout.floats.find(group => group.id === target.groupId)
    : oldGroups.find(group => group.id === target.groupId) ?? oldGroups[0];
  // With two groups an outer edge selects its existing group, never a third.
  if (target.split && oldGroups.length === 2) destination = target.split === "before" ? oldGroups[0] : oldGroups[1];
  const split = !!target.split && oldGroups.length === 1;
  const originalList = target.region === "left" || target.region === "rail" ? layout[target.region].panels : destination?.panels ?? [];
  const gap = target.index === undefined ? originalList.length : clamp(target.index, 0, originalList.length);
  const index = gap - originalList.slice(0, gap).filter(id => panels.includes(id)).length;
  remove(layout, panels);
  for (const id of panels) if (isScopedPanelId(id)) layout.cards[id] ??= { collapsed: false, height: layout.cards[panelBaseId(id)]?.height ?? null };
  if (target.region === "left" || target.region === "rail") {
    layout[target.region].panels.splice(index, 0, ...panels);
    reveal(layout, { region: target.region }, active);
  } else if (target.region === "float") {
    let floating = destination as DockFloat | undefined;
    if (!floating) {
      // Keep a whole group's identity when detaching it; empty sources are removed below.
      clean(layout);
      floating = { id: groupId(layout, target.groupId ?? wholeGroup ?? `float-${panels[0]}`), panels: [], active, rect: { ...(target.rect ?? FLOAT_RECT) }, minimized: false, maximized: false };
      layout.floats.push(floating);
    }
    floating.panels.splice(index, 0, ...panels);
    if (target.rect) {
      floating.rect = { ...target.rect };
      // A direct move/resize overrides full-workbench maximization.
      floating.maximized = false;
    }
    reveal(layout, { region: "float", groupId: floating.id }, active);
  } else {
    const region = layout[target.region];
    if (split || !destination) {
      const reference = destination;
      clean(layout);
      destination = { id: groupId(layout, wholeGroup ?? target.groupId ?? `${target.region}-group`), panels: [], active };
      const referenceIndex = reference ? region.groups.indexOf(reference) : -1;
      region.groups.splice(referenceIndex < 0 ? region.groups.length : referenceIndex + (target.split === "after" ? 1 : 0), 0, destination);
      region.ratio = 0.5;
    }
    destination.panels.splice(split ? 0 : index, 0, ...panels);
    reveal(layout, { region: target.region, groupId: destination.id }, active);
  }
  clean(layout);
  return panels;
}

const RAIL_CARDS = [["git", "git-quick"], ["disassembler", "disassembler-quick"]] as const;

/** Tools with their own quick card leave the full workbench in place. */
export function panelsAtDockTarget(panels: readonly PanelId[], target: DockTarget): PanelId[] {
  return target.region === "rail" ? [...new Set(panels.map(panel => RAIL_CARDS.find(([full]) => full === panel)?.[1] ?? panel))] : [...panels];
}

/** Only relocation edits several containers at once. Descriptors and individual
 * card settings remain shared until the corresponding operation writes them. */
function relocation(layout: DockLayout): DockLayout {
  const group = <T extends DockGroup>(value: T) => ({ ...value, panels: [...value.panels] });
  return {
    ...layout, hidden: { ...layout.hidden }, cards: { ...layout.cards },
    left: { ...layout.left, panels: [...layout.left.panels] },
    rail: { ...layout.rail, panels: [...layout.rail.panels] },
    right: { ...layout.right, groups: layout.right.groups.map(group) },
    bottom: { ...layout.bottom, groups: layout.bottom.groups.map(group) },
    floats: layout.floats.map(group),
  };
}

function draft(layout: DockLayout, action: DockAction): DockLayout {
  switch (action.type) {
    case "region": case "resize": return { ...layout, [action.region]: { ...layout[action.region] } };
    case "bottomExpanded": return { ...layout, bottom: { ...layout.bottom } };
    case "railMode": return { ...layout, rail: { ...layout.rail } };
    case "raise": return { ...layout, floats: [...layout.floats] };
    case "float": return { ...layout, floats: layout.floats.map(group => group.id === action.groupId ? { ...group } : group) };
    case "activate": {
      const change = <T extends DockGroup>(group: T) => group.id === action.groupId ? { ...group } : group;
      for (const region of ["right", "bottom"] as const) {
        if (layout[region].groups.some(group => group.id === action.groupId)) {
          return { ...layout, [region]: { ...layout[region], groups: layout[region].groups.map(change) } };
        }
      }
      return { ...layout, floats: layout.floats.map(change) };
    }
    case "card": return { ...layout, cards: { ...layout.cards, [action.panel]: { ...layout.cards[action.panel] } } };
    case "left-card-shares": {
      const cards = { ...layout.cards };
      for (const id of layout.left.panels) if (action.shares[id] !== undefined) cards[id] = { ...cards[id]! };
      return { ...layout, cards };
    }
    case "agent-focus": case "browser-page-focus": return { ...layout };
    case "agent-open": return { ...layout, cards: { ...layout.cards }, hidden: { ...layout.hidden }, agentPanels: { ...layout.agentPanels } };
    case "file-state": return { ...layout, fileViews: { ...layout.fileViews } };
    case "file-open": case "diagram-open": case "tan-open": {
      const family = action.type === "file-open" ? "fileViews" : action.type === "tan-open" ? "tanViews" : "diagramViews";
      return { ...layout, cards: { ...layout.cards }, hidden: { ...layout.hidden }, [family]: { ...layout[family] } };
    }
    case "file-close": return { ...relocation(layout), fileViews: { ...layout.fileViews } };
    case "tan-close": return { ...relocation(layout), tanViews: { ...layout.tanViews } };
    case "diagram-close": return { ...relocation(layout), diagramViews: { ...layout.diagramViews } };
    case "browser-page-open": case "browser-page-close": return { ...relocation(layout), browserPages: { ...layout.browserPages } };
    default: return relocation(layout);
  }
}

export function shareLayout(before: DockLayout, next: DockLayout): DockLayout {
  if (before === next) return before;
  for (const key of ["left", "right", "bottom", "rail", "floats", "hidden", "cards", "agentPanels", "fileViews", "diagramViews", "tanViews", "browserPages"] as const) {
    if (before[key] !== next[key] && same(before[key], next[key])) Object.assign(next, { [key]: before[key] });
  }
  return shallowEqual(before, next) ? before : next;
}

export function dockReducer(layout: DockLayout, action: DockAction, locked = false): DockLayout {
  if (locked && (action.type === "move" || action.type === "resize" || action.type === "left-card-shares")) return layout;
  if (action.type === "apply") return same(layout, action.layout) ? layout : copy(action.layout);
  const next = draft(layout, action);
  switch (action.type) {
    case "move": {
      // A quick card can reopen its full workspace in the original location.
      let moved: PanelId[];
      const cards = action.target.region === "rail" ? RAIL_CARDS.filter(([full]) => action.panels.includes(full)) : [];
      if (cards.length) {
        let target = action.target;
        for (const [full, quick] of cards) {
          const old = locatePanel(next, full);
          if (old?.region !== "rail") continue;
          remove(next, [full]);
          next.hidden[full] = { region: "right", ...(next.right.groups[0] ? { groupId: next.right.groups[0].id } : {}) };
          next.cards[quick] = { ...next.cards[full]! };
          if (target.index !== undefined && old.index !== undefined && old.index < target.index) target = { ...target, index: target.index - 1 };
        }
        moved = move(next, panelsAtDockTarget(action.panels, target), target, true);
      } else moved = move(next, action.panels, action.target);
      if (!moved.length) return layout;
      break;
    }
    case "agent-focus": {
      if (next.agentPanels[action.panel]) next.lastAgentPanel = action.panel;
      break;
    }
    case "agent-open": {
      const old = next.agentPanels[action.panel];
      let replaceLegacy = false;
      next.agentPanels[action.panel] = { scope: action.descriptor.scope, target: { ...old?.target, ...action.descriptor.target } };
      if (!next.cards[action.panel]) next.cards[action.panel] = { collapsed: false, height: null };
      if (!locatePanel(next, action.panel) && !next.hidden[action.panel]) {
        const last = next.lastAgentPanel;
        const previous = last ? locatePanel(next, last) ?? next.hidden[last] : undefined;
        const legacy = locatePanel(next, "agent-detail") ?? next.hidden["agent-detail"] ?? { region: "right" as const };
        const location = previous ?? legacy;
        next.hidden[action.panel] = location.region === "left" || location.region === "rail"
          ? { ...location, ...(location.index === undefined ? {} : { index: location.index + (previous ? 1 : 0) }) }
          : { region: location.region, ...(location.groupId ? { groupId: location.groupId } : {}), ...(location.region === "float" && location.rect ? { rect: location.rect } : {}) };
        replaceLegacy = !previous && !!locatePanel(next, "agent-detail");
      }
      next.lastAgentPanel = action.panel;
      const opened = dockReducer(next, { type: "open", panel: action.panel }, locked);
      return replaceLegacy ? dockReducer(opened, { type: "hide", panels: ["agent-detail"] }, locked) : opened;
    }
    case "file-open":
    case "diagram-open": {
      if (action.type === "file-open") next.fileViews[action.panel] = { ...next.fileViews[action.panel], ...action.descriptor };
      else next.diagramViews[action.panel] = { ...action.descriptor };
      next.cards[action.panel] ??= { collapsed: false, height: null };
      if (!locatePanel(next, action.panel) && !next.hidden[action.panel]) {
        if (action.type === "file-open" && action.region === "right") {
          next.hidden[action.panel] = {
            region: "right",
            groupId: next.right.groups[0]?.id ?? "right-main",
          };
        } else {
          next.hidden[action.panel] = {
            region: "float", groupId: `float-${action.panel}`, rect: action.rect ?? { x: 100, y: 70, width: action.type === "file-open" ? 800 : 900, height: action.type === "file-open" ? 640 : 680 },
          };
        }
      }
      return dockReducer(next, { type: "open", panel: action.panel }, locked);
    }
    case "tan-open": {
      next.tanViews[action.panel] = { ...next.tanViews[action.panel], ...action.descriptor };
      next.cards[action.panel] ??= { collapsed: false, height: null };
      if (!locatePanel(next, action.panel) && !next.hidden[action.panel]) next.hidden[action.panel] = { region: "float", groupId: `float-${action.panel}`, rect: action.rect ?? { x: 120, y: 80, width: 520, height: 560 } };
      return dockReducer(next, { type: "open", panel: action.panel }, locked);
    }
    case "tan-close": {
      remove(next, action.panels);
      for (const id of action.panels) { delete next.tanViews[id]; delete next.cards[id]; }
      clean(next);
      break;
    }
    case "file-close":
    case "diagram-close": {
      remove(next, action.panels);
      const views = action.type === "file-close" ? next.fileViews : next.diagramViews;
      for (const id of action.panels) { delete views[id]; delete next.cards[id]; }
      clean(next);
      break;
    }
    case "file-state": {
      if (next.fileViews[action.panel]) next.fileViews[action.panel] = { ...next.fileViews[action.panel]!, ...action.patch };
      break;
    }
    case "browser-page-open": {
      const { panel, descriptor } = action;
      next.browserPages[panel] = { ...next.browserPages[panel], ...descriptor };
      next.cards[panel] ??= { collapsed: false, height: null };
      if (!locatePanel(next, panel)) {
        const previous = next.hidden[panel];
        if (previous) {
          placeAt(next, panel, previous);
          delete next.hidden[panel];
        } else {
          landBrowserPage(next, panel, descriptor.sessionId, action.reveal, action.after);
        }
        clean(next);
      }
      if (action.reveal) {
        next.lastBrowserPage = panel;
        const location = locatePanel(next, panel);
        if (location) reveal(next, location, panel);
        next.cards[panel] = { ...next.cards[panel]!, collapsed: false };
      }
      break;
    }
    case "browser-page-focus": {
      if (next.browserPages[action.panel]) next.lastBrowserPage = action.panel;
      break;
    }
    case "browser-page-close": {
      const panels = action.panels.filter(id => next.browserPages[id]);
      if (!panels.length) break;
      const focused = next.lastBrowserPage, sessionId = focused ? next.browserPages[focused]?.sessionId : undefined;
      const group = focused && panels.includes(focused) ? allGroups(next).find(item => item.panels.includes(focused)) : undefined;
      remove(next, panels);
      for (const id of panels) { delete next.browserPages[id]; delete next.cards[id]; delete next.hidden[id]; }
      clean(next);
      if (focused && !next.browserPages[focused]) {
        // The tab that took the closed one's place is the chat's page now.
        const neighbour = group?.panels.length && isBrowserPagePanelId(group.active) && next.browserPages[group.active]?.sessionId === sessionId ? group.active : sessionId ? placedBrowserPages(next, sessionId)[0] : undefined;
        if (neighbour) next.lastBrowserPage = neighbour; else delete next.lastBrowserPage;
      }
      break;
    }
    case "hide": {
      const locations = action.panels.map(panel => {
        const location = locatePanel(next, panel);
        if (location?.index !== undefined) {
          const hiddenSlots = Object.values(next.hidden).filter(old => old!.region === location.region && old!.groupId === location.groupId && old!.index !== undefined).map(old => old!.index!).sort((a, b) => a - b);
          for (const slot of hiddenSlots) if (slot <= location.index) location.index++;
        }
        return [panel, location] as const;
      });
      remove(next, locations.filter(([, location]) => location).map(([panel]) => panel));
      for (const [panel, location] of locations) if (location) next.hidden[panel] = location;
      clean(next);
      break;
    }
    case "open": {
      let location = locatePanel(next, action.panel);
      if (!location) {
        const previous = next.hidden[action.panel];
        if (!previous) return layout;
        // A hidden group can be reopened in any order. Its missing earlier tabs
        // still occupy saved slots, but not gaps in the current live strip.
        const earlierHidden = Object.entries(next.hidden).filter(([id, old]) => id !== action.panel && old!.region === previous.region && old!.groupId === previous.groupId && old!.index !== undefined && previous.index !== undefined && old!.index < previous.index).length;
        const restore: DockTarget = { ...previous, ...(previous.index === undefined ? {} : { index: Math.max(0, previous.index - earlierHidden) }) };
        // A surviving float may have been moved/resized since this tab was
        // hidden. Restore the tab, not stale geometry over its current group.
        if (restore.region === "float" && next.floats.some(group => group.id === restore.groupId)) delete restore.rect;
        move(next, [action.panel], restore);
        location = locatePanel(next, action.panel);
      }
      if (location) reveal(next, location, action.panel);
      next.cards[action.panel] = { ...next.cards[action.panel]!, collapsed: false };
      break;
    }
    case "reveal": {
      const location = locatePanel(next, action.panel);
      if (!location) break;
      reveal(next, location, action.panel);
      next.cards[action.panel] ??= { collapsed: false, height: null };
      next.cards[action.panel] = { ...next.cards[action.panel]!, collapsed: false };
      break;
    }
    case "activate": {
      const group = allGroups(next).find(item => item.id === action.groupId);
      if (group?.panels.includes(action.panel)) group.active = action.panel;
      break;
    }
    case "region":
      if (action.region === "rail") next.rail.mode = action.visible ? next.rail.lastMode : "hidden";
      else next[action.region].visible = action.visible;
      break;
    case "railMode":
      next.rail.mode = action.mode;
      if (action.mode !== "hidden") next.rail.lastMode = action.mode;
      break;
    case "bottomExpanded":
      next.bottom.expanded = action.expanded;
      if (action.expanded) next.bottom.visible = true;
      break;
    case "card": {
      const card = next.cards[action.panel]!;
      if (action.collapsed !== undefined) {
        card.collapsed = action.collapsed;
        if (next.left.panels.includes(action.panel)) next.left = { ...next.left, panels: [...next.left.panels] };
      }
      if (!locked && action.height !== undefined) {
        card.height = action.height === null ? null : Math.max(action.panel === "terminal" ? 240 : 80, action.height);
        if (action.height === null) delete card.leftShare;
      }
      break;
    }
    case "left-card-shares": {
      for (const id of next.left.panels) {
        const share = action.shares[id];
        if (share === null) delete next.cards[id]!.leftShare;
        else if (share !== undefined) next.cards[id]!.leftShare = share;
      }
      break;
    }
    case "resize": {
      const region = next[action.region];
      if (action.ratio !== undefined && "ratio" in region) region.ratio = clamp(action.ratio, 0.15, 0.85);
      if (action.size !== undefined) {
        if (action.region === "left") next.left.width = clamp(action.size, SIDEBAR_LIMITS.min, SIDEBAR_LIMITS.max);
        else if (action.region === "rail") next.rail.width = clamp(action.size, 280, 480);
        else if (action.region === "right") next.right.size = Math.max(320, action.size);
        else next.bottom.size = Math.max(BOTTOM_PANEL_LIMITS.min, action.size);
      }
      break;
    }
    case "float": {
      const group = next.floats.find(item => item.id === action.groupId);
      if (!group) break;
      if (!locked && action.rect) group.rect = { ...action.rect };
      if (action.minimized !== undefined) group.minimized = action.minimized;
      if (action.maximized !== undefined) group.maximized = action.maximized;
      break;
    }
    case "raise": {
      const index = next.floats.findIndex(group => group.id === action.groupId);
      if (index >= 0) next.floats.push(next.floats.splice(index, 1)[0]!);
      break;
    }
  }
  // Only the committed result is judged; move() reorders inside a region and
  // briefly empties it on the way, so settling there would drop live regions.
  // Folding moves only the title down; the remaining panes reclaim the body space.
  if (next.left.panels !== layout.left.panels) {
    next.left.panels.sort((a, b) => Number(next.cards[a]!.collapsed) - Number(next.cards[b]!.collapsed));
    settle(next, layout);
  }
  return shareLayout(layout, next);
}

/** A preset remembers an Agent landing place, never session-specific identities. */
export function agentPresetLayout(layout: DockLayout): DockLayout {
  const ids = Object.keys(layout.agentPanels ?? {}) as AgentPanelId[];
  if (!ids.length) return copy(layout);
  const opened = ids.filter(id => locatePanel(layout, id));
  const last = layout.lastAgentPanel && ids.includes(layout.lastAgentPanel) ? layout.lastAgentPanel : opened[0] ?? ids[0]!;
  const destination = locatePanel(layout, last) ?? layout.hidden[last] ?? { region: "right" as const };
  let result = dockReducer(layout, { type: "hide", panels: ids });
  result = copy(result);
  for (const id of ids) { delete result.hidden[id]; delete result.cards[id]; delete result.agentPanels[id]; }
  delete result.lastAgentPanel;
  result = dockReducer(result, { type: "move", panels: ["agent-detail"], target: destination });
  if (!opened.length) result = dockReducer(result, { type: "hide", panels: ["agent-detail"] });
  return result;
}

/** Applying a preset relocates open Agent views without importing another session's targets. */
export function applyAgentPreset(preset: DockLayout, current: DockLayout): DockLayout {
  const ids = Object.keys(current.agentPanels ?? {}) as AgentPanelId[];
  if (!ids.length) return copy(preset);
  const ordered = [...current.left.panels, ...current.rail.panels, ...allGroups(current).flatMap(group => group.panels)].filter(isAgentPanelId);
  let result = copy(preset);
  for (const id of ordered) {
    const descriptor = current.agentPanels[id];
    if (!descriptor) continue;
    result = dockReducer(result, { type: "agent-open", panel: id, descriptor });
    result.cards[id] = { ...current.cards[id]! };
  }
  for (const id of ids.filter(id => !ordered.includes(id))) {
    const descriptor = current.agentPanels[id];
    if (!descriptor) continue;
    result.agentPanels[id] = descriptor;
    result.cards[id] = { ...current.cards[id]! };
    if (current.hidden[id]) result.hidden[id] = { ...current.hidden[id] };
  }
  const last = current.lastAgentPanel;
  if (last && result.agentPanels[last]) {
    result.lastAgentPanel = last;
    if (ordered.includes(last)) result = dockReducer(result, { type: "open", panel: last });
  }
  return result;
}

/** Like Agents, a preset keeps one generic Browser tab where the focused page was, never the pages. */
export function browserPagePresetLayout(layout: DockLayout): DockLayout {
  const ids = Object.keys(layout.browserPages ?? {}) as BrowserPagePanelId[];
  if (!ids.length) return copy(layout);
  const result = copy(layout);
  const placed = ids.filter(id => locatePanel(result, id));
  const focused = result.lastBrowserPage && placed.includes(result.lastBrowserPage) ? result.lastBrowserPage : placed[0];
  if (focused && !locatePanel(result, "browser")) { replaceInPlace(result, focused, "browser"); delete result.hidden.browser; }
  remove(result, ids);
  for (const id of ids) { delete result.cards[id]; delete result.browserPages[id]; }
  delete result.lastBrowserPage;
  clean(result);
  settle(result, layout);
  return result;
}

/** Applying a preset lands the chat's pages again, in their order, at the preset's Browser place. */
export function applyBrowserPagePreset(preset: DockLayout, current: DockLayout): DockLayout {
  if (!Object.keys(current.browserPages ?? {}).length) return copy(preset);
  let result = copy(preset);
  for (const id of orderedPanels(current).filter(isBrowserPagePanelId)) {
    const descriptor = current.browserPages[id];
    if (!descriptor) continue;
    result = dockReducer(result, { type: "browser-page-open", panel: id, descriptor, reveal: false });
    result.cards[id] = { ...current.cards[id]! };
  }
  if (current.lastBrowserPage && result.browserPages[current.lastBrowserPage]) result.lastBrowserPage = current.lastBrowserPage;
  return result;
}

/** Presets and the "modified" baseline never carry per-session Agents or pages. */
export const instancePresetLayout = (layout: DockLayout): DockLayout => {
  const result = removePanels(browserPagePresetLayout(agentPresetLayout(layout)), Object.keys(layout.cards).filter(id => isConversationPanelId(id) || isFilePanelId(id) || isDiagramPanelId(id) || isTanPanelId(id)));
  result.fileViews = {};
  result.diagramViews = {};
  result.tanViews = {};
  return result;
};
/** Presets and layout undo retain live views and their latest state, never resurrect closed subjects. */
export function preserveDynamicViews(layout: DockLayout, current: DockLayout, families: readonly (keyof DynamicViews)[] = DYNAMIC_VIEW_KEYS): DockLayout {
  let result = copy(layout);
  for (const family of families) {
    const closed = Object.keys(result[family]).filter(id => !current[family][id]);
    if (closed.length > 0) result = dockReducer(result, family === "fileViews" ? { type: "file-close", panels: closed as FilePanelId[] } : family === "tanViews" ? { type: "tan-close", panels: closed as TanPanelId[] } : { type: "diagram-close", panels: closed as DiagramPanelId[] });
    for (const id of Object.keys(current[family]) as PanelId[]) {
      if (result[family][id]) { Object.assign(result[family], { [id]: current[family][id]! }); continue; }
      result = dockReducer(result, family === "fileViews"
        ? { type: "file-open", panel: id as FilePanelId, descriptor: current.fileViews[id]! }
        : family === "tanViews" ? { type: "tan-open", panel: id as TanPanelId, descriptor: current.tanViews[id]! }
        : { type: "diagram-open", panel: id as DiagramPanelId, descriptor: current.diagramViews[id]! });
      const location = locatePanel(current, id) ?? current.hidden[id];
      if (location) result = dockReducer(result, { type: "move", panels: [id], target: location });
      if (!locatePanel(current, id)) result = dockReducer(result, { type: "hide", panels: [id] });
    }
  }
  return result;
}

/** /new copies the current workspace, including file buffers, with fresh view identities. */
export function newConversationLayout(layout: DockLayout): DockLayout {
  const pinned = new Set(layout.floats.filter(group => group.pin).flatMap(group => group.panels));
  const current = removePanels(copy(layout), [...pinned]);
  current.fileViews = Object.fromEntries(Object.entries(current.fileViews).filter(([id]) => !pinned.has(id as PanelId)));
  let next = preserveDynamicViews(instancePresetLayout(current), current, ["fileViews"]);
  next = dockReducer(next, { type: "hide", panels: PANEL_IDS.filter(isFocusWindowPanel) });
  for (const [oldId, descriptor] of Object.entries(next.fileViews)) {
    const previous = oldId as FilePanelId, id: FilePanelId = `file-view:${crypto.randomUUID()}`;
    replaceInPlace(next, previous, id);
    next.fileViews[id] = { ...descriptor };
    next.cards[id] = { ...next.cards[previous]! };
    if (next.hidden[previous]) next.hidden[id] = next.hidden[previous];
    delete next.fileViews[previous]; delete next.cards[previous]; delete next.hidden[previous];
  }
  return next;
}

export const applyInstancePreset = (preset: DockLayout, current: DockLayout): DockLayout => {
  let result = preserveDynamicViews(applyBrowserPagePreset(applyAgentPreset(preset, current), current), current);
  for (const panel of Object.keys(current.cards).filter(isConversationPanelId)) {
    const location = locatePanel(current, panel) ?? current.hidden[panel];
    result = { ...result, cards: { ...result.cards, [panel]: current.cards[panel]! }, hidden: { ...result.hidden, [panel]: location ?? { region: "float" } } };
    if (locatePanel(current, panel)) result = dockReducer(result, { type: "open", panel });
  }
  return result;
};

/** "Browser" in a tools menu shows the chat's focused page when there is one (even if hidden), not a blank start page. */
export function browserRevealTarget(layout: DockLayout, sessionId?: string): PanelId {
  const all = (Object.keys(layout.browserPages ?? {}) as BrowserPagePanelId[]).filter(id => sessionId === undefined || layout.browserPages[id]!.sessionId === sessionId);
  const placed = all.filter(id => locatePanel(layout, id));
  const hidden = all.filter(id => !locatePanel(layout, id) && layout.hidden[id]);
  const candidates = placed.length ? placed : hidden;
  return layout.lastBrowserPage && candidates.includes(layout.lastBrowserPage) ? layout.lastBrowserPage : candidates[0] ?? "browser";
}

export function builtInPresets(zh?: boolean): DockPreset[] {
  const pick = <T,>(zhValue: T, enValue: T): T => zh === undefined ? pickLocale(zhValue, enValue) : (zh ? zhValue : enValue);
  const standard = createDefaultLayout();
  const focus = createDefaultLayout();
  focus.presetId = "focus";
  focus.left.visible = false;
  focus.rail.mode = "hidden";
  focus.bottom.visible = false;
  const debug = createDefaultLayout();
  debug.presetId = "debug";
  debug.right.visible = true;
  debug.right.groups = [{ id: "right-git", panels: ["git"], active: "git" }, { id: "right-changes", panels: ["changes", "browser", "computer"], active: "changes" }];
  for (const panel of ["changes", "git", "browser", "computer"] as const) delete debug.hidden[panel];
  debug.bottom.visible = true;
  debug.bottom.expanded = true;
  debug.bottom.groups = [{ id: "bottom-terminal", panels: ["terminal", "problems", "tests", "output"], active: "terminal" }, { id: "bottom-logs", panels: ["logs", "pvlogs"], active: "logs" }];
  debug.rail.mode = debug.rail.lastMode = "compact";
  return [{ id: "default", name: pick("默认", "Default"), layout: standard, builtin: true }, { id: "focus", name: pick("专注", "Focus"), layout: focus, builtin: true }, { id: "debug", name: pick("调试", "Debug"), layout: debug, builtin: true }];
}

function readRect(value: unknown): DockRect {
  const raw = record(value);
  return { x: number(raw.x, FLOAT_RECT.x), y: number(raw.y, FLOAT_RECT.y), width: Math.max(320, number(raw.width, FLOAT_RECT.width)), height: Math.max(200, number(raw.height, FLOAT_RECT.height)) };
}

/** Persistence boundary only. The reducer consumes the typed, normalized model. */
export function normalizeLayout(value: unknown): DockLayout {
  const raw = record(value);
  if (raw.version !== 1) return createDefaultLayout();
  const layout = createDefaultLayout();
  for (const [id, value] of Object.entries(record(raw.agentPanels))) {
    const descriptor = record(value), target = record(descriptor.target);
    if (!isAgentPanelId(id) || typeof descriptor.scope !== "string" || typeof target.agentId !== "string" || agentPanelId(descriptor.scope, target.agentId) !== id) continue;
    layout.agentPanels[id] = { scope: descriptor.scope, target: target as AgentPanelTarget };
  }
  for (const [id, value] of Object.entries(record(raw.browserPages))) {
    const descriptor = record(value);
    if (!isBrowserPagePanelId(id) || typeof descriptor.sessionId !== "string" || typeof descriptor.pageId !== "string" || browserPagePanelId(descriptor.sessionId, descriptor.pageId) !== id) continue;
    layout.browserPages[id] = { sessionId: descriptor.sessionId, pageId: descriptor.pageId, ...(typeof descriptor.title === "string" ? { title: descriptor.title } : {}) };
  }
  for (const [id, value] of Object.entries(record(raw.fileViews))) {
    const descriptor = record(value);
    if (isFilePanelId(id) && typeof descriptor.workspaceId === "string" && typeof descriptor.path === "string" && typeof descriptor.fileId === "string") layout.fileViews[id] = descriptor as FilePanelDescriptor;
  }
  for (const [id, value] of Object.entries(record(raw.diagramViews))) {
    const descriptor = record(value);
    if (isDiagramPanelId(id) && typeof descriptor.code === "string") {
      const { kind, title } = descriptor;
      layout.diagramViews[id] = { code: descriptor.code,
        ...((kind === "svg" || kind === "chart" || kind === "mermaid") && { kind }),
        ...(typeof title === "string" && { title }) };
    }
  }
  for (const [id, value] of Object.entries(record(raw.tanViews))) {
    const descriptor = record(value);
    if (isTanPanelId(id) && typeof descriptor.sessionId === "string" && typeof descriptor.tanId === "string") layout.tanViews[id] = { sessionId: descriptor.sessionId, tanId: descriptor.tanId, ...(typeof descriptor.name === "string" ? { name: descriptor.name } : {}) };
  }
  const validPanel = (id: unknown): id is PanelId => isPanel(id) || typeof id === "string" && (isAgentPanelId(id) && !!layout.agentPanels[id] || isBrowserPagePanelId(id) && !!layout.browserPages[id] || isConversationPanelId(id) || isFilePanelId(id) && !!layout.fileViews[id] || isDiagramPanelId(id) && !!layout.diagramViews[id] || isTanPanelId(id) && !!layout.tanViews[id] || isScopedPanelId(id));
  const seen = new Set<PanelId>();
  const ids = new Set<string>();
  const panels = (value: unknown): PanelId[] => Array.isArray(value) ? value.map(id => id === "ida" ? "disassembler" : id).filter((id): id is PanelId => {
    if (!validPanel(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  }) : [];
  const readId = (value: unknown, fallback: string) => {
    const base = typeof value === "string" && value ? value : fallback;
    let id = base;
    let suffix = 2;
    while (ids.has(id)) id = `${base}-${suffix++}`;
    ids.add(id);
    return id;
  };
  const groups = (value: unknown, prefix: string): DockGroup[] => {
    if (!Array.isArray(value)) return [];
    const result: DockGroup[] = [];
    for (const item of value) {
      const group = { ...record(item) };
      if (group.active === "ida") group.active = "disassembler";
      const members = panels(group.panels);
      if (!members.length) continue;
      if (result.length === 2) result[1]!.panels.push(...members);
      else result.push({ id: readId(group.id, `${prefix}-${result.length + 1}`), panels: members, active: validPanel(group.active) && members.includes(group.active) ? group.active : members[0]! });
    }
    return result;
  };
  const left = record(raw.left), rail = record(raw.rail), right = record(raw.right), bottom = record(raw.bottom);
  layout.floatCoordinateVersion = raw.floatCoordinateVersion === 1 ? 1 : undefined;
  layout.left = { visible: bool(left.visible, true), width: clamp(number(left.width, SIDEBAR_LIMITS.initial), SIDEBAR_LIMITS.min, SIDEBAR_LIMITS.max), ratio: clamp(number(left.ratio, 0.46), 0.15, 0.85), panels: panels(left.panels) };
  const mode = rail.mode === "expanded" || rail.mode === "compact" ? rail.mode : "hidden";
  layout.rail = { mode, lastMode: mode !== "hidden" ? mode : rail.lastMode === "compact" ? "compact" : "expanded", width: clamp(number(rail.width, 320), 280, 480), panels: panels(rail.panels) };
  layout.right = { visible: bool(right.visible, false), size: Math.max(320, number(right.size, SIDE_PANEL_LIMITS.initial)), ratio: clamp(number(right.ratio, 0.5), 0.15, 0.85), groups: groups(right.groups, "right") };
  layout.bottom = { visible: bool(bottom.visible, true), expanded: bool(bottom.expanded, false), size: Math.max(BOTTOM_PANEL_LIMITS.min, number(bottom.size, BOTTOM_PANEL_LIMITS.initial)), ratio: clamp(number(bottom.ratio, 0.5), 0.15, 0.85), groups: groups(bottom.groups, "bottom") };
  layout.floats = [];
  if (Array.isArray(raw.floats)) for (const item of raw.floats) {
    const group = { ...record(item) };
      if (group.active === "ida") group.active = "disassembler";
    const members = panels(group.panels);
    if (members.length) layout.floats.push({ id: readId(group.id, "float"), panels: members, active: validPanel(group.active) && members.includes(group.active) ? group.active : members[0]!, rect: readRect(group.rect), minimized: bool(group.minimized, false), maximized: bool(group.maximized, false) });
  }
  // A tool may hold one instance per region. Keep the first one in a payload
  // that somehow ended up with a duplicate scoped id.
  const uniqueInstances = (list: PanelId[]): PanelId[] => {
    const bases = new Set<PanelId>();
    return list.filter(id => {
      const base = panelBaseId(id);
      if (!bases.has(base)) { bases.add(base); return true; }
      seen.delete(id);
      delete layout.cards[id];
      delete layout.hidden[id];
      return false;
    });
  };
  layout.left.panels = uniqueInstances(layout.left.panels);
  layout.rail.panels = uniqueInstances(layout.rail.panels);
  for (const group of [...layout.right.groups, ...layout.bottom.groups, ...layout.floats]) group.panels = uniqueInstances(group.panels);
  const migratedFullPanels = new Set<PanelId>();
  const migratedPreferences = new Map<PanelId, PanelId>();
  for (const [full, quick] of RAIL_CARDS) {
    const index = layout.rail.panels.indexOf(full);
    if (index < 0) continue;
    if (!seen.has(quick)) migratedPreferences.set(quick, full);
    if (layout.rail.panels.includes(quick)) layout.rail.panels.splice(index, 1);
    else {
      remove(layout, [quick]);
      layout.rail.panels[index] = quick;
    }
    seen.delete(full);
    seen.add(quick);
    migratedFullPanels.add(full);
  }
  // Introduce Context beside Environment once; an explicitly hidden/moved card stays put.
  if (!seen.has("context") && !("context" in record(raw.hidden))) {
    const environmentIndex = layout.rail.panels.indexOf("environment");
    if (environmentIndex >= 0) {
      layout.rail.panels.splice(environmentIndex + 1, 0, "context");
      seen.add("context");
    }
  }
  // Other omitted/new modules stay recoverable without opening new tools.
  const defaults = createDefaultLayout();
  const hidden = record(raw.hidden);
  layout.hidden = {};
  const scoped = new Set<ScopedPanelId>(scopedPanelIds(layout));
  for (const id of Object.keys(hidden)) if (isScopedPanelId(id)) scoped.add(id);
  for (const id of Object.keys(record(raw.cards))) if (isScopedPanelId(id)) scoped.add(id);
  for (const id of [...PANEL_IDS, ...scoped, ...Object.keys(layout.agentPanels) as AgentPanelId[], ...new Set([...Object.keys(record(raw.cards)), ...seen].filter(isConversationPanelId))]) {
    const base = panelBaseId(id);
    const cardId = migratedPreferences.get(id) ?? id;
    const card = record(record(raw.cards)[cardId] ?? (cardId === "disassembler" ? record(raw.cards).ida : undefined));
    layout.cards[id] = { collapsed: bool(card.collapsed, false), height: card.height === null ? null : typeof card.height === "number" && Number.isFinite(card.height) ? Math.max(base === "terminal" ? 240 : 80, card.height) : defaults.cards[base]?.height ?? null };
    if (seen.has(id)) continue;
    const old = record(hidden[id] ?? (id === "disassembler" ? hidden.ida : undefined));
    const fallback = locatePanel(defaults, id) ?? defaults.hidden[id] ?? { region: "right" as const };
    if (RAIL_CARDS.some(([full]) => full === id) && (migratedFullPanels.has(id) || old.region === "rail")) layout.hidden[id] = { region: "right", ...(layout.right.groups[0] ? { groupId: layout.right.groups[0].id } : {}) };
    else if (!["left", "rail", "right", "bottom", "float"].includes(String(old!.region))) layout.hidden[id] = fallback;
    else layout.hidden[id] = {
      region: old!.region as DockLocation["region"],
      ...(typeof old!.groupId === "string" ? { groupId: old!.groupId } : {}),
      ...(typeof old!.index === "number" && Number.isFinite(old!.index) ? { index: Math.max(0, Math.floor(old!.index)) } : {}),
      ...(old!.region === "float" && old.rect ? { rect: readRect(old.rect) } : {}),
    };
  }
  if (typeof raw.lastAgentPanel === "string" && isAgentPanelId(raw.lastAgentPanel) && layout.agentPanels[raw.lastAgentPanel]) layout.lastAgentPanel = raw.lastAgentPanel as AgentPanelId;
  for (const id of Object.keys(layout.browserPages) as BrowserPagePanelId[]) {
    const old = record(hidden[id]);
    const validHidden = !seen.has(id) && ["left", "rail", "right", "bottom", "float"].includes(String(old.region));
    if (!seen.has(id) && !validHidden) { delete layout.browserPages[id]; continue; }
    if (validHidden) {
      layout.hidden[id] = {
        region: old.region as DockLocation["region"],
        ...(typeof old.groupId === "string" ? { groupId: old.groupId } : {}),
        ...(typeof old.index === "number" && Number.isFinite(old.index) ? { index: Math.max(0, Math.floor(old.index)) } : {}),
        ...(old.region === "float" && old.rect ? { rect: readRect(old.rect) } : {}),
      };
    }
    const card = record(record(raw.cards)[id]);
    layout.cards[id] = { collapsed: bool(card.collapsed, false), height: typeof card.height === "number" && Number.isFinite(card.height) ? Math.max(80, card.height) : null };
  }
  if (typeof raw.lastBrowserPage === "string" && isBrowserPagePanelId(raw.lastBrowserPage) && layout.browserPages[raw.lastBrowserPage]) layout.lastBrowserPage = raw.lastBrowserPage;
  for (const id of Object.keys(layout.fileViews) as FilePanelId[]) {
    layout.cards[id] = { collapsed: false, height: null };
    if (!locatePanel(layout, id)) layout.hidden[id] = { region: "float", groupId: `float-${id}` };
  }
  for (const id of Object.keys(layout.tanViews) as TanPanelId[]) {
    layout.cards[id] = { collapsed: false, height: null };
    if (!locatePanel(layout, id)) layout.hidden[id] = { region: "float", groupId: `float-${id}` };
  }
  for (const id of Object.keys(layout.diagramViews) as DiagramPanelId[]) {
    layout.cards[id] = { collapsed: false, height: null };
    if (!locatePanel(layout, id)) layout.hidden[id] = { region: "float", groupId: `float-${id}` };
  }
  for (const [id, preference] of Object.entries(layout.cards)) {
    const share = record(record(raw.cards)[id]).leftShare;
    if (typeof share === "number" && Number.isFinite(share) && share > 0) preference.leftShare = share;
  }
  layout.left.panels.sort((a, b) => Number(layout.cards[a]!.collapsed) - Number(layout.cards[b]!.collapsed));
  layout.presetId = typeof raw.presetId === "string" && raw.presetId ? raw.presetId : "default";
  clean(layout);
  // Old configurations could keep an empty region open; the same rule applies here.
  settle(layout);
  return layout;
}

/** Effective viewport geometry only; never write its result back on window resize. */
export function clampFloat(rect: DockRect, bounds: Pick<DockRect, "width" | "height"> & Partial<Pick<DockRect, "x" | "y">>, minHeight = 200): DockRect {
  const x = number(bounds.x, 0), y = number(bounds.y, 0);
  const availableWidth = Math.max(0, number(bounds.width, 0)), availableHeight = Math.max(0, number(bounds.height, 0));
  const width = Math.min(availableWidth, Math.max(320, number(rect.width, 560)));
  const height = Math.min(availableHeight, Math.max(minHeight, number(rect.height, 400)));
  return { x: clamp(number(rect.x, x), x, x + availableWidth - width), y: clamp(number(rect.y, y), y, y + availableHeight - height), width, height };
}
