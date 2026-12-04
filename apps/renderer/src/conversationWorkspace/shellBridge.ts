import type { ComponentProps } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { SessionReferencesProvider } from "../composer/SessionReferences";
import type { DockEngine } from "../dock/DockContext";
import type { PanelMeters } from "../dock/panelMeters";
import type { AppNavRail } from "../NavRail";
import type { AppSidebar } from "../sidebar/AppSidebar";
import type { Titlebar } from "../workbench/Titlebar";
import type { Route, ShellChrome, ViewState } from "../workbench/types";
import type { useConversationView } from "./Context";

export type WorkbenchShellBinding = {
  documentId: string;
  viewContext: NonNullable<ReturnType<typeof useConversationView>>;
  dockEngine: DockEngine;
  dockMeters: PanelMeters;
  executionTargetId: string | null;
  onSelectTarget: (targetId: string | null) => Promise<void>;
  client: StudioClient;
  state: ViewState;
  chrome: ShellChrome;
  theme: ShellChrome["theme"];
  route: Route;
  titlebar: ComponentProps<typeof Titlebar>;
  nav: ComponentProps<typeof AppNavRail>;
  sidebar: ComponentProps<typeof AppSidebar>;
  sessionReferences: Omit<ComponentProps<typeof SessionReferencesProvider>, "children">;
};

/** Each workspace owns one binding; document changes update the existing chrome. */
export class WorkbenchShellBridge {
  private snapshot: WorkbenchShellBinding | null = null;
  private listeners = new Set<() => void>();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  publish(binding: WorkbenchShellBinding | null) {
    this.snapshot = binding;
    for (const listener of this.listeners) listener();
  }
  release(documentId: string) {
    const previous = this.snapshot;
    // The successor publishes in this commit's layout effects, before this cleanup runs.
    queueMicrotask(() => {
      if (previous?.documentId === documentId && this.snapshot === previous) this.publish(null);
    });
  }
}
