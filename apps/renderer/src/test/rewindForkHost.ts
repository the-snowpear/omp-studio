import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientBootstrap, ClientContextScope, ClientEvent, ClientTransport, ConversationItem, SessionHistoryEntry } from "@omp-studio/client-contract";
import type { SessionForkMode, SessionRewindExecuteInput } from "@omp-studio/studio-protocol";
import { PreviewConversationTree } from "../preview/conversationScenarios";

export const REWIND_SOURCE_ID = "rewind-source";
export const REWIND_WORKSPACE_ID = "rewind-workspace";
export const REWIND_RICH = ["Please inspect ", { type: "mention", category: "file", label: "session.ts", url: "src/session.ts" }, " with ", { type: "skill", name: "review" }, " ", { type: "secret", id: "e-locked", n: 1, ephemeral: true, ref: "secret-ref" }, " ", { type: "paste", n: 1, content: ["Preserved paste content"], wrapped: true }, " ", { type: "image", n: 1, ref: 7 }] as const;
export const REWIND_SVG = { type: "image", mimeType: "image/svg+xml", data: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="24"><rect width="32" height="24" fill="purple"/></svg>') } as const;
const items: ConversationItem[] = [
  { kind: "message", itemId: "user-first", parentId: null, createdAt: "2026-12-01T10:00:00Z", role: "user", content: [{ type: "text", text: "Please inspect @src/session.ts with /skill:review [图1]" }], richText: REWIND_RICH },
  { kind: "message", itemId: "assistant-first", parentId: "user-first", createdAt: "2026-12-01T10:01:00Z", role: "assistant", content: [{ type: "text", text: "The first reply is saved. You can fork from this reply while another turn streams." }] },
  { kind: "message", itemId: "user-second", parentId: "assistant-first", createdAt: "2026-12-01T10:02:00Z", role: "user", content: [{ type: "text", text: "Fix the type mismatch and run the checks." }] },
  { kind: "message", itemId: "assistant-second", parentId: "user-second", createdAt: "2026-12-01T10:03:00Z", role: "assistant", content: [{ type: "text", text: "Updated the tracked files and checked the types." }] },
];

/** Controlled typed transport for full App acceptance. Commands mutate session state,
 * return receipts, and subsequent reads reflect those mutations. No model/Host I/O. */
export function createRewindForkHost(options: { paths?: boolean; legacy?: boolean; streaming?: boolean; noFiles?: boolean; singleClient?: boolean; cold?: boolean; unknownForkSupport?: boolean } = {}) {
  const { snapshot: baseSnapshot, stateVersion: _baseStateVersion, ...base } = structuredClone(contractFixtures.bootstrap);
  const sessions = new Map([[REWIND_SOURCE_ID, new PreviewConversationTree(items, REWIND_SOURCE_ID, REWIND_SOURCE_ID, !!options.paths)]]);
  const calls: { name: string; input: unknown; sessionId: string; kind: "query" | "command" | "context" }[] = [];
  const streams = new Set<string>(options.streaming ? [REWIND_SOURCE_ID] : []);
  const contexts = new Set<{ sessionId: () => string; publish: () => void; stream: (running: boolean) => void }>();
  const manifest = { ...base.capabilityManifest, capabilities: [...base.capabilityManifest.capabilities.filter(capability => capability.id !== "session.rewind" && capability.id !== "session.fork.nonDestructive"),
    ...["session.tree", "session.fork", ...(!options.legacy ? ["session.rewind", "session.fork.nonDestructive"] : [])].map(id => ({ id, grade: "stable" as const, version: 1, evidence: "acceptance" }))] };
  const neutralManifest = { ...manifest, profile: "limited" as const, hash: "not-negotiated", capabilities: [] };
  let failNext = false;
  let contextObserver: ((sessionId: string | undefined) => void) | undefined;
  const entry = (id: string): SessionHistoryEntry => ({ historyId: `history:${id}` as SessionHistoryEntry["historyId"], threadId: `thread:${id}` as SessionHistoryEntry["threadId"], sessionId: id as NonNullable<SessionHistoryEntry["sessionId"]>, title: id === REWIND_SOURCE_ID ? "Rewind / Fork acceptance" : "Forked session", status: "active", lastActiveAt: "2026-12-01T10:03:00Z", startedAt: "2026-12-01T10:00:00Z", environmentId: base.selected!.environmentId!, messageCount: sessions.get(id)?.page().items.length ?? 0, cwd: "/acceptance" }) as SessionHistoryEntry;
  function transport(scope?: ClientContextScope): ClientTransport {
    let sessionId = scope?.sessionId ?? REWIND_SOURCE_ID;
    let cold = options.cold === true && sessionId === REWIND_SOURCE_ID;
    let cursor = 0;
    let streamSeq = streams.has(sessionId) ? 2 : 0;
    const listeners = new Set<(event: ClientEvent) => void>();
    const snapshot = () => ({ ...baseSnapshot!, sessionId: sessionId as never, runtimeId: `runtime:${sessionId}` as never, isStreaming: streams.has(sessionId), isCompacting: false, pendingMessages: 0, pendingInteractions: [], agents: [], jobs: [], stateVersion: (100 + cursor) as never, sessionTitle: entry(sessionId).title });
    const runtime = (): ClientBootstrap["runtime"] => cold ? { status: "unavailable", classification: "managed" }
      : { ...base.runtime, runtimeId: snapshot().runtimeId, runtimeEpoch: baseSnapshot!.runtimeEpoch };
    const capabilities = () => cold || options.unknownForkSupport ? neutralManifest : manifest;
    const emit = (event: object) => { const value = { ...event, authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString() } as ClientEvent; for (const listener of listeners) listener(value); };
    const conversation = (update: object) => emit({ kind: "conversation.changed", sessionId, runtimeEpoch: baseSnapshot!.runtimeEpoch, stateVersion: snapshot().stateVersion, streamSeq: ++streamSeq, update });
    const context = { sessionId: () => sessionId, publish: () => emit({ kind: "snapshot", snapshot: snapshot() }), stream: (running: boolean) => {
      if (running) {
        conversation({ kind: "conversation.message.started", sessionId, turnId: "stream-turn", messageId: "stream-tail", role: "assistant", createdAt: new Date().toISOString() });
        conversation({ kind: "conversation.message.delta", sessionId, turnId: "stream-turn", messageId: "stream-tail", blockId: "stream-text", blockType: "text", delta: "This reply has not been saved yet…" });
      } else conversation({ kind: "conversation.turn.aborted", sessionId, turnId: "stream-turn" });
    } }; contexts.add(context);
    const page = (id: string) => ({ runtimeEpoch: baseSnapshot!.runtimeEpoch, sessionId: id, branchLeafId: sessions.get(id)?.page().items.at(-1)?.itemId ?? null, ...sessions.get(id)?.page() });
    return {
      ...(options.singleClient ? {} : { openContext: async (next: ClientContextScope) => { contextObserver?.(next.sessionId); calls.push({ kind: "context", name: "openContext", input: next, sessionId }); return transport(next); } }),
      bootstrap: async () => ({ ...base, cursor: String(cursor) as never, runtime: runtime(), capabilityManifest: capabilities(),
        ...(cold ? {} : { snapshot: snapshot(), stateVersion: snapshot().stateVersion }),
        selected: { ...base.selected, workspaceId: REWIND_WORKSPACE_ID as never, sessionId: sessionId as never, threadId: `thread:${sessionId}` as never } } as ClientBootstrap),
      subscribe: (_scope, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      query: async request => {
        calls.push({ kind: "query", name: request.queryName, input: request.input, sessionId });
        const input = request.input as { sessionId?: string; targetId?: string; target?: { sessionId?: string } };
        let result: unknown;
        const id = input.sessionId ?? input.target?.sessionId ?? sessionId;
        if (request.queryName === "capabilities.get") result = capabilities();
        else if (request.queryName === "projects.list") {
          result = { activeWorkspaceId: REWIND_WORKSPACE_ID, workspaces: [{
            workspaceId: REWIND_WORKSPACE_ID, name: "Acceptance", root: "/acceptance",
            active: true, lastOpenedAt: "2026-12-01T10:03:00Z",
          }] };
        } else if (request.queryName === "history.list") {
          const ids = input.sessionId ? [input.sessionId] : [...sessions.keys()].filter(id => sessions.get(id)!.page().items.length > 0);
          result = { entries: ids.map(id => {
            const row = entry(id);
            if (!options.paths || id !== REWIND_SOURCE_ID) return row;
            const active = sessions.get(id)!.page().items.at(-1)?.itemId;
            return { ...row, branches: ["assistant-second", "user-second-alternative"].map((leafId, index) => ({
              branchId: leafId, leafId, firstPrompt: index ? "Investigate another approach" : "Fix types",
              depth: 1, isActive: active === leafId, lastActiveAt: row.lastActiveAt,
            })) };
          }), total: ids.length };
        } else if (request.queryName === "conversation.open") {
          const live = streams.has(id) ? [
            { kind: "conversation.message.started", sessionId: id, turnId: "stream-turn", messageId: "stream-tail", role: "assistant", createdAt: new Date().toISOString() },
            { kind: "conversation.message.delta", sessionId: id, turnId: "stream-turn", messageId: "stream-tail", blockId: "stream-text", blockType: "text", delta: "This reply has not been saved yet…" },
          ] : [];
          result = { target: { kind: "session", sessionId: id, conversationSessionId: id }, page: page(id), live: { status: "complete", watermark: streamSeq, events: live.map((update, index) => ({ streamSeq: streamSeq - live.length + index + 1, update })) } };
        } else if (request.queryName === "session.transcript.readPage") result = page(id);
        else if (request.queryName === "session.rewind.preview") {
          const value = sessions.get(id)!.preview(input.targetId!, true);
          result = options.noFiles ? { ...value, files: [] } : value;
        } else return structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as never;
        return { ok: true, queryName: request.queryName, result } as never;
      },
      command: async request => {
        calls.push({ kind: "command", name: request.commandName, input: request.input, sessionId });
        const input = request.input as { targetId?: string; mode?: SessionForkMode; rewindId?: string; threadId?: string; exactLeaf?: boolean };
        const tree = sessions.get(sessionId)!;
        let result: unknown = snapshot();
        if (failNext) {
          failNext = false;
          emit({ kind: "command.receipt", receipt: { status: "failed", commandName: request.commandName, requestId: request.requestId, observedAt: new Date().toISOString(), error: { code: "REWIND_CONFLICT", message: "Disk changed after the preview" } } });
        } else {
          if (request.commandName === "session.fork" || request.commandName === "session.tree.branch") {
            const mode = request.commandName === "session.tree.branch" ? "before-user" : input.mode ?? "head";
            const clone = tree.fork(mode, input.targetId);
            const { tree: forkTree, ...editor } = clone;
            const id = `fork-${sessions.size}`; sessions.set(id, forkTree);
            const fill = mode === "before-user" && input.targetId === "user-first" ? { editorRichText: REWIND_RICH, editorImages: [REWIND_SVG] } : {};
            result = { snapshot: snapshot(), forked: true, sourceSessionId: sessionId, newSessionId: id, mode, hasMessages: clone.keptItemIds.length > 0, ...editor, ...fill };
            if (options.legacy) { const old = sessionId; sessionId = id; streams.delete(old); result = { snapshot: snapshot(), forked: true, sessionId: id, ...editor, ...fill }; }
          } else if (request.commandName === "core.prompt") {
            const prompt = request.input as { text: string; richText?: import("@omp-studio/studio-protocol").RichTextPart[] };
            const turnId = `turn-${Date.now()}`;
            for (const [role, text] of [["user", prompt.text], ["assistant", "Accepted the revised branch. This reply is saved."]] as const) {
              const itemId = `${turnId}-${role}`;
              tree.append({ kind: "message", role, itemId, parentId: null, createdAt: new Date().toISOString(), content: [{ type: "text", text }], ...(role === "user" && prompt.richText ? { richText: prompt.richText } : {}) });
              const item = tree.page().items.at(-1)!;
              conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: itemId, item });
            }
            conversation({ kind: "conversation.turn.completed", sessionId, turnId });
          } else if (request.commandName === "session.rewind.execute") {
            const preview = tree.preview(input.targetId!, true);
            const restored = tree.rewind(input.targetId!);
            result = { snapshot: snapshot(), ...restored, previousLeafId: preview.previousLeafId, newLeafId: preview.newLeafId,
              ...(input.targetId === "user-first" ? { editorRichText: REWIND_RICH, editorImages: [REWIND_SVG] } : {}), fileRevert: { restoredPaths: (request.input as SessionRewindExecuteInput).selectedPaths ?? [], skippedPaths: [] } };
          } else if (request.commandName === "session.rewind.undo") { tree.undo(input.rewindId!); result = { snapshot: snapshot(), rewindId: input.rewindId, undone: true, previousLeafId: null, newLeafId: tree.page().items.at(-1)?.itemId }; }
          else if (request.commandName === "session.tree.navigate") {
            if (input.exactLeaf) tree.navigate(input.targetId!); else tree.navigateBefore(input.targetId!);
            result = { snapshot: snapshot(), ...tree.editor(input.targetId!) };
          } else if (request.commandName === "session.resume") {
            sessionId = input.threadId!.replace("thread:", "");
            if (cold) {
              cold = false;
              emit({ kind: "runtime.changed", connection: runtime(), runtimeEpoch: baseSnapshot!.runtimeEpoch });
            }
            result = snapshot(); context.publish();
          }
          emit({ kind: "command.receipt", receipt: { status: "completed", commandName: request.commandName, requestId: request.requestId, observedAt: new Date().toISOString(), result } });
        }
        return { status: "accepted", commandName: request.commandName, requestId: request.requestId, acceptedAt: new Date().toISOString() };
      },
      close: async () => { contexts.delete(context); listeners.clear(); },
    };
  }
  const client = new StudioClientImpl(transport());
  return { client, calls, sessions, streams,
    observeContext: (observer: (sessionId: string | undefined) => void) => { contextObserver = observer; },
    failNext: () => { failNext = true; },
    setStreaming: (running: boolean) => { if (streams.has(REWIND_SOURCE_ID) === running) return; if (running) streams.add(REWIND_SOURCE_ID); else streams.delete(REWIND_SOURCE_ID); for (const context of contexts) if (context.sessionId() === REWIND_SOURCE_ID) { context.publish(); context.stream(running); } },
  };
}
