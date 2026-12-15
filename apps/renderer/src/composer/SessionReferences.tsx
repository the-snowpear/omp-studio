import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useConversationOwner } from "../conversationWorkspace/SessionSurface";
import { CHAT_WORKSPACE_ID, type OpaqueCursor, type SessionHistoryEntry, type SessionHistoryMatch, type SessionId, type StudioClient, type WorkspaceId } from "@omp-studio/client-contract";
import { ToastHost } from "../ToastHost";
import { SurfaceProvider, useSurfaceDocument } from "../dock/SurfaceContext";
import { useConversationView } from "../conversationWorkspace/Context";
import { acquireProjectReads } from "../conversationWorkspace/projectReads";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { MenuItem } from "../menus";
import { usePreviewMode } from "../preview/PreviewContext";
import { findPreviewThread, getPreviewChatProject, getPreviewProjects, previewSessionId } from "../preview/fixtures";
import { previewConversationItems } from "../preview/conversationFixtures";
import { useExecutionTarget, useExecutionTargets } from "../workspaces/ExecutionTargets";
import { recentSessionMessages, SESSION_REFERENCE_MESSAGE_LIMIT, type SessionReference, type SessionReferenceMessage, type SessionReferenceSource } from "./sessionReference";
import "./sessionReference.css";

export type SessionIdentity = Pick<SessionReference, "sessionId" | "source">;

type ClipboardIssue = "clipboardUnavailable" | "clipboardDenied" | "clipboardFailed";
type ClipboardOutcome = { code: "copied" } | { code: ClipboardIssue; reason?: string };

export async function writeSessionId(document: Document, sessionId: string): Promise<ClipboardOutcome> {
  const clipboard = document.defaultView?.navigator.clipboard;
  if (!clipboard?.writeText) return { code: "clipboardUnavailable" };
  try {
    await clipboard.writeText(sessionId);
    return { code: "copied" };
  } catch (error) {
    if ((error as { name?: string } | null)?.name === "NotAllowedError") return { code: "clipboardDenied" };
    return { code: "clipboardFailed", reason: hostErrorMessage(error, "") };
  }
}

export function sessionCopyMessage(outcome: ClipboardOutcome, t: ReturnType<typeof useI18n>["t"]): string {
  const label = t("sessionReference." + outcome.code);
  return outcome.code === "clipboardFailed" && outcome.reason ? label + " · " + outcome.reason : label;
}

export type SessionReferenceScope = { readonly targetId: string | null; readonly workspaceId?: string | undefined };

type SessionReferenceActions = {
  copy(identity: SessionIdentity, document: Document, showToast?: boolean): Promise<ClipboardOutcome>;
  copiedIdentity(sessionId: string): SessionIdentity | undefined;
  locate(sessionId: string, scope?: SessionReferenceScope): Promise<readonly SessionReferenceSource[]>;
  read(sessionId: string, source: SessionReferenceSource, zh: boolean, signal: AbortSignal): Promise<readonly SessionReferenceMessage[]>;
  open(sessionId: string, source: SessionReferenceSource): Promise<void>;
  environmentName(targetId: string | null): string;
  crossEnvironment(source: SessionReferenceSource): boolean;
  available(source: SessionReferenceSource): boolean;
  previewTitle(source: SessionReferenceSource, zh: boolean): string | undefined;
};

const SessionReferenceContext = createContext<SessionReferenceActions | null>(null);
export const useSessionReferences = () => useContext(SessionReferenceContext);

// The windows share one Renderer. Only the last successful copy in each mode
// gets provenance without a lookup, and the clipboard itself holds the raw id.
const lastCopy = new Map<boolean, SessionIdentity>();

async function readExcerpts(client: StudioClient, sessionId: SessionId, signal: AbortSignal) {
  let cursor: OpaqueCursor | undefined;
  let messages: readonly SessionReferenceMessage[] = [];
  do {
    signal.throwIfAborted();
    const page = await client.query("session.transcript.readPage", { sessionId, ...(cursor && { cursor }) });
    messages = [...recentSessionMessages(page.items), ...messages].slice(-SESSION_REFERENCE_MESSAGE_LIMIT);
    if (messages.length === SESSION_REFERENCE_MESSAGE_LIMIT || page.items.some(item => item.kind === "resetBoundary")) break;
    cursor = page.olderCursor;
  } while (cursor);
  return messages;
}

