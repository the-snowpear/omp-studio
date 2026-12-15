import { shallowEqual } from "./equality";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { DeferredPanel } from "../DeferredPanel";
import { useI18n } from "../i18n";
import { localizePanelDefinition } from "../panels/registry";
import { DockStore } from "./store";
import { PanelHosts } from "./hosts";
import { DockMetersProvider } from "./panelMeters";
import { SurfaceProvider } from "./SurfaceContext";
import { locatePanel, panelInstanceIds, scopedPanelIds } from "./model";
import { isBrowserPagePanelId, isInstancePanelId, isScopedPanelId, panelBaseId, type DockLayout, type DockSnapshot, type FixedPanelId, type PanelDefinition, type PanelId, type PanelVisibility, type ScopedPanelId } from "./types";

export type AgentDockEntry = { agentId: string; name: string; model: string; status: string; tone: string; stale: boolean };
export type AgentDockCatalog = { scope: string; entries: readonly AgentDockEntry[]; open: (agentId: string) => void };
type DynamicPanelDefinitions = readonly PanelDefinition[];
type DefinitionFamily = "browserPages" | "fileViews" | "diagramViews" | "tanViews";
type DefinitionSetter = (definitions: DynamicPanelDefinitions) => void;
/** Site icons are data URLs; comparing them by value is cheap, serializing every update is not. */
function sameDynamicDefinitions(a: DynamicPanelDefinitions, b: DynamicPanelDefinitions): boolean {
  return a.length === b.length && a.every((left, index) => {
    const right = b[index]!;
    return left.id === right.id && left.title === right.title && left.detail === right.detail && left.compactLabel === right.compactLabel
      && left.glyph?.image === right.glyph?.image && left.glyph?.state === right.glyph?.state && left.glyph?.label === right.glyph?.label
      && !left.close === !right.close && left.close?.pending === right.close?.pending && left.close?.label === right.close?.label && left.close?.tip === right.close?.tip;
  });
}
export type DockEngine = { store: DockStore; hosts: PanelHosts; definitions: readonly PanelDefinition[]; conversationTitle?: string | undefined; railHiddenByDefault: boolean; newConversationRailOpened: boolean; setNewConversation: (active: boolean) => void; agentCatalog: AgentDockCatalog | null; setAgentCatalog: (catalog: AgentDockCatalog | null) => void; setFileViewDefinitions: DefinitionSetter; setBrowserPageDefinitions: DefinitionSetter; setDiagramViewDefinitions: DefinitionSetter; setTanViewDefinitions: DefinitionSetter };
/** Extra instances reuse the registered tool's chrome, never its content adapter. */
function scopedDefinition(id: ScopedPanelId, base: PanelDefinition): PanelDefinition {
  return {
    id,
    title: base.title,
    icon: base.icon,
    ...(base.menuTitle === undefined ? {} : { menuTitle: base.menuTitle }),
    ...(base.meter === undefined ? {} : { meter: base.meter }),
    ...(base.minHeight === undefined ? {} : { minHeight: base.minHeight }),
    ...(base.initialHeight === undefined ? {} : { initialHeight: base.initialHeight }),
    ...(base.detail === undefined ? {} : { detail: base.detail }),
    ...(base.compactLabel === undefined ? {} : { compactLabel: base.compactLabel }),
  };
}
const Context = createContext<DockEngine | null>(null);
export function DockEngineBridge({ engine, children }: { engine: DockEngine; children: ReactNode }) {
  return <Context.Provider value={engine}>{children}</Context.Provider>;
}
function useStoreSelector<T>(store: DockStore, selector: (state: DockSnapshot) => T, isEqual: (a: T, b: T) => boolean) {
  const read = useMemo(() => {
    let previous: DockSnapshot | undefined;
    let value: T;
    return () => {
      const state = store.getSnapshot();
      if (previous !== state) {
        const selected = selector(state);
        if (!previous || !isEqual(value, selected)) value = selected;
        previous = state;
      }
      return value;
    };
  }, [store, selector, isEqual]);
  return useSyncExternalStore(store.subscribe, read);
}

export function useDockSelector<T>(selector: (state: DockSnapshot) => T, isEqual: (a: T, b: T) => boolean = Object.is): T {
  return useStoreSelector(useDockEngine().store, selector, isEqual);
}

