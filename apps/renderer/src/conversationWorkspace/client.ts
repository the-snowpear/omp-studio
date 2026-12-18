import { createInitialClientState, eventMatchesScope, type ClientState } from "@omp-studio/client";
import type { ClientBootstrap, ClientEvent, QueryInput, SessionId, StudioClient, SubscriptionScope, Unsubscribe, WorkspaceId } from "@omp-studio/client-contract";
import { CONVERSATION_LIMITS } from "@omp-studio/client-contract";

import { measureSessionOperation, sessionSwitchPerformance } from "../sessionSwitchPerformance";
import { acquireProjectReads, bindBodyReady, bindConnectionReads, bindProjectReads, cachedProjectReads, isAuxiliaryRead, isProjectRead, readConnectionCached, type ProjectReads } from "./projectReads";
import { activeLanguage } from "../i18n";
import type { ConversationRef } from "./model";
import type { ConversationWorkspaceStore } from "./store";

type StatefulClient = StudioClient & { currentBootstrap?(): ClientBootstrap | undefined; getState?(): ClientState; onState?(listener: (state: ClientState) => void): Unsubscribe; transportLost?(reason: string): void; resync?(): Promise<ClientBootstrap> };
const initializations = new WeakMap<StudioClient, Promise<ClientBootstrap>>();
export function initializeConversationClient(client: StudioClient) {
  const target = client as StatefulClient;
  // Stateful transports refresh this baseline themselves on reconnect.
  if (target.currentBootstrap) {
    const current = target.currentBootstrap();
    return current ? Promise.resolve(current) : target.bootstrap();
  }
  let pending = initializations.get(client);
  if (!pending) {
    pending = client.bootstrap();
    initializations.set(client, pending);
    void pending.catch(() => { if (initializations.get(client) === pending) initializations.delete(client); });
  }
  return pending;
}

export async function resyncConversationClient(client: StudioClient) {
  const result = await ((client as StatefulClient).resync?.() ?? client.bootstrap());
  initializations.set(client, Promise.resolve(result));
  return result;
}

const documentScopes = new WeakMap<StudioClient, ConversationRef>();
export function projectsSession(client: StudioClient, ref: ConversationRef) {
  const scope = documentScopes.get(client);
  const state = (client as StatefulClient).getState?.();
  // A draft can open its own worktree before adopting the first session. Its resynced
  // client already belongs to the destination and may still be importing attachments.
  const workspaceId = state?.connection.selected?.workspaceId ?? scope?.workspaceId;
  return scope && scope.targetId === ref.targetId && workspaceId === ref.workspaceId
    && ref.sessionId !== undefined && state?.entities.snapshot?.sessionId === ref.sessionId;
}

const submitTargets = new WeakMap<StudioClient, () => StudioClient | Promise<StudioClient>>();
export function onAuthorityRestored(client: StudioClient, refresh: () => void) {
  const target = client as StatefulClient;
  let previous = target.getState?.().connection;
  return target.onState?.(({ connection }) => {
    if (connection === previous) return;
    const restored = previous && !connection.resyncRequired && connection.phase === "bootstrapped"
      && (previous.resyncRequired || connection.authorityEpoch !== previous.authorityEpoch);
    previous = connection;
    if (restored) refresh();
  });
}

export async function conversationAuthority(client: StudioClient) {
  return await (submitTargets.get(client)?.() ?? client);
}

export function createDocumentConversationClient(ref: ConversationRef, { target, resolveTarget, demo = false, zh }: {
  target: StudioClient | undefined;
  resolveTarget: () => StudioClient | Promise<StudioClient>;
  demo?: boolean;
  zh: () => boolean;
}) {
  const workspace = ref.workspaceId as WorkspaceId | undefined;
  const sessionId = ref.sessionId as SessionId | undefined;
  const project = !demo && target && workspace ? cachedProjectReads(target, workspace) : undefined;
  const archive = !demo && target && workspace && sessionId ? { target, workspaceId: workspace, sessionId } : undefined;
  const client = createConversationClient(async () => {
    const resolved = await resolveTarget();
    if (!target && !demo) bindConnectionReads(client, resolved);
    const workspaceId = workspace ?? (!demo && ref.draftId !== "initial" ? (await initializeConversationClient(resolved)).selected?.workspaceId : undefined);
    if (!workspaceId || demo) return { client: resolved, owned: false };
    if (!resolved.openContext) throw new Error(zh() ? "此 Host 需要升级后才能打开多个对话窗口。" : "Upgrade this Host to open multiple conversation windows.");
    const opened = await resolved.openContext({ workspaceId, ...(sessionId ? { sessionId } : {}) });
    const shared = acquireProjectReads(resolved, workspaceId);
    return { client: opened, owned: true, project: shared.reads, releaseProject: shared.release };
  }, !!sessionId && !demo, project, !demo, archive);
  documentScopes.set(client, ref);
  if (!demo) submitTargets.set(client, resolveTarget);
  if (!demo && target) bindConnectionReads(client, target);
  return client;
}