async function locateOnHost(
  client: StudioClient, sessionId: string, workspaceId: WorkspaceId | undefined, legacyWorkspaceId: WorkspaceId | undefined,
): Promise<readonly SessionHistoryMatch[]> {
  try {
    const matches = await client.query("history.locate", { sessionId, ...(workspaceId !== undefined && { workspaceId }) });
    // Older exact-ID Hosts ignore workspaceId and return matches from every registered project.
    return workspaceId === undefined ? matches : matches.filter(match => match.workspaceId === workspaceId);
  } catch {
    // Before history.locate, history.list could only look up an exact ID. A
    // partial match on its one-row page is not evidence that the ID is unique.
    const { workspaces } = await client.query("projects.list", {}).catch(() => ({ workspaces: [] }));
    const input = { sessionId: sessionId as SessionId, limit: 1 };
    if (!workspaces.length) {
      const active = workspaceId === undefined && legacyWorkspaceId ? legacyWorkspaceId : (await client.bootstrap()).selected?.workspaceId;
      if (!active || (workspaceId !== undefined && workspaceId !== active)) return [];
      const result = await client.query("history.list", input);
      return result.entries.filter(entry => entry.sessionId === sessionId).map(entry => ({ workspaceId: active, workspaceName: "", entry }));
    }
    const matches: SessionHistoryMatch[] = [];
    for (const workspace of workspaces) {
      if (workspaceId !== undefined && workspace.workspaceId !== workspaceId) continue;
      const result = await client.query("history.list", { ...input, workspaceId: workspace.workspaceId }).catch(() =>
        workspace.active ? client.query("history.list", input).catch(() => undefined) : undefined,
      );
      for (const entry of result?.entries ?? []) if (entry.sessionId === sessionId) matches.push({
        workspaceId: workspace.workspaceId, workspaceName: workspace.name, entry,
      });
    }
    return matches;
  }
}

/** Prefer the native exact ID across all searched environments, not the first Host to respond. */
function matchingSources(sessionId: string, sources: readonly SessionReferenceSource[]) {
  const exact = sources.filter(source => source.sessionId === sessionId);
  if (exact.length) return exact;
  const prefix = sessionId.toLowerCase();
  return prefix ? sources.filter(source => source.sessionId?.toLowerCase().startsWith(prefix)) : [];
}

