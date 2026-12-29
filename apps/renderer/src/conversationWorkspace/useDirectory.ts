import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PreviewDirectorySource } from "../preview/directoryPreview";
import { defaultPreviewSelection } from "../preview/fixtures";
import { getPreviewSidebarSettings, subscribePreviewSidebarSettings } from "../preview/sidebarSettingsPreview";
import { getAppSettings, subscribeAppSettings } from "../settings/appSettings";
import { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import type { DirectoryCatalog, TargetId } from "../sidebar/directory/types";
import { SidebarProjectList } from "../sidebar/expandMemory";
import { useExecutionTarget, useExecutionTargets } from "../workspaces/ExecutionTargets";
import type { ConversationWorkspaceStore } from "./store";

export type SidebarDirectory = ConversationDirectoryHub | PreviewDirectorySource;

export function useSidebarProjectList() {
  const { preview } = usePreviewMode();
  const { memory } = useExecutionTargets().scope(null, "app-shell");
  const key = preview ? "previewProjectList" : "projectList";
  let list = memory.get(key) as SidebarProjectList | undefined;
  if (!list) {
    list = new SidebarProjectList(!preview);
    if (preview) list.expand(defaultPreviewSelection().projectId);
    memory.set(key, list);
  }
  return list;
}

/** Only committed, visible workspace shells own subscriptions. Registry
 * identities change on inventory updates, but their subscriptions do not. */
export function useDirectoryOwner(enabled: boolean, workspace?: ConversationWorkspaceStore) {
  const { resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const registry = useExecutionTargets();
  const { connect } = useExecutionTarget();
  const layout = useSidebarProjectList();
  const inputs = useRef({ resolvedLanguage, marks, registry, connect });
  const retained = useRef(new Map<string, DirectoryCatalog>());
  useLayoutEffect(() => { inputs.current = { resolvedLanguage, marks, registry, connect }; });
  const [source, setSource] = useState<SidebarDirectory>();
  useLayoutEffect(() => {
    if (!enabled) return;
    const { registry, resolvedLanguage, marks } = inputs.current;
    const directory = preview ? new PreviewDirectorySource(resolvedLanguage, marks) : new ConversationDirectoryHub({
      targets: {
        getInventorySnapshot: registry.getInventorySnapshot,
        subscribeInventory: registry.subscribeInventory,
        listConnectedTargets: registry.listConnectedTargets,
        readyClient: target => inputs.current.registry.readyClient(target),
      },
      connect: id => inputs.current.connect(id), language: resolvedLanguage, retained: retained.current,
    });
    const read = preview ? getPreviewSidebarSettings : getAppSettings;
    const subscribe = preview ? subscribePreviewSidebarSettings : subscribeAppSettings;
    const syncRetention = () => directory.setCompletionRetention(read().completionRetention);
    syncRetention();
    const unsubscribe = subscribe(syncRetention);
    directory.bindLayout(layout);
    workspace?.attachDirectory(directory);
    setSource(directory);
    return () => {
      unsubscribe();
      workspace?.attachDirectory(undefined);
      directory.dispose();
    };
  }, [workspace, enabled, preview, layout]);
  useLayoutEffect(() => {
    if (source instanceof PreviewDirectorySource) source.setLanguage(resolvedLanguage, marks);
    else source?.setLanguage(resolvedLanguage);
  }, [source, resolvedLanguage, marks]);
  return source;
}

const none = () => undefined;
const inactive = () => none;

/** Only the selected document's catalog entry is part of the workbench.
 * Paging and changes to sibling rows stay in the directory. */
export function useDocumentCatalog(hub: ConversationDirectoryHub | undefined, targetId: TargetId,
  workspaceId: WorkspaceId | undefined, sessionId: SessionId | undefined, historyId: string | null) {
  const project = useSyncExternalStore(hub?.subscribe ?? inactive,
    () => workspaceId ? hub?.getProject(targetId, workspaceId) : undefined);
  const entry = useSyncExternalStore(project?.subscribeCatalog ?? inactive, () => {
    if (!project) return undefined;
    if (historyId) return project.getEntryByHistory(historyId) ?? project.getHistory(historyId);
    return sessionId && project.getEntry(sessionId);
  });
  const id = entry?.sessionId ?? sessionId;
  const title = useSyncExternalStore(project?.subscribe ?? inactive, () => id && project?.titleFor(id));
  return { project, entry, title };
}

/** The legacy single-document shell has no persistent workspace owner. */
export function useDocumentDirectory(workspace?: ConversationWorkspaceStore) {
  const legacy = useDirectoryOwner(!workspace);
  const shared = useSyncExternalStore(workspace?.subscribeDirectory ?? inactive, workspace?.getDirectory ?? none);
  return workspace ? shared : legacy;
}