function registrations({ layout, scope, preview }: DockSnapshot) {
  return { scope, preview, agentPanels: layout.agentPanels, browserPages: layout.browserPages,
    fileViews: layout.fileViews, diagramViews: layout.diagramViews, tanViews: layout.tanViews, scoped: scopedPanelIds(layout) };
}

function sameRegistrations(a: ReturnType<typeof registrations>, b: ReturnType<typeof registrations>) {
  return a.scope === b.scope && a.preview === b.preview && a.agentPanels === b.agentPanels &&
    a.browserPages === b.browserPages && a.fileViews === b.fileViews && a.diagramViews === b.diagramViews && a.tanViews === b.tanViews &&
    shallowEqual(a.scoped, b.scoped);
}

export function DockProvider({ children, definitions, store, ownerId, conversationTitle }: { children: ReactNode; definitions: readonly PanelDefinition[]; store?: DockStore; ownerId?: string; conversationTitle?: string }) {
  const { resolvedLanguage } = useI18n();
  const [engine] = useState(() => ({ store: store ?? new DockStore(), hosts: new PanelHosts() }));
  useLayoutEffect(() => { engine.store.setLocale(resolvedLanguage === "zh"); }, [engine.store, resolvedLanguage]);
  const snapshot = useStoreSelector(engine.store, registrations, sameRegistrations);
  const currentScopeKey = JSON.stringify([snapshot.scope.target, snapshot.scope.project, snapshot.scope.session, snapshot.preview]);
  const [newConversation, setNewConversationState] = useState(false);
  const [railOpenedScope, setRailOpenedScope] = useState<string | null>(null);
  const setNewConversation = useCallback((active: boolean) => {
    setNewConversationState(active);
    if (!active) setRailOpenedScope(null);
  }, []);
  useLayoutEffect(() => {
    engine.store.onRailReveal = () => {
      const latest = engine.store.getSnapshot();
      setRailOpenedScope(JSON.stringify([latest.scope.target, latest.scope.project, latest.scope.session, latest.preview]));
    };
    return () => { engine.store.onRailReveal = undefined; };
  }, [engine.store]);
  const newConversationRailOpened = railOpenedScope === currentScopeKey;
  const railHiddenByDefault = newConversation && !newConversationRailOpened;
  const [agentCatalog, setCatalog] = useState<AgentDockCatalog | null>(null);
  const setAgentCatalog = useCallback((next: AgentDockCatalog | null) => setCatalog(previous =>
    previous?.open === next?.open && JSON.stringify([previous?.scope, previous?.entries]) === JSON.stringify([next?.scope, next?.entries]) ? previous : next), []);
  const [dynamicDefinitions, setDynamicDefinitions] = useState<Record<DefinitionFamily, DynamicPanelDefinitions>>({ browserPages: [], fileViews: [], diagramViews: [], tanViews: [] });
  const definitionSetters = useMemo(() => {
    // Definitions carry close callbacks; only visible changes replace them, not every content render.
    const register = (family: DefinitionFamily, next: DynamicPanelDefinitions) => setDynamicDefinitions(previous =>
      sameDynamicDefinitions(previous[family], next) ? previous : { ...previous, [family]: next });
    return {
      setFileViewDefinitions: (next: DynamicPanelDefinitions) => register("fileViews", next),
      setDiagramViewDefinitions: (next: DynamicPanelDefinitions) => register("diagramViews", next),
      setTanViewDefinitions: (next: DynamicPanelDefinitions) => register("tanViews", next),
      setBrowserPageDefinitions: (next: DynamicPanelDefinitions) => register("browserPages", next),
    };
  }, []);
  const allDefinitions = useMemo(() => {
    const zh = resolvedLanguage === "zh";
    const bases = definitions.map(definition => localizePanelDefinition(definition, zh));
    return [...bases, ...snapshot.scoped.flatMap((id): PanelDefinition[] => {
      const base = bases.find(definition => definition.id === panelBaseId(id));
      return base ? [scopedDefinition(id, base)] : [];
    }), ...Object.entries(snapshot.agentPanels).map(([id, descriptor]) => {
      const entry = descriptor.scope === agentCatalog?.scope ? agentCatalog.entries.find(item => item.agentId === descriptor.target.agentId) : undefined;
      const duplicates = entry && (agentCatalog?.entries.filter(item => item.name === entry.name).length ?? 0) > 1;
      const title = `${entry?.name ?? descriptor.target.displayName ?? descriptor.target.agentId}${duplicates ? ` · ${descriptor.target.agentId.slice(-5)}` : ""}`;
      return { id: id as PanelId, title, icon: "message" as const, agentId: descriptor.target.agentId, initialHeight: 480, ...(entry ? { status: entry.tone, stale: entry.stale } : {}),
        compactLabel: (entry?.name ?? descriptor.target.displayName ?? descriptor.target.agentId).slice(0, 2), detail: entry ? `${title}\n${entry.status}\n${entry.model}` : descriptor.target.resolvedModel ? `${title}\n${resolvedLanguage === "zh" ? "最近记录模型" : "Last recorded model"}: ${descriptor.target.resolvedModel}` : title };
    }), ...Object.entries(snapshot.browserPages).map(([id, descriptor]): PanelDefinition => dynamicDefinitions.browserPages.find(definition => definition.id === id)
      ?? { id: id as PanelId, title: descriptor.title || "Browser", icon: "globe", initialHeight: 320, minHeight: 180, compactLabel: (descriptor.title || "Browser").slice(0, 2) }), ...Object.entries(snapshot.fileViews).map(([id, descriptor]): PanelDefinition => dynamicDefinitions.fileViews.find(definition => definition.id === id) ?? { id: id as PanelId, title: descriptor.title, icon: "file" }),
      ...Object.keys(snapshot.diagramViews).map((id): PanelDefinition => dynamicDefinitions.diagramViews.find(definition => definition.id === id) ?? { id: id as PanelId, title: zh ? "Mermaid 图表" : "Mermaid diagram", icon: "chart" }),
      ...Object.entries(snapshot.tanViews).map(([id, descriptor]): PanelDefinition => dynamicDefinitions.tanViews.find(definition => definition.id === id) ?? { id: id as PanelId, title: descriptor.name ?? "/tan", icon: "sparkles", initialHeight: 520, minHeight: 240 })];
  }, [definitions, snapshot, agentCatalog, resolvedLanguage, dynamicDefinitions]);
  const value = useMemo(() => ({ ...engine, definitions: allDefinitions, conversationTitle, railHiddenByDefault, newConversationRailOpened, setNewConversation, agentCatalog, setAgentCatalog, ...definitionSetters }), [engine, allDefinitions, conversationTitle, railHiddenByDefault, newConversationRailOpened, setNewConversation, agentCatalog, setAgentCatalog, definitionSetters]);
  const layer = useRef<HTMLDivElement>(null);
  const localLayer = useRef<HTMLDivElement>(null);
  const hasLocalLayer = !!ownerId;
  useLayoutEffect(() => { const detach = engine.hosts.attach(layer.current!); return () => { engine.store.flush(); detach(); }; }, [engine]);
  useLayoutEffect(() => { if (hasLocalLayer && localLayer.current) return engine.hosts.attachLocalLayer(localLayer.current); }, [engine, hasLocalLayer]);
  const hostLayer = <div className="dock-host-layer" data-conversation-owner={ownerId} ref={layer} />;
  return <Context.Provider value={value}><DockMetersProvider>{children}{definitions.filter(definition => definition.render).map(definition => <DockPanel key={definition.id} id={definition.id}>{definition.render!}</DockPanel>)}{ownerId ? <>{createPortal(hostLayer, document.body)}<div className="dock-host-layer" data-conversation-owner={ownerId} ref={localLayer} /></> : hostLayer}</DockMetersProvider></Context.Provider>;
}
export function useDockEngine() {
  const value = useContext(Context);
  if (!value) throw new Error("DockProvider is required");
  return value;
}
/** Minimized windows and inactive tabs are still open and retain their document. */
export function usePanelOpened(id: PanelId): boolean {
  const { store } = useDockEngine();
  return useSyncExternalStore(store.subscribe, () => !!locatePanel(store.getSnapshot().layout, id));
}
const noSubscribe = () => () => {};
const noSnapshot = () => null;
export function useOptionalDock() {
  const engine = useContext(Context);
  const snapshot = useSyncExternalStore(engine?.store.subscribe ?? noSubscribe, engine?.store.getSnapshot ?? noSnapshot);
  return engine && snapshot ? { ...engine, ...snapshot } : null;
}
export function useDock() {
  const engine = useDockEngine();
  const snapshot = useSyncExternalStore(engine.store.subscribe, engine.store.getSnapshot);
  return { ...engine, ...snapshot };
}
/** Business content only needs Agent membership, not every drag-resize frame. */
export function useAgentDockLayout(): DockLayout {
  const { store } = useDockEngine();
  const cache = useRef<{ key: string; layout: DockLayout } | undefined>(undefined);
  const snapshot = useCallback(() => {
    const layout = store.getSnapshot().layout;
    const ids = Object.keys(layout.agentPanels) as PanelId[];
    const key = JSON.stringify([layout.agentPanels, layout.lastAgentPanel, ids.map(id => [!!locatePanel(layout, id), layout.floats.some(group => group.pin && group.panels.includes(id))])]);
    if (cache.current?.key !== key) cache.current = { key, layout };
    return cache.current.layout;
  }, [store]);
  return useSyncExternalStore(store.subscribe, snapshot);
}
/** Page tabs are business content too: membership changes only, never resize frames. */
export function useBrowserPagesLayout(): Pick<DockLayout, "browserPages" | "lastBrowserPage" | "floats"> & { placed: ReadonlySet<PanelId> } {
  const { store } = useDockEngine();
  const cache = useRef<{ key: string; value: Pick<DockLayout, "browserPages" | "lastBrowserPage" | "floats"> & { placed: ReadonlySet<PanelId> } } | undefined>(undefined);
  const snapshot = useCallback(() => {
    const layout = store.getSnapshot().layout;
    const ids = Object.keys(layout.browserPages) as PanelId[];
    const placed = ids.filter(id => locatePanel(layout, id));
    const pinned = layout.floats.filter(group => group.pin && group.panels.some(isBrowserPagePanelId)).map(group => [group.id, group.panels]);
    const key = JSON.stringify([layout.browserPages, layout.lastBrowserPage, placed, pinned]);
    if (cache.current?.key !== key) cache.current = { key, value: { browserPages: layout.browserPages, ...(layout.lastBrowserPage ? { lastBrowserPage: layout.lastBrowserPage } : {}), floats: layout.floats, placed: new Set(placed) } };
    return cache.current.value;
  }, [store]);
  return useSyncExternalStore(store.subscribe, snapshot);
}
export function DockPanel({ id, children }: { id: PanelId; children: ReactNode | ((visibility: PanelVisibility) => ReactNode) }) {
  const { hosts, store } = useDockEngine();
  const host = hosts.get(id);
  const visibility = useSyncExternalStore(host.subscribe, host.snapshot);
  const surface = useSyncExternalStore(host.subscribe, host.surfaceSnapshot);
  useLayoutEffect(() => () => { if ((isInstancePanelId(id) || isScopedPanelId(id)) && !store.isPinned(id)) hosts.release(id, host.element); }, [hosts, host.element, id, store]);
  const mounted = useRef(false);
  if (visibility.visible) mounted.current = true;
  return mounted.current ? createPortal(<SurfaceProvider document={surface}><DeferredPanel>{typeof children === "function" ? children(visibility) : children}</DeferredPanel></SurfaceProvider>, host.element, id) : null;
}
/** Left sections share a single heading with their business actions. */
export function DockToolbar({ id, children }: { id: PanelId; children: ReactNode }) {
  const { hosts } = useDockEngine();
  const host = hosts.get(id);
  const target = useSyncExternalStore(host.subscribe, host.toolbarSnapshot);
  return target ? createPortal(children, target) : children;
}
export function DockSlot({ id, height, className = "" }: { id: PanelId; height?: number; className?: string }) {
  const { hosts, definitions } = useDockEngine();
  const content = definitions.find(definition => definition.id === id)?.content;
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => content ? content.attach(ref.current!, false) : hosts.slot(id, ref.current!), [hosts, id, content]);
  return <div className={`dock-slot ${className}`} data-dock-slot={id} data-dock-base={panelBaseId(id)} ref={ref} onPointerDownCapture={content?.activate} onFocusCapture={content?.activate} style={height === undefined ? undefined : { height }} />;
}
/** Mounts one body per instance of a repeatable tool (canonical id plus `base@n`). */
export function usePanelInstances(base: FixedPanelId): PanelId[] {
  const { store } = useDockEngine();
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return panelInstanceIds(snapshot.layout, base);
}