export function SessionReferencesProvider({ workspaceId, onOpenLegacy, children }: {
  workspaceId: WorkspaceId | undefined;
  onOpenLegacy: (entry: SessionHistoryEntry, workspaceId: WorkspaceId) => void;
  children: ReactNode;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { preview } = usePreviewMode();
  const view = useConversationView();
  const workspaceStore = view?.store;
  const target = useExecutionTarget();
  const registry = useExecutionTargets();
  const owner = useConversationOwner();
  const lifetime = useMemo(() => ({ active: true }), [owner]);
  const copyNumber = useRef(0);
  const [notice, setNotice] = useState<{ document: Document; sequence: number; outcome: ClipboardOutcome }>();
  useLayoutEffect(() => {
    lifetime.active = true;
    copyNumber.current++;
    setNotice(undefined);
    return () => { lifetime.active = false; copyNumber.current++; };
  }, [lifetime]);
  const actions = useMemo<SessionReferenceActions>(() => {
    const connected = (targetId: string | null) => targetId === null ||
      target.inventory.statuses.some(status => status.id === targetId && status.state === "connected");
    const unavailable = () => new Error(t("sessionReference.sourceUnavailable"));
    return {
      async copy(identity, document, showToast = true) {
        const sequence = ++copyNumber.current;
        const outcome = await writeSessionId(document, identity.sessionId);
        if (outcome.code === "copied") lastCopy.set(preview, identity);
        if (showToast && lifetime.active && copyNumber.current === sequence) setNotice({ document, sequence, outcome });
        return outcome;
      },
      copiedIdentity(sessionId) {
        const copy = lastCopy.get(preview);
        return copy?.sessionId === sessionId ? copy : undefined;
      },
      async locate(sessionId, scope) {
        // A Chat ID can resolve outside the active cwd. Check the whole local
        // Host for copies while keeping a known source for excerpt selection.
        const workspace = scope?.workspaceId === CHAT_WORKSPACE_ID ? undefined : scope?.workspaceId;
        if (preview) {
          if (scope && scope.targetId !== null) return [];
          const zh = resolvedLanguage === "zh";
          const sources = [...getPreviewProjects(zh), getPreviewChatProject(zh)]
            .filter(project => workspace === undefined || project.id === workspace)
            .flatMap(project => project.threads.filter(thread => thread.msgs > 0).map(thread => ({
              targetId: null, workspaceId: project.id as WorkspaceId, workspaceName: project.name,
              previewThreadId: thread.id, title: thread.title, sessionId: previewSessionId(thread.id),
              ...(thread.status === "archived" && { archived: true }),
            })));
          return matchingSources(sessionId, sources);
        }
        if (scope && !connected(scope.targetId)) return [];
        const ids = new Set(scope ? [scope.targetId] : [null, ...target.inventory.statuses
          .filter(status => status.state === "connected").map(status => status.id)]);
        const results = await Promise.allSettled([...ids].map(async targetId => {
          const client = await registry.readyClient(targetId);
          const matches = await locateOnHost(client, sessionId, workspace as WorkspaceId | undefined, targetId === target.id ? workspaceId : undefined);
          return matches.map(({ entry, ...project }) => ({
            ...project, targetId, sessionId: entry.sessionId, title: entry.title, historyId: entry.historyId, threadId: entry.threadId,
            ...(entry.status === "archived" && { archived: true }),
          }));
        }));
        return matchingSources(sessionId, results.flatMap(result => result.status === "fulfilled" ? result.value : []));
      },
      async read(sessionId, source, zh, signal) {
        if (preview) {
          return source.previewThreadId && findPreviewThread(source.previewThreadId, zh)
            ? recentSessionMessages(previewConversationItems(source.previewThreadId, zh))
            : [];
        }
        if (!connected(source.targetId)) throw unavailable();
        const root = await registry.readyClient(source.targetId);
        const read = (client: StudioClient) => readExcerpts(client, (source.sessionId ?? sessionId) as SessionId, signal);
        if (!root.openContext || root.supportsContexts === false) {
          const projects = await root.query("projects.list", {});
          const active = projects.activeWorkspaceId ?? projects.workspaces.find(workspace => workspace.active)?.workspaceId
            ?? (await root.bootstrap()).selected?.workspaceId;
          if (active !== source.workspaceId) throw unavailable();
          return await read(root);
        }
        const { reads, release } = acquireProjectReads(root, source.workspaceId);
        try {
          return await read(await reads.client());
        } finally {
          release();
        }
      },
      async open(requestedId, source) {
        if (!lifetime.active) return;
        const sessionId = source.sessionId ?? requestedId;
        if (preview) {
          if (!workspaceStore || !source.previewThreadId || !findPreviewThread(source.previewThreadId, resolvedLanguage === "zh")) throw unavailable();
          const viewId = workspaceStore.openFromDirectory({
            targetId: null, workspaceId: source.workspaceId,
            previewThreadId: source.previewThreadId, previewProjectId: source.workspaceId,
          });
          if (viewId) workspaceStore.focus(viewId);
          return;
        }
        if (!connected(source.targetId)) throw unavailable();
        const root = await registry.readyClient(source.targetId);
        if (!lifetime.active) return;
        if (workspaceStore) {
          const viewId = workspaceStore.openFromDirectory({
            targetId: source.targetId, workspaceId: source.workspaceId, sessionId,
            historyId: source.historyId, threadId: source.threadId,
          }, source.title);
          if (viewId) workspaceStore.focus(viewId);
          return;
        }
        if (source.targetId !== target.id) throw unavailable();
        const result = await root.query("history.list", { workspaceId: source.workspaceId, sessionId: sessionId as SessionId, limit: 1 });
        const entry = result.entries.find(entry => entry.sessionId === sessionId);
        if (!entry) throw unavailable();
        if (lifetime.active) onOpenLegacy(entry, source.workspaceId);
      },
      environmentName: id => id === null ? t("sessionReference.local") :
        target.inventory.profiles.find(profile => profile.id === id)?.name ?? t("sessionReference.remote"),
      crossEnvironment: source => !preview && source.targetId !== target.id,
      available: source => preview
        ? !!source.previewThreadId && !!findPreviewThread(source.previewThreadId, resolvedLanguage === "zh")
        : connected(source.targetId),
      previewTitle: (source, zh) => source.previewThreadId ? findPreviewThread(source.previewThreadId, zh)?.thread.title : undefined,
    };
  }, [preview, registry, resolvedLanguage, t, target, workspaceStore, workspaceId, lifetime, onOpenLegacy]);

  return <SessionReferenceContext.Provider value={actions}>
    {children}
    {notice ? <SurfaceProvider document={notice.document}><ToastHost
      key={notice.sequence}
      message={sessionCopyMessage(notice.outcome, t)}
      icon={notice.outcome.code === "copied" ? "check" : "alert"}
      variant="capsule"
      onDismiss={() => setNotice(undefined)}
    /></SurfaceProvider> : null}
  </SessionReferenceContext.Provider>;
}

export function CopySessionMenuItem({ identity, onClose }: { identity?: SessionIdentity | undefined; onClose: () => void }) {
  const actions = useSessionReferences();
  const document = useSurfaceDocument();
  const { t } = useI18n();
  if (!actions) return null;
  return <MenuItem icon="copy" disabled={!identity} title={!identity ? t("sessionReference.noId") : undefined} onClick={() => {
    if (!identity) return;
    onClose();
    void actions.copy(identity, document);
  }}>{t("sessionReference.copy")}</MenuItem>;
}
