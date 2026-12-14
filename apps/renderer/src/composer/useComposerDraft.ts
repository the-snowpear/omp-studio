import { useCallback, useLayoutEffect } from "react";
import { useOwnerRef } from "../conversationWorkspace/SessionSurface";
import { snapshotIsEmpty } from "./serialize";
import type { ComposerSnapshot } from "./types";

const DRAFT_PUBLISH_MS = 140;
const standalone = {};
const isBlank = (draft: ComposerSnapshot) => !draft.text && !draft.images.length && !draft.doc.nodes.length;

/** Only empty/content, image and capsule boundaries need an immediate render. */
function draftStatus(snapshot: ComposerSnapshot): number {
  return (snapshotIsEmpty(snapshot) ? 1 : 0)
    | (snapshot.images.length > 0 ? 2 : 0)
    | (snapshot.doc.nodes.some(node => node.type === "chip") ? 4 : 0);
}

/** Exact live draft, with a trailing render publication while typing. */
export function useComposerDraft(
  initial: ComposerSnapshot,
  onPublish: (snapshot: ComposerSnapshot) => void,
  onDeferredPublish = onPublish,
  scope: object = standalone,
) {
  const draftLive = useOwnerRef(scope, initial);
  const publishedStatus = useOwnerRef<number | undefined>(scope, undefined);
  if (publishedStatus.current === undefined) publishedStatus.current = draftStatus(initial);
  const publishTo = useOwnerRef(scope, { immediate: onPublish, deferred: onDeferredPublish });
  publishTo.current = { immediate: onPublish, deferred: onDeferredPublish };
  const timer = useOwnerRef(scope, 0);

  const cancel = useCallback(() => {
    if (timer.current === 0) return;
    window.clearTimeout(timer.current);
    timer.current = 0;
  }, [timer]);

  const publishDraft = useCallback((next: ComposerSnapshot, immediate = false) => {
    const previous = draftLive.current;
    draftLive.current = next;
    // Rebinding an already blank editor is not typing. Don't schedule a
    // trailing synchronous workbench render in the middle of its transition.
    if (!immediate && !timer.current && isBlank(previous) && isBlank(next)) return;
    cancel();
    const status = draftStatus(next);
    if (immediate || status !== publishedStatus.current) {
      publishedStatus.current = status;
      publishTo.current.immediate(next);
      return;
    }
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      publishedStatus.current = status;
      publishTo.current.deferred(draftLive.current);
    }, DRAFT_PUBLISH_MS);
  }, [cancel, draftLive, publishedStatus, publishTo, timer]);

  const commitDraft = useCallback((next: ComposerSnapshot) => publishDraft(next, true), [publishDraft]);
  useLayoutEffect(() => cancel, [cancel]);

  return { draftLive, publishDraft, commitDraft };
}
