import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { ConversationSnapshot } from "./conversationEngine";
import { timelineRowKey } from "./conversationViewModel";
import { captureAnchor, type ScrollAnchor } from "./useConversationScroll";
import { observeScrollIntent } from "./conversationReflow";
import { revealConversationTarget } from "./conversationReveal";

/** Only scalar anchors survive a released view, never transcript rows or DOM. */
export type ConversationReadingMemory = {
  reading?: { anchor: ScrollAnchor | null; following: boolean; rows: number; conversationSessionId?: string };
};

export function readingAnchor(reading: ConversationReadingMemory["reading"], sessionId: string | undefined) {
  return reading && !reading.following && (!reading.conversationSessionId || reading.conversationSessionId === sessionId)
    ? reading.anchor : null;
}

export function useConversationReading({ memory, visible, snapshot, scrollerRef, follow, detachFromLatest, loadOlder, beforeDetach }: {
  memory: ConversationReadingMemory | undefined;
  visible: boolean;
  snapshot: Pick<ConversationSnapshot, "state" | "rows" | "loadingOlder">;
  scrollerRef: RefObject<HTMLElement | null>;
  follow: boolean;
  detachFromLatest(): void;
  loadOlder(): void;
  beforeDetach?: ((save: () => void) => () => void) | undefined;
}) {
  const pending = useRef(memory?.reading);
  const restored = useRef(false);
  const previousCount = useRef(-1);
  const lifetime = useRef(0);
  const restoration = useRef<{ promise: Promise<void>; finish: () => void; done: boolean } | undefined>(undefined);
  const current = useRef({ snapshot, follow });
  const captured = useRef(false);
  useLayoutEffect(() => { current.current = { snapshot, follow }; }, [snapshot, follow]);
  const save = useCallback(() => {
    const scroller = scrollerRef.current, value = current.current;
    // Portal removal zeroes geometry before React's child cleanup can run.
    // The host calls this while connected; later cleanup must not overwrite it.
    if (!memory || !restored.current || restoration.current?.done === false || !value.snapshot.rows.length || !scroller?.isConnected) return;
    // A following reader has no pixel offset to restore. Avoid forcing layout on that path.
    if (!value.follow && !scroller.scrollHeight) return;
    memory.reading = { anchor: value.follow ? null : captureAnchor(scroller), following: value.follow, rows: value.snapshot.rows.length,
      ...(value.snapshot.state.identity?.sessionId === undefined ? {} : { conversationSessionId: value.snapshot.state.identity.sessionId }) };
  }, [memory, scrollerRef]);
  useLayoutEffect(() => {
    lifetime.current++;
    captured.current = false;
    const scroller = scrollerRef.current;
    let stopObservingIntent: (() => void) | undefined;
    if (visible && memory) {
      pending.current = memory.reading;
      const reading = pending.current;
      if (readingAnchor(reading, snapshot.state.identity?.sessionId)) {
        let finish!: () => void;
        const promise = new Promise<void>(resolve => { finish = resolve; });
        const gate = { promise, done: false, finish: () => { gate.done = true; finish(); } };
        restoration.current = gate;
        if (scroller) stopObservingIntent = observeScrollIntent(scroller, () => {
          if (restored.current) return;
          pending.current = undefined;
          restored.current = true;
          gate.finish();
        });
      }
    }
    return () => {
      stopObservingIntent?.();
      if (!captured.current) save();
      restoration.current?.finish();
      restoration.current = undefined;
      lifetime.current++;
      restored.current = false;
      previousCount.current = -1;
    };
  }, [visible, memory, save, scrollerRef, snapshot.state.identity?.sessionId]);
  useLayoutEffect(() => beforeDetach?.(() => {
    save();
    // The same scroller can now contain the incoming DOM by the time layout cleanup runs.
    captured.current = true;
  }), [beforeDetach, save]);
  // The transcript registers its virtual reveal handler after the scroller ref has committed.
  useEffect(() => {
    const refreshing = snapshot.state.hydrateStatus === "loading" || snapshot.state.hydrateStatus === "resyncing";
    if (refreshing && snapshot.rows.length === 0) {
      restored.current = false;
      previousCount.current = -1;
    }
    const ready = snapshot.state.hydrateStatus === "ready";
    if (!ready && !refreshing && snapshot.state.hydrateStatus !== "idle") restoration.current?.finish();
    if (!visible || !memory || (!ready && !(refreshing && snapshot.rows.length > 0)) || restored.current) return;
    const anchor = readingAnchor(pending.current, snapshot.state.identity?.sessionId);
    if (!anchor) {
      restored.current = true;
      restoration.current?.finish();
      return;
    }
    // Only an anchor already in the first window can delay its reveal. Show
    // cached rows immediately while revalidating or fetching older pages.
    if (anchor.itemId && !snapshot.rows.some(row => timelineRowKey(row) === anchor.itemId)) {
      restoration.current?.finish();
      if (!ready || snapshot.loadingOlder) return;
      if (snapshot.state.hasMoreBefore && snapshot.state.olderCursor !== undefined && snapshot.state.items.length > previousCount.current) {
        previousCount.current = snapshot.state.items.length;
        loadOlder();
        return;
      }
    }
    if (snapshot.loadingOlder) return;
    restored.current = true;
    detachFromLatest();
    const token = lifetime.current;
    // The virtualizer may flush a row mount. Run outside React's effect commit.
    queueMicrotask(() => {
      if (token !== lifetime.current) return;
      void revealConversationTarget(scrollerRef.current, { itemId: anchor.itemId, offset: anchor.offset, flash: false }).then(found => {
        if (token !== lifetime.current) return;
        if (!found && scrollerRef.current) scrollerRef.current.scrollTop = anchor.scrollTop;
        restoration.current?.finish();
      });
    });
  }, [visible, memory, snapshot, detachFromLatest, loadOlder, scrollerRef]);
  return useCallback(() => restoration.current?.done === false ? restoration.current.promise : undefined, []);
}