/** Initialize the destination before publishing the window change. The mounted
 * document adopts this same client, including its bootstrap and subscriptions. */
export async function openReadyConversation(store: ConversationWorkspaceStore, target: StudioClient, ref: ConversationRef, { current, open, zh }: {
  current(): boolean;
  open(): string | null;
  zh(): boolean;
}): Promise<boolean> {
  if (!current()) return false;
  const existing = store.clientForConversation(ref);
  const client = existing ?? createDocumentConversationClient(ref, { target, resolveTarget: () => target, zh });
  let handedOff = false;
  try {
    await initializeConversationClient(client);
    if (!current()) return false;
    const mounted = store.clientForConversation(ref);
    if (existing && mounted !== existing) return false;
    return store.batch(() => {
      const viewId = open();
      if (!viewId) return false;
      if (!mounted) {
        store.prepareDocumentClient(viewId, client);
        handedOff = true;
      }
      return true;
    });
  } finally {
    if (!existing && !handedOff) await client.close().catch(() => {});
  }
}

function firstTranscriptPage(input: QueryInput<"session.transcript.readPage">): boolean {
  return !input.cursor && !input.contentCursor && !input.agentId && (input.limit ?? CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT) === CONVERSATION_LIMITS.TRANSCRIPT_LIMIT_DEFAULT;
}

