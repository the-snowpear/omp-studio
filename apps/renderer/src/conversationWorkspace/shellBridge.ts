import { useLayoutEffect, useRef, type ComponentProps } from "react";
import type { SessionReferencesProvider } from "../composer/SessionReferences";
import type { DockEngine } from "../dock/DockContext";
import type { PanelMeters } from "../dock/panelMeters";
import type { AppNavRail } from "../NavRail";
import type { AppSidebar } from "../sidebar/AppSidebar";
import type { Titlebar } from "../workbench/Titlebar";
import type { Route, ShellChrome } from "../workbench/types";
import type { useConversationView } from "./Context";

export type WorkbenchShellBinding = {
  documentId: string;
  viewContext: NonNullable<ReturnType<typeof useConversationView>>;
  dockEngine: DockEngine;
  dockMeters: PanelMeters;
  executionTargetId: string | null;
  onSelectTarget: (targetId: string | null) => Promise<void>;
  theme: ShellChrome["theme"];
  route: Route;
  titlebar: ComponentProps<typeof Titlebar>;
  nav: ComponentProps<typeof AppNavRail>;
  // The persistent shell supplies the directory independently of document publications.
  sidebar: Omit<ComponentProps<typeof AppSidebar>, "directory">;
  sessionReferences: Omit<ComponentProps<typeof SessionReferencesProvider>, "children">;
};

export type WorkbenchShellRegion = "background" | "title" | "navigation" | "sidebar";
type DocumentRegion = "title" | "sidebar";
function shallowEqual(left: object, right: object): boolean {
  const first = left as Record<string, unknown>, second = right as Record<string, unknown>;
  const keys = Object.keys(first);
  return keys.length === Object.keys(second).length && keys.every(key => Object.is(first[key], second[key]));
}

/** Stable event props call the latest committed handler, without making every
 * unrelated local state update a chrome publication. Data remains immutable. */
export function useShellProps<T extends object>(props: T): T {
  const committed = useRef(props);
  const handlers = useRef(new Map<keyof T, (...args: unknown[]) => unknown>());
  const previous = useRef<T>(props);
  useLayoutEffect(() => { committed.current = props; }, [props]);
  const next = { ...props };
  for (const key of Object.keys(props) as (keyof T)[]) {
    if (typeof props[key] !== "function") continue;
    let handler = handlers.current.get(key);
    if (!handler) {
      handler = (...args) => (committed.current[key] as (...values: unknown[]) => unknown)(...args);
      handlers.current.set(key, handler);
    }
    next[key] = handler as T[keyof T];
  }
  if (!shallowEqual(previous.current, next)) previous.current = next;
  return previous.current;
}

function sameRegion(previous: WorkbenchShellBinding, next: WorkbenchShellBinding, region: DocumentRegion): boolean {
  if (previous.documentId !== next.documentId || !shallowEqual(previous.viewContext.header, next.viewContext.header)
    || !shallowEqual({ ...previous.viewContext, header: next.viewContext.header }, next.viewContext)
    || previous.dockEngine !== next.dockEngine || previous.dockMeters !== next.dockMeters
    || previous.executionTargetId !== next.executionTargetId || previous.onSelectTarget !== next.onSelectTarget
    || !shallowEqual(previous.sessionReferences, next.sessionReferences)) return false;
  const prop = region === "title" ? "titlebar" : "sidebar";
  return shallowEqual(previous[prop], next[prop]);
}

/** Each workspace owns one binding; document changes update the existing chrome. */
export class WorkbenchShellBridge {
  private snapshot: WorkbenchShellBinding | null = null;
  private listeners = new Set<() => void>();
  private regions: Record<DocumentRegion, WorkbenchShellBinding | null> = { title: null, sidebar: null };
  private nav: WorkbenchShellBinding["nav"] | null = null;
  private background: Pick<WorkbenchShellBinding, "route" | "theme"> | null = null;
  getNavigation = () => this.nav;
  getBackground = () => this.background;
  getOwner = () => this.snapshot?.documentId;
  getSnapshot = () => this.snapshot;
  getRegionSnapshot = (region: DocumentRegion) => this.regions[region];
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  publish(binding: WorkbenchShellBinding | null) {
    let changed = this.snapshot?.documentId !== binding?.documentId;
    const nav = binding?.nav ?? null;
    if (this.nav !== nav && !(this.nav && nav && shallowEqual(this.nav, nav))) {
      this.nav = nav;
      changed = true;
    }
    if (this.background?.route !== binding?.route || this.background?.theme !== binding?.theme) {
      this.background = binding && { route: binding.route, theme: binding.theme };
      changed = true;
    }
    for (const region of ["title", "sidebar"] as const) {
      const previous = this.regions[region];
      if (previous === binding || (previous && binding && sameRegion(previous, binding, region))) continue;
      this.regions[region] = binding;
      changed = true;
    }
    this.snapshot = binding;
    if (changed) for (const listener of this.listeners) listener();
  }
  release(documentId: string) {
    const previous = this.snapshot;
    // The successor publishes in this commit's layout effects, before this cleanup runs.
    queueMicrotask(() => {
      if (previous?.documentId === documentId && this.snapshot === previous) this.publish(null);
    });
  }
}
