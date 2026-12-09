import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ConversationViewContext, ShellReadinessContext, useConversationView } from "./Context";
import { ExecutionTargetScope, useExecutionTarget } from "../workspaces/ExecutionTargets";
import { SurfaceProvider } from "../dock/SurfaceContext";
import { WindowOwnerContext } from "../dock/windowOrder";

type Publication = { owner: string; node: ReactNode; onPresented?: (() => void) | undefined };
type Publisher = (publication: Publication) => void;
const SurfaceContext = createContext<Publisher | null>(null);
class SessionReleasedError extends Error {}

/** Session controllers own state; this sibling owns the presentation Fiber tree.
 * Publishing during commit retains DOM and provider context across owner changes.
 * A portal inside the keyed controller would still destroy its descendants. */
export function SessionSurface({ children }: { children: ReactNode }) {
  const owner = useConversationOwner();
  const [publication, setPublication] = useState<Publication | null>(null);
  const publish = useCallback<Publisher>(next => setPublication(next), []);
  useLayoutEffect(() => {
    if (publication?.owner === owner) publication.onPresented?.();
  }, [publication, owner]);
  return <SurfaceContext.Provider value={publish}>{children}<div className="cw-session-presentation" style={{ display: "contents" }} inert={publication?.owner !== owner}>{publication?.node}</div></SurfaceContext.Provider>;
}

export function SessionPresentation({ children, onPresented }: { children: ReactNode; onPresented?: () => void }) {
  const publish = useContext(SurfaceContext);
  const ready = useContext(ShellReadinessContext);
  const view = useConversationView();
  const execution = useExecutionTarget();
  const owner = useConversationOwner();
  useLayoutEffect(() => {
    const content = <ShellReadinessContext.Provider value={ready}>{children}</ShellReadinessContext.Provider>;
    publish?.({ owner, onPresented, node: view ? <WindowOwnerContext.Provider value={view.document.id}><ConversationViewContext.Provider value={view}>
      <SurfaceProvider document={view.surface}><ExecutionTargetScope id={view.document.ref.targetId} memoryKey={view.memoryKey ?? view.document.id} onSelect={execution.select}>{content}</ExecutionTargetScope></SurfaceProvider>
    </ConversationViewContext.Provider></WindowOwnerContext.Provider> : content });
  }, [publish, owner, children, ready, view, execution.select, onPresented]);
  // The next committed controller replaces this node. Clearing in its cleanup
  // would destroy the view-owned editor during a suspended owner handoff.
  return publish ? null : children;
}

/** Draft adoption and surface moves keep the document owner; locale is presentation. */
export function useConversationOwner(): string {
  const view = useConversationView();
  return view?.ownerKey ?? (view ? JSON.stringify([view.store.demo, view.document.ref.targetId, view.document.id]) : "standalone");
}

/** Resolving an initially unbound draft is adoption; replacing a known project is a new owner. */
export function nextConversationOwner(previous: { documentId: string; targetId: string | null; workspaceId: string | undefined; revision: number }, documentId: string, targetId: string | null, workspaceId: string | undefined) {
  if (previous.documentId !== documentId || previous.targetId !== targetId) return { documentId, targetId, workspaceId, revision: 0 };
  if (previous.workspaceId === workspaceId) return previous;
  return { documentId, targetId, workspaceId, revision: previous.revision + (previous.workspaceId === undefined ? 0 : 1) };
}

/** Released controllers cannot navigate, focus, or publish to their successors. */
export function useSessionLifetime() {
  const live = useRef({ active: true });
  useLayoutEffect(() => {
    if (!live.current.active) live.current = { active: true };
    const lifetime = live.current;
    return () => { lifetime.active = false; };
  }, []);
  const isCurrent = useCallback(() => live.current.active, []);
  const wait = useCallback(async <T,>(work: () => T | PromiseLike<T>): Promise<Awaited<T>> => {
    const lifetime = live.current;
    const check = () => { if (!lifetime.active) throw new SessionReleasedError("Conversation owner released"); };
    check();
    const value = await work();
    check();
    return value;
  }, []);
  const run = useCallback((work: () => unknown) => {
    if (!live.current.active) return;
    return Promise.resolve(work()).catch(error => { if (!(error instanceof SessionReleasedError)) throw error; });
  }, []);
  return { isCurrent, wait, run };
}
