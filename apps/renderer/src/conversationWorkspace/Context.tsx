import { createContext, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SurfaceProvider, useSurfaceDocument, surfaceWindow } from "../dock/SurfaceContext";
import type { ConversationDocument, ConversationView } from "./model";
import type { ConversationWorkspaceStore } from "./store";

export type SharedRegion = "title" | "navigation" | "sidebar" | "conversationTitle" | "right" | "bottom" | "bottomReveal" | "page" | "background";
export type WorkspaceContextValue = {
  store: ConversationWorkspaceStore;
  slots: Partial<Record<SharedRegion, HTMLElement>>;
  snapLayer: HTMLElement | null;
  /** The row holding the conversation tabs and the shared title; the top bar takes its size tier from this width. */
  titleRow: HTMLElement | null;
  /** The focus window ID of a layered canvas view currently covering the canvas, if any. */
  canvasCoverWindowId?: string | null;
};
export const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);
export const ShellReadinessContext = createContext(true);
export const ConversationViewContext = createContext<{
  store: ConversationWorkspaceStore;
  document: ConversationDocument;
  view: ConversationView | undefined;
  active: boolean;
  visible: boolean;
  root: HTMLElement;
  surface: Document;
  header: { title: HTMLElement; actions: HTMLElement };
  /** Logical owner can advance within one document when its known workspace changes. */
  ownerKey?: string;
  memoryKey?: string;
} | null>(null);
export const useConversationView = () => useContext(ConversationViewContext);
export const useConversationWorkspace = () => useContext(WorkspaceContext);
const noSubscribe = () => () => {};
export function useConversationLayoutLocked(workspace: ConversationWorkspaceStore, documentId?: string) {
  const store = documentId ? workspace.hosts.existing(documentId)?.tools?.store : undefined;
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, () => store?.getSnapshot().preferences.locked ?? false);
}
/** Window tabs replace the minimized capsules when the canvas is empty or layered. */
export function useWindowTabs() {
  const view = useConversationView(), workspace = useConversationWorkspace();
  const store = view?.store ?? workspace?.store;
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, () => store?.showsWindowTabs() ?? false);
}

/** One visible slot; the source component and its tool portals stay mounted. */
export function SharedSurface({ region, children }: { region: SharedRegion; children: ReactNode }) {
  const workspace = useConversationWorkspace(), view = useConversationView();
  const ready = useContext(ShellReadinessContext);
  const host = useMemo(() => {
    const node = document.createElement("div");
    node.className = `cw-shared-content cw-shared-${region}`;
    return node;
  }, [region]);
  const owner = view?.document.id;
  useLayoutEffect(() => { if (owner !== undefined) host.dataset.conversationOwner = owner; }, [host, owner]);
  useLayoutEffect(() => {
    host.inert = !ready && ["conversationTitle", "right", "bottom"].includes(region);
    host.setAttribute("aria-busy", String(!ready));
  }, [host, ready, region]);
  const slot = workspace?.slots[region];
  const workbenchRegion = ["sidebar", "conversationTitle", "right", "bottom", "bottomReveal"].includes(region);
  const presented = view?.active && !(workbenchRegion && view.document.page);
  const store = view?.store;
  useLayoutEffect(() => {
    if (presented && slot) {
      slot.append(host);
      const scroller = region === "sidebar" ? host.querySelector<HTMLElement>("#projectList") : null;
      if (scroller && store) scroller.scrollTop = store.sidebarScrollTop;
    } else host.remove();
    return () => host.remove();
  }, [host, slot, presented, region, store]);
  if (!workspace) return children;
  return createPortal(<SurfaceProvider document={document}>{children}</SurfaceProvider>, host);
}

export function ConversationTitleSurface({ children }: { children: ReactNode }) {
  return <SharedSurface region="conversationTitle">{children}</SharedSurface>;
}

export function ConversationChromeSurface({ title, actions }: { title: ReactNode; actions: ReactNode }) {
  const view = useConversationView();
  if (!view) return null;
  return <>{createPortal(<SurfaceProvider document={view.surface}>{title}</SurfaceProvider>, view.header.title)}{createPortal(<SurfaceProvider document={view.surface}>{actions}</SurfaceProvider>, view.header.actions)}</>;
}

