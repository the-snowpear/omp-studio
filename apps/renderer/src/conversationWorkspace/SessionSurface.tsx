import { useCallback, useLayoutEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import { useConversationView } from "./Context";

class SessionReleasedError extends Error {}

/** Draft adoption and surface moves keep the document owner; locale is presentation. */
export function useConversationOwner(): string {
  const view = useConversationView();
  return view?.ownerKey ?? (view ? JSON.stringify([view.store.demo, view.document.ref.targetId, view.document.id]) : "standalone");
}

/** Released controllers cannot navigate, focus, or publish to their successors. */
export function useSessionLifetime() {
  const owner = useConversationOwner();
  const scope = useMemo(() => ({ active: true, revision: 0 }), [owner]);
  useLayoutEffect(() => {
    scope.active = true;
    return () => { scope.active = false; scope.revision++; };
  }, [scope]);
  const isCurrent = useCallback(() => scope.active, [scope]);
  const wait = useCallback(async <T,>(work: () => T | PromiseLike<T>): Promise<Awaited<T>> => {
    const revision = scope.revision;
    const check = () => { if (!scope.active || revision !== scope.revision) throw new SessionReleasedError("Conversation owner released"); };
    check();
    try { return await work(); } finally { check(); }
  }, [scope]);
  const run = useCallback((work: () => unknown) => {
    if (!scope.active) return;
    return Promise.resolve(work()).catch(error => { if (!(error instanceof SessionReleasedError)) throw error; });
  }, [scope]);
  return { scope, isCurrent, wait, run };
}

/** Reset private UI state in the render that changes document. A setter captured
 * by an old request can never update a later visit, even to the same document. */
export function useOwnerState<T>(scope: object, initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>];
export function useOwnerState<T = undefined>(scope: object): [T | undefined, Dispatch<SetStateAction<T | undefined>>];
export function useOwnerState<T>(scope: object, initial?: T | (() => T)) {
  const seed = () => ({ scope, value: typeof initial === "function" ? (initial as () => T)() : initial });
  const [saved, set] = useState(seed);
  const slot = saved.scope === scope ? saved : seed();
  if (slot !== saved) set(slot);
  const update = useCallback((action: SetStateAction<T | undefined>) => set(current => {
    if (current.scope !== scope) return current;
    const value = typeof action === "function" ? (action as (previous: T | undefined) => T | undefined)(current.value) : action;
    return Object.is(value, current.value) ? current : { scope, value };
  }), [scope]);
  return [slot.value, update] as const;
}

/** Mutable work belonging to a document. DOM refs belong to the view and stay ordinary useRefs. */
export function useOwnerRef<T>(scope: object, initial: T) {
  return useMemo(() => ({ current: initial }), [scope]);
}
