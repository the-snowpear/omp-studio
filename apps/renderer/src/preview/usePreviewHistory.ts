import { useMemo, useSyncExternalStore } from "react";
import { getPreviewConversationTree } from "./conversationFixtures";
import { defaultPreviewSelection, getPreviewHistory } from "./fixtures";

const noSubscription = () => () => {};
const noLeaf = () => null;

/** The transcript owns the selection, including inline navigation and history jumps. */
export function usePreviewPath(preview: boolean, zh: boolean) {
  const tree = useMemo(() => preview ? getPreviewConversationTree(defaultPreviewSelection().threadId, zh) : undefined, [preview, zh]);
  const leaf = useSyncExternalStore(tree?.subscribe ?? noSubscription, tree?.currentLeaf ?? noLeaf);
  return { tree, leaf };
}

export function usePreviewHistory(preview: boolean, zh: boolean) {
  const { tree, leaf } = usePreviewPath(preview, zh);
  return useMemo(() => !tree ? [] : getPreviewHistory(zh).map(row => {
    if (row.threadId !== tree.id || !row.branches?.some(branch => branch.leafId === leaf)) return row;
    return { ...row, branches: row.branches.map(branch => ({ ...branch, isActive: branch.leafId === leaf })) };
  }), [tree, zh, leaf]);
}
