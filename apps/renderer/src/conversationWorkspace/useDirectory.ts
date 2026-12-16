import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PreviewDirectorySource } from "../preview/directoryPreview";
import { defaultPreviewSelection } from "../preview/fixtures";
import { ConversationDirectoryHub } from "../sidebar/directory/directoryHub";
import type { DirectoryCatalog } from "../sidebar/directory/types";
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
    directory.bindLayout(layout);
    workspace?.attachDirectory(directory);
    setSource(directory);
    return () => {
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

/** The legacy single-document shell has no persistent workspace owner. */
export function useDocumentDirectory(workspace?: ConversationWorkspaceStore) {
  const legacy = useDirectoryOwner(!workspace);
  const shared = useSyncExternalStore(workspace?.subscribeDirectory ?? inactive, workspace?.getDirectory ?? none);
  return workspace ? shared : legacy;
}