type WindowRegistration = {
  type: string;
  listener: EventListenerOrEventListenerObject;
  options: boolean | AddEventListenerOptions | undefined;
  wrapped: EventListener;
  targets: Window[];
};

const capture = (options?: boolean | EventListenerOptions) => typeof options === "boolean" ? options : !!options?.capture;

function detach({ type, targets, wrapped, options }: WindowRegistration) {
  for (const target of targets) target.removeEventListener(type, wrapped, options);
}

/** Existing shell hooks use a document-local selector and window-local events. */
export function useConversationDom() {
  const surface = useSurfaceDocument(), view = useConversationView();
  const latest = useRef({ surface, view }); latest.current = { surface, view };
  const registrations = useRef<WindowRegistration[]>([]);
  const eventTargets = (type: string): Window[] => {
    const { surface, view } = latest.current;
    return type === "keydown" || type.startsWith("omp") ? [...new Set([surfaceWindow(surface), window, ...(view ? [surfaceWindow(view.surface)] : [])])] : [surfaceWindow(surface)];
  };
  const scoped = useMemo(() => {
    // A reading column shares one callback across resize and typography events.
    // Match the same identity as EventTarget, including the capture phase.
    const indexOf = (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) =>
      registrations.current.findIndex(item => item.listener === listener && item.type === type && capture(item.options) === capture(options));
    const scopedDocument = new Proxy(document, {
      get(_target, property) {
        const { surface, view } = latest.current;
        const roots = () => view ? [view.root, ...new Set([...surface.querySelectorAll<HTMLElement>(`[data-conversation-owner="${view.document.id}"]`), ...document.querySelectorAll<HTMLElement>(`[data-conversation-owner="${view.document.id}"]`)])] : [];
        if (view && property === "getElementById") return (id: string) => roots().map(root => root.querySelector(`#${id}`)).find(Boolean) ?? null;
        if (view && property === "querySelector") return (selector: string) => roots().map(root => root.querySelector(selector)).find(Boolean) ?? null;
        if (view && property === "querySelectorAll") return (selector: string) => [...new Set(roots().flatMap(root => [...root.querySelectorAll(selector)]))];
        const value = Reflect.get(surface, property, surface);
        return typeof value === "function" ? value.bind(surface) : value;
      },
    });
    const scopedWindow = new Proxy(window, {
      get(_target, property) {
        const target = surfaceWindow(latest.current.surface);
        if (property === "document") return scopedDocument;
        if (property === "addEventListener") return (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
          if (indexOf(type, listener, options) >= 0) return;
          const wrapped: EventListener = event => {
            const current = latest.current.view;
            if (current && (type === "keydown" || type.startsWith("omp"))) {
              const owner = (event as CustomEvent<{ documentId?: string }>).detail?.documentId;
              if (owner ? owner !== current.document.id : !current.active) return;
            }
            if (typeof listener === "function") listener(event); else listener.handleEvent(event);
          };
          const targets = eventTargets(type);
          registrations.current.push({ type, listener, options, wrapped, targets });
          for (const target of targets) target.addEventListener(type, wrapped, options);
        };
        if (property === "removeEventListener") return (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
          const index = indexOf(type, listener, options);
          if (index >= 0) detach(registrations.current.splice(index, 1)[0]!);
        };
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { document: scopedDocument, window: scopedWindow as Window & typeof globalThis };
  }, []);
  useLayoutEffect(() => {
    for (const registration of registrations.current) {
      const targets = eventTargets(registration.type);
      for (const target of registration.targets) if (!targets.includes(target)) target.removeEventListener(registration.type, registration.wrapped, registration.options);
      for (const target of targets) if (!registration.targets.includes(target)) target.addEventListener(registration.type, registration.wrapped, registration.options);
      registration.targets = targets;
    }
  }, [surface, view?.surface]);
  useLayoutEffect(() => () => {
    registrations.current.forEach(detach);
    registrations.current.length = 0;
  }, []);
  return scoped;
}