export function createConversationClient(open: () => Promise<{ client: StudioClient; owned: boolean; project?: ProjectReads; releaseProject?: () => void }>, waitForBody = false, cachedProject?: ProjectReads, allowRootProject = false, archive?: { target: StudioClient; workspaceId: import("@omp-studio/client-contract").WorkspaceId; sessionId?: import("@omp-studio/client-contract").SessionId }): StatefulClient {
  let value: StatefulClient | undefined;
  let opening: Promise<StatefulClient> | undefined;
  let owned = false, closed = false;
  let project: ProjectReads | undefined, releaseProject: (() => void) | undefined;
  let archiveReads: ReturnType<typeof acquireProjectReads> | undefined;
  let releaseBody: () => void = () => {}, presented = !waitForBody;
  const body = new Promise<void>(resolve => { releaseBody = resolve; });
  if (presented) releaseBody();
  let capabilities: ClientBootstrap["capabilityManifest"] | undefined;
  let selectedSession: import("@omp-studio/client-contract").SessionId | undefined;
  let selectedThread: string | undefined;
  const commandSessions = new Map<string, import("@omp-studio/client-contract").SessionId>();
  let unregisterCommands: (() => void) | undefined;
  let capabilitiesRead: Promise<ClientBootstrap["capabilityManifest"]> | undefined;
  // The bootstrap manifest describes the Runtime as it was when this context
  // opened: a fresh draft gets the empty neutral manifest until its own
  // session.create attaches a Runtime. After runtime.changed that copy is
  // stale until the next resync, so reads must go back to the Host.
  let bootstrapManifestStale = false, capabilitiesGeneration = 0;
  const invalidateCapabilities = () => { capabilities = undefined; capabilitiesRead = undefined; bootstrapManifestStale = true; capabilitiesGeneration++; };
  const adoptBootstrapManifest = (manifest: ClientBootstrap["capabilityManifest"]) => { capabilities = manifest; bootstrapManifestStale = false; capabilitiesGeneration++; };
  const selectProject = (workspaceId: WorkspaceId | undefined, target: StudioClient | undefined = owned ? undefined : value) => {
    if (!allowRootProject || closed || !workspaceId || !target?.openContext || project?.workspaceId === workspaceId) return false;
    releaseProject?.();
    const shared = acquireProjectReads(target, workspaceId);
    project = shared.reads; releaseProject = shared.release; bindProjectReads(client, project);
    requestAnimationFrame(() => { if (!closed) project?.warm(selectedSession); });
    return true;
  };
  const initial = createInitialClientState();
  const subscriptions = new Set<{ scope: SubscriptionScope; listener: (event: ClientEvent) => void }>();
  const stateListeners = new Set<(state: ClientState) => void>();
  let offEvents: Unsubscribe | undefined, offState: Unsubscribe | undefined;
  const ready = () => opening ??= measureSessionOperation("context.open", open).then(async result => {
    value = result.client as StatefulClient; owned = result.owned;
    project = result.project; releaseProject = result.releaseProject;
    if (project) bindProjectReads(client, project);
    if (closed) { releaseProject?.(); if (owned) await value.close(); throw new Error("Conversation client is closed"); }
    unregisterCommands ??= sessionSwitchPerformance.register(() => ({ commandTargetAssociations: commandSessions.size }));
    offEvents = value.subscribe({ scope: "all" }, event => {
      if (event.kind === "snapshot") selectedSession = event.snapshot.sessionId;
      if (event.kind === "runtime.changed" || event.kind === "resync.required") invalidateCapabilities();
      if (event.kind === "resync.required") commandSessions.clear();
      const requestId = event.kind === "command.receipt" ? event.receipt.requestId : undefined;
      project?.observe(event, requestId ? commandSessions.get(requestId) : undefined);
      if (requestId) commandSessions.delete(requestId);
      for (const subscription of subscriptions) if (eventMatchesScope(event, subscription.scope)) subscription.listener(event);
    });
    let previous = value.getState?.().connection;
    offState = value.onState?.(state => {
      const current = state.connection;
      if (current.resyncRequired && !previous?.resyncRequired) {
        invalidateCapabilities();
        initializations.delete(client);
        initializations.delete(result.client);
        commandSessions.clear();
      } else if (current.phase === "bootstrapped" && !current.resyncRequired && previous &&
          (previous.resyncRequired || (previous.authorityEpoch !== null && previous.authorityEpoch !== current.authorityEpoch))) {
        const next = value?.currentBootstrap?.();
        if (next) {
          initializations.set(client, Promise.resolve(next));
          selectedSession = next.selected.sessionId;
          selectedThread = next.selected.threadId;
          adoptBootstrapManifest(next.capabilityManifest);
        } else initializations.delete(client);
      }
      previous = current;
      for (const listener of stateListeners) listener(state);
    });
    return value;
  }).catch(error => { opening = undefined; throw error; });
  const client: StatefulClient = {
    bootstrap: () => measureSessionOperation("client.bootstrap", async () => {
      const result = await initializeConversationClient(await ready());
      // A cached initialization predates any runtime.changed seen since.
      if (!bootstrapManifestStale) capabilities = result.capabilityManifest;
      selectedSession = result.selected?.sessionId;
      selectedThread = result.selected?.threadId;
      const projectChanged = selectProject(result.selected?.workspaceId);
      if (!result.selected?.sessionId) releaseBody();
      if (!projectChanged && !waitForBody && project) requestAnimationFrame(() => { if (!closed) project?.warm(selectedSession); });
      return result;
    }),
    query: (name, input, ...options) => measureSessionOperation(`query.${name}`, async () => {
      if (closed) throw new Error("Conversation client is closed");
      if (name === "session.transcript.readPage" && archive?.sessionId && (input as { sessionId?: string }).sessionId === archive.sessionId) {
        archiveReads ??= acquireProjectReads(archive.target, archive.workspaceId);
        const reads = archiveReads.reads;
        bindProjectReads(client, reads);
        const pageInput = input as QueryInput<"session.transcript.readPage">;
        // Shared read-only project context and the view's own context open concurrently.
        void ready().catch(() => {});
        reads.owner.foreground++;
        const read = async () => {
          const reader = await reads.client();
          if (closed) throw new Error("Conversation client is closed");
          const page = await reader.query("session.transcript.readPage", pageInput, ...options);
          if (closed) throw new Error("Conversation client is closed");
          return page;
        };
        try {
          return await (firstTranscriptPage(pageInput) ? reads.readFirstPage(pageInput.sessionId, read) : read()) as never;
        } finally { reads.owner.foreground--; }
      }
      const target = await measureSessionOperation(`query.${name}.contextWait`, ready);
      if (isAuxiliaryRead(name)) await measureSessionOperation(`query.${name}.queueWait`, () => body);
      if (closed) throw new Error("Conversation client is closed");
      if (name === "capabilities.get") {
        const published = bootstrapManifestStale ? undefined : (target as StatefulClient).getState?.().connection.capabilityManifest;
        const known = capabilities ?? published;
        if (known) return known as never;
        const generation = capabilitiesGeneration;
        if (!capabilitiesRead) {
          const read = initializeConversationClient(target).then(bootstrap => bootstrapManifestStale || bootstrap.snapshot
            ? target.query("capabilities.get", {})
            : readConnectionCached(client, "capabilities.get", { locale: activeLanguage(), key: ["readonly", bootstrap.capabilityManifest.hash] }, () => target.query("capabilities.get", {}), 30_000)).then(manifest => {
            if (generation === capabilitiesGeneration) capabilities = manifest;
            return manifest;
          }).finally(() => { if (capabilitiesRead === read) capabilitiesRead = undefined; });
          capabilitiesRead = read;
        }
        return await capabilitiesRead as never;
      }
      if (name === "commands.getManifest" && !bootstrapManifestStale) {
        const bootstrap = await initializeConversationClient(target);
        if (!bootstrap.snapshot) return await readConnectionCached(client, name, { locale: activeLanguage(), key: ["readonly", bootstrap.commandManifestHash] }, () => target.query("commands.getManifest", {}), 30_000) as never;
      }
      const result = await measureSessionOperation(`query.${name}.request`, async () => {
        // Active-project flags and unscoped history follow the requesting conversation.
        const useProjectCache = name !== "projects.list"
          && (name !== "history.list" || (input as { workspaceId?: string }).workspaceId !== undefined);
        if (project && useProjectCache && isProjectRead(name)) return project.read(name, input);
        const foreground = project && (name === "session.transcript.readPage" || name === "session.transcript.readBlock" || name === "conversation.open") ? project.owner : undefined;
        if (foreground) foreground.foreground++;
        try {
          if (project && name === "session.transcript.readPage") {
            const pageInput = input as QueryInput<"session.transcript.readPage">;
            if (firstTranscriptPage(pageInput)) return await project.readFirstPage(pageInput.sessionId, async () => {
              const page = await target.query("session.transcript.readPage", pageInput, ...options);
              if (closed) throw new Error("Conversation client is closed");
              return page;
            }) as never;
          }
          return await target.query(name, input, ...options);
        }
        finally { if (foreground) foreground.foreground--; }
      });
      if (name === "projects.list") selectProject((result as import("@omp-studio/client-contract").WorkspaceListReadModel).activeWorkspaceId);
      return result;
    }),
    command: async (name, input, options) => {
      if (name === "session.titles.inspect") await body;
      if (closed) throw new Error("Conversation client is closed");
      const target = await ready();
      const scope = input as { sessionId?: import("@omp-studio/client-contract").SessionId; threadId?: string; historyId?: string };
      const sessionId = scope.sessionId ?? (!scope.historyId && (!scope.threadId || scope.threadId === selectedThread) ? selectedSession : undefined);
      const handle = await target.command(name, input, options);
      if (!closed && sessionId && name !== "session.titles.inspect" && /^(session\.|timeTravel\.|core\.prompt)/.test(name)) {
        // A fast Host may publish the receipt before the transport acknowledges the command.
        const state = target.getState?.().commands[handle.requestId];
        if (state?.status === "completed") project?.invalidatePage(sessionId);
        else if (!state || state.status === "local_pending" || state.status === "accepted" || state.status === "interaction_required") {
          commandSessions.set(handle.requestId, sessionId);
          if (commandSessions.size > 256) commandSessions.delete(commandSessions.keys().next().value!);
        }
      }
      return handle;
    },
    subscribe: (scope, listener) => { const subscription = { scope, listener }; subscriptions.add(subscription); return () => { subscriptions.delete(subscription); }; },
    getState: () => value?.getState?.() ?? initial,
    onState: listener => { stateListeners.add(listener); return () => { stateListeners.delete(listener); }; },
    resync: async () => {
      const target = await ready(), generation = capabilitiesGeneration;
      const result = await target.bootstrap();
      selectProject(result.selected?.workspaceId, project?.owner.target ?? target);
      if (generation === capabilitiesGeneration) adoptBootstrapManifest(result.capabilityManifest);
      initializations.set(target, Promise.resolve(result));
      return result;
    },
    transportLost: reason => { invalidateCapabilities(); project?.owner.invalidate(); if (value) { initializations.delete(value); value.transportLost?.(reason); } },
    close: async () => { if (closed) return; closed = true; releaseBody(); archiveReads?.release(); releaseProject?.(); offEvents?.(); offState?.(); unregisterCommands?.(); subscriptions.clear(); stateListeners.clear(); commandSessions.clear(); if (owned) await value?.close(); },
  };
  bindBodyReady(client, () => {
    if (presented || closed) return;
    presented = true;
    // Allow the body commit and a frame before starting secondary work. This is
    // a scheduling marker; paint latency is measured by the browser trace.
    requestAnimationFrame(() => setTimeout(() => {
      releaseBody();
      if (!closed) void ready().then(target => initializeConversationClient(target)).then(bootstrap => {
        if (!closed) project?.warm(bootstrap.selected?.sessionId);
      }).catch(() => {});
    }, 0));
  });
  // A warm view may paint pure cached text before its new IPC context opens.
  // The actual project consumer is acquired by open(), outside React render.
  if (cachedProject) bindProjectReads(client, cachedProject);
  return client;
}
