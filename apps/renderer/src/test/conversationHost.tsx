import { render, waitFor } from "@testing-library/react";
import { expect, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { AgentDefinitionsReadModel, ClientBootstrap, ClientContextScope, ClientEvent, ClientTransport, CommandInput, ConversationMessageItem, ModelConfigReadModel, QueryInput, SessionHistoryReadModel, WorkspaceListReadModel } from "@omp-studio/client-contract";
import type { OperatorCommandManifest } from "@omp-studio/studio-protocol";
import { App } from "../App";
import { __resetAppSettingsForTests } from "../settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";

export const selector = "test/chosen";
const clients: StudioClientImpl[] = [];
export async function closeConversationTestClients() {
  for (const client of clients.splice(0)) await client.close();
}

export function host(createReady?: Promise<void>, atomicPreset = true, coldManifest?: OperatorCommandManifest, options?: { legacy?: boolean; planModel?: string; models?: ModelConfigReadModel; agentDefinitions?: AgentDefinitionsReadModel }) {
  const fixture = { ...structuredClone(contractFixtures.bootstrap), ...(!options?.legacy && { conversationSubmit: true as const, conversationReconcile: true as const, conversationCancel: true as const, worktreeLaunch: true as const }) };
  const workspaceId = fixture.residents!.residents[0]!.workspaceId;
  const calls: Array<{ name: string; input: any; sessionId?: string; activeSessionId?: string }> = [];
  const secretPasteSessions: string[] = [];
  const secretMetaReads: QueryInput<"secrets.listMeta">[] = [];
  let namedSecrets: readonly string[] | undefined;
  let contextReady: Promise<void> | undefined;
  let bootstrapReady: Promise<void> | undefined;
  let cancelReady: Promise<void> | undefined;
  const cancelled = new Set<string>();
  const delivered = new Map<string, ConversationMessageItem[]>();
  let history: SessionHistoryReadModel = { entries: [], total: 0 };
  let workspaces: WorkspaceListReadModel = { workspaces: [], activeWorkspaceId: workspaceId };
  let failCommand: string | undefined;
  let beforeModeReceipt: ((rebind: (sessionId: string) => void) => Promise<void> | void) | undefined;
  const modelsResponse = contractFixtures.queryResponses["models.get"];
  if (!modelsResponse.ok) throw new Error("models fixture");
  const models: ModelConfigReadModel = {
    ...modelsResponse.result,
    roles: [{ ...modelsResponse.result.roles[0]!, id: "default", primary: selector },
      ...(options?.planModel ? [{ ...modelsResponse.result.roles[0]!, id: "plan", primary: options.planModel }] : [])],
    availableModels: [{ provider: "test", id: "chosen", selector, name: "Chosen model", reasoning: true, kind: "chat" }],
  };
  const manifest = { ...fixture.capabilityManifest, capabilities: [
    ...fixture.capabilityManifest.capabilities,
    ...["session.model.set", "mode.plan.enter", "mode.vibe.enter", "goal.create", "composer.audio", "composer.attachment.import"].map(id => ({ id, grade: "stable" as const, version: 1, evidence: "test" })),
  ] };
  let fresh = 0;
  let worktreePolicy: "off" | "ask" | "create" | undefined;
  let checkoutReady: Promise<void> | undefined;
  function transport(scope?: ClientContextScope): ClientTransport {
    let current: ClientBootstrap = scope ? (() => {
      const { snapshot, stateVersion, cursor, residents, ...base } = fixture;
      return { ...base, runtime: { status: "unavailable", classification: "unavailable" },
        capabilityManifest: { ...manifest, capabilities: [] },
        selected: { workspaceId, ...(scope.sessionId ? { sessionId: scope.sessionId, threadId: `thread:${scope.sessionId}` as never } : {}) } };
    })() : { ...fixture, capabilityManifest: manifest, cursor: "0" as never, selected: { ...fixture.selected, workspaceId } };
    let cursor = 0;
    let streamSeq = 0;
    const messages: ConversationMessageItem[] = [];
    let worktreeDecision: string | undefined;
    const listeners = new Set<(event: ClientEvent) => void>();
    const emit = (event: object) => {
      const value = { ...event, authorityEpoch: fixture.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString() } as ClientEvent;
      for (const listener of listeners) listener(value);
    };
    const publishModel = (model = selector, preset?: CommandInput<"session.create">, rebindTo?: string) => {
      const sessionId = rebindTo ?? current.snapshot?.sessionId ?? scope?.sessionId ?? `chosen-session-${++fresh}`;
      // A session rebind in this transport keeps the worker and its pending receipts.
      // Only a cold transport needs to establish a new Runtime identity.
      const runtimeId = current.snapshot?.runtimeId ?? `runtime:${sessionId}` as never;
      const snapshot = { ...fixture.snapshot!, sessionId: sessionId as never, runtimeId,
        stateVersion: ((current.snapshot?.stateVersion ?? 0) + 1) as never,
        model: {
          selector: model, provider: "test", id: "chosen",
          thinking: preset?.thinking === "auto" ? "high" : (preset?.thinking ?? "off"),
          ...(preset?.thinking === undefined ? {} : { configuredThinking: preset.thinking }),
        },
        approvalMode: preset?.approvalMode ?? fixture.snapshot!.approvalMode };
      const runtime = { ...fixture.runtime, runtimeId: snapshot.runtimeId, runtimeEpoch: snapshot.runtimeEpoch };
      if (!current.snapshot) emit({ kind: "runtime.changed", connection: runtime });
      current = { ...current, runtime, capabilityManifest: manifest, snapshot, stateVersion: snapshot.stateVersion, cursor: String(cursor) as never };
      emit({ kind: "snapshot", snapshot });
      return snapshot;
    };
    const conversation = (update: object) => emit({ kind: "conversation.changed", sessionId: current.snapshot!.sessionId,
      runtimeEpoch: current.snapshot!.runtimeEpoch, stateVersion: current.snapshot!.stateVersion,
      streamSeq: ++streamSeq, eventSeq: streamSeq, update });
    return {
      bootstrap: async () => {
        if (scope) await bootstrapReady;
        if (scope?.sessionId && delivered.has(scope.sessionId) && !current.snapshot) publishModel();
        return current;
      },
      openContext: async next => { await contextReady; return transport(next); },
      subscribe: (_scope, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
      query: async request => {
        if (request.queryName === "secrets.listMeta" && namedSecrets) {
          const input = request.input as QueryInput<"secrets.listMeta">;
          expect(input.sessionId).toBe(current.snapshot?.sessionId);
          secretMetaReads.push(input);
          return { ok: true, queryName: request.queryName, result: {
            optedIn: input.optIn === true, vaultAvailable: true,
            entries: namedSecrets.map(id => ({ id, createdAt: 1, updatedAt: 1 })),
          } };
        }
        if (request.queryName === "secrets.detectPaste") {
          const { sessionId } = request.input as QueryInput<"secrets.detectPaste">;
          expect(sessionId).toBe(current.snapshot?.sessionId);
          secretPasteSessions.push(sessionId);
          return { ok: true, queryName: request.queryName, result: {
            detected: true, richText: [{ type: "secret", id: "e-paste", n: 1, ephemeral: true }], atoms: [],
          } };
        }
        if (request.queryName === "capabilities.get") return { ok: true, queryName: request.queryName, result: current.capabilityManifest };
        if (request.queryName === "models.get") return { ok: true, queryName: request.queryName, result: options?.models ?? models };
        if (request.queryName === "agents.definitions.get" && options?.agentDefinitions) return { ok: true, queryName: request.queryName, result: options.agentDefinitions };
        const response = structuredClone((contractFixtures.queryResponses as Record<string, unknown>)[request.queryName]) as any;
        if (request.queryName === "composer.preferences.get") response.result["paste.autoFileThreshold"] = 2000;
        if (request.queryName === "composer.attachment.import") {
          calls.push({ name: request.queryName, input: request.input, ...(current.snapshot && { activeSessionId: current.snapshot.sessionId }) });
        }
        if (request.queryName === "commands.getManifest") {
          if (!current.snapshot) response.result = coldManifest ?? { ...response.result, upstreamCommit: "", commands: [] };
          else response.result.commands.push(...["vibe", "plan", "goal"].map(name => ({ ...response.result.commands[0], name, id: `builtin.${name}` })));
        }
        if (request.queryName === "history.list") response.result = history;
        if (request.queryName === "projects.list") response.result = workspaces;
        if (request.queryName === "conversation.open") {
          const target = (request.input as QueryInput<"conversation.open">).target;
          const sessionId = target.kind === "session" ? target.sessionId : target.parentSessionId;
          response.result = { target: { kind: "session", sessionId, conversationSessionId: sessionId },
            page: { ...response.result.page, sessionId, items: [...(delivered.get(sessionId) ?? messages)] },
            live: { status: "complete", watermark: streamSeq, events: [] } };
        }
        if (request.queryName === "session.transcript.readPage") {
          const { sessionId } = request.input as QueryInput<"session.transcript.readPage">;
          response.result = { ...response.result, sessionId, items: [...(delivered.get(sessionId) ?? messages)] };
        }
        return response;
      },
      command: async request => {
        calls.push({ name: request.commandName, input: request.input, ...(scope?.sessionId ? { sessionId: scope.sessionId } : {}), ...(current.snapshot ? { activeSessionId: current.snapshot.sessionId } : {}) });
        if (request.commandName === "session.create") await createReady;
        if (request.commandName === "conversation.submit") {
          const { id, workspaceId, draftId, sessionId, worktree, create, prompt } = request.input as CommandInput<"conversation.submit">;
          const entry = { id, workspaceId, draftId, sessionId, phase: "queued" };
          emit({ kind: "command.receipt", receipt: { requestId: request.requestId, commandName: request.commandName, status: "completed", result: entry, observedAt: new Date().toISOString() } });
          if (worktree?.mode === "create" && checkoutReady) {
            const state = { startedAt: Date.now(), base: worktree.base, sourceBranch: "main", phase: "checking-out", phases: ["preparing", "checking-out"] };
            const publish = (patch: object) => emit({ kind: "conversation.outbox.changed", entry: { ...entry, ...patch } });
            publish({ phase: "launch", launch: { state, actions: ["cancelWorktree", "continueHere"] } });
            void checkoutReady.then(() => {
              const command = calls.find(row => row.name === "conversation.outbox.control" && row.input.id === id);
              if (command?.input.action === "cancelWorktree") return publish({ phase: "cancelled" });
              if (failCommand === "worktrees.session.create") {
                failCommand = undefined;
                return publish({ phase: "failed", error: "The base branch changed." });
              }
              if (failCommand === "workspace.open") {
                failCommand = undefined;
                publish({ phase: "launch", launch: { state: { ...state, phase: "failed" }, actions: ["retryOpening"] } });
                return;
              }
              publish({ phase: "submitted", itemId: "row-" + id, sessionId: command?.input.action === "continueHere" ? "chosen-session-1" : "chosen-session-2" });
            });
            return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
          }
          const fail = failCommand === request.commandName;
          if (fail) failCommand = undefined;
          void Promise.resolve(createReady).then(() => {
            if (cancelled.has(id)) return;
            const bound = sessionId ?? "chosen-session-1";
            const itemId = "row-" + id;
            if (!fail && create?.sessionKind === "chat") {
              const createdAt = new Date().toISOString();
              delivered.set(bound, [
                { kind: "message", itemId, clientSubmissionId: id, createdAt, parentId: null, role: "user", content: [{ type: "text", text: prompt.text }] },
                { kind: "message", itemId: "reply-" + id, createdAt, parentId: itemId, role: "assistant", content: [{ type: "text", text: "Fixture response" }] },
              ]);
            }
            emit({ kind: "conversation.outbox.changed", entry: { ...entry, sessionId: bound,
              ...(!fail && worktreePolicy !== "ask" && { itemId }), phase: fail ? "failed" : worktreePolicy === "ask" ? "worktree" : "submitted",
              ...(fail && { error: "Could not apply preference" }) } });
          });
          return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
        }
        if (request.commandName === "conversation.outbox.control") {
          const { id, action } = request.input as CommandInput<"conversation.outbox.control">;
          if (action === "cancel") {
            await cancelReady;
            cancelled.add(id);
            const previous = calls.find(row => row.name === "conversation.submit" && row.input.id === id)?.input;
            const decision = { id, workspaceId, draftId: previous?.draftId, sessionId: previous?.sessionId, phase: "cancelled" };
            emit({ kind: "conversation.outbox.changed", entry: decision });
            emit({ kind: "command.receipt", receipt: { requestId: request.requestId, commandName: request.commandName,
              status: "completed", result: decision, observedAt: new Date().toISOString() } });
            return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
          }
          if (action === "remove") {
            const removed = { id, workspaceId, phase: "removed" };
            emit({ kind: "conversation.outbox.changed", entry: removed });
            emit({ kind: "command.receipt", receipt: { requestId: request.requestId, commandName: request.commandName,
              status: "completed", result: removed, observedAt: new Date().toISOString() } });
            return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
          }
          if (action === "retryOpening") emit({ kind: "conversation.outbox.changed", entry: { id, workspaceId, itemId: "row-" + id, phase: "submitted", sessionId: "chosen-session-2" } });
        }
        if (["mode.vibe.enter", "mode.plan.enter", "goal.create"].includes(request.commandName)) {
          await beforeModeReceipt?.(id => { publishModel(selector, undefined, id); });
        }
        if (failCommand === request.commandName) {
          failCommand = undefined;
          emit({ kind: "command.receipt", receipt: { requestId: request.requestId, commandName: request.commandName, status: "failed", error: { code: "INVALID_ARGUMENT", message: "Could not apply preference" }, observedAt: new Date().toISOString() } });
          return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
        }
        let result: unknown = request.commandName === "session.create" || request.commandName === "session.resume" || request.commandName === "session.model.set"
          ? publishModel((request.input as { model?: string; selector?: string }).model ?? (request.input as { selector?: string }).selector, atomicPreset ? request.input as CommandInput<"session.create"> : undefined)
          : {};
        if (request.commandName === "worktrees.session.continueHere") worktreeDecision = current.snapshot?.sessionId;
        if (request.commandName === "worktrees.session.startPolicy") {
          result = { result: { eligible: workspaces.activeWorkspaceId === workspaceId && worktreeDecision !== current.snapshot?.sessionId, policy: worktreePolicy } };
        }
        if (request.commandName === "worktrees.session.create") {
          await checkoutReady;
          result = { result: { workspaceId: "isolated", worktree: { id: "wt", directory: "~/wt", branch: "wt/example" } } };
        }
        if (request.commandName === "worktrees.session.create.status") result = { result: { ...request.input, phase: "checking-out" } };
        if (request.commandName === "workspace.open" && worktreePolicy) {
          const isolated = "isolated" as typeof workspaceId;
          workspaces = { activeWorkspaceId: isolated, workspaces: [{ workspaceId: isolated, name: "Worktree", active: true, lastOpenedAt: "2026-12-01T00:00:00.000Z" }] };
          result = workspaces;
          const { snapshot: _, ...cold } = current;
          current = { ...cold, selected: { workspaceId: isolated } };
        }
        if (request.commandName === "session.thinking.set" || request.commandName === "permissions.mode.set") {
          const snapshot = current.snapshot!;
          const active = {
            ...snapshot,
            stateVersion: (snapshot.stateVersion + 1) as typeof snapshot.stateVersion,
          };
          if (request.commandName === "session.thinking.set") {
            const { level } = request.input as CommandInput<"session.thinking.set">;
            if (active.model) active.model = {
              ...active.model, configuredThinking: level, thinking: level === "auto" ? "high" : level,
            };
            result = active;
          } else {
            const { mode } = request.input as CommandInput<"permissions.mode.set">;
            active.approvalMode = mode;
            result = { mode, syncStatus: "complete", appliedSessions: 1, failedSessions: 0 };
          }
          current = { ...current, snapshot: active, stateVersion: active.stateVersion };
          emit({ kind: "snapshot", snapshot: active });
        }
        if (request.commandName === "operator.invoke") {
          const { commandId, arguments: title } = request.input as CommandInput<"operator.invoke">;
          if (commandId === "builtin.rename") result = { snapshot: { ...current.snapshot!, sessionTitle: title } };
        }
        if (request.commandName === "core.prompt") {
          const sessionId = current.snapshot!.sessionId, turnId = `turn:${messages.length}`;
          const streaming = (value: boolean) => {
            const snapshot = { ...current.snapshot!, isStreaming: value, stateVersion: (current.snapshot!.stateVersion + 1) as never };
            current = { ...current, snapshot, stateVersion: snapshot.stateVersion };
            emit({ kind: "snapshot", snapshot });
          };
          const message = (role: "user" | "assistant", text: string) => {
            const item: ConversationMessageItem = { kind: "message", itemId: `message:${messages.length}`, parentId: messages.at(-1)?.itemId ?? null,
              createdAt: new Date().toISOString(), role, content: [{ type: "text", text }] };
            messages.push(item);
            conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: item.itemId, item });
          };
          streaming(true);
          message("user", (request.input as { text: string }).text);
          setTimeout(() => {
            message("assistant", "Fixture response");
            conversation({ kind: "conversation.turn.completed", sessionId, turnId });
            streaming(false);
          }, 64);
        }
        emit({ kind: "command.receipt", receipt: { requestId: request.requestId, commandName: request.commandName, status: "completed", result, observedAt: new Date().toISOString() } });
        return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
      },
      close: async () => { listeners.clear(); },
    };
  }
  const client = new StudioClientImpl(transport());
  clients.push(client);
  return {
    client, calls, workspaceId, secretPasteSessions, secretMetaReads,
    enableWorktreeStart(policy: "off" | "ask" | "create", pending?: Promise<void>) {
      worktreePolicy = policy;
      checkoutReady = pending;
      for (const id of ["worktrees.session.startPolicy", "worktrees.session.create", "worktrees.session.create.status", "worktrees.session.create.cancel"]) {
        manifest.capabilities.push({ id, grade: "stable", version: 1, evidence: "test" });
      }
    },
    setNamedSecrets: (ids: readonly string[]) => { namedSecrets = ids; },
    delayCancellation: (pending: Promise<void>) => { cancelReady = pending; },
    delayContext: (pending: Promise<void>) => { contextReady = pending; },
    delayBootstrap: (pending: Promise<void>) => { bootstrapReady = pending; },
    setHistory: (next: SessionHistoryReadModel) => { history = next; },
    setWorkspaces: (next: WorkspaceListReadModel) => { workspaces = next; },
    onBeforeModeReceipt: (work: NonNullable<typeof beforeModeReceipt>) => { beforeModeReceipt = work; },
    failNextCommand: (name: string) => { failCommand = name; },
  };
}
export async function mount(client: StudioClientImpl, options: { language?: "zh" | "en"; preview?: boolean; marks?: boolean } = {}) {
  localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview ? "1" : "0");
  if (options.preview) window.history.replaceState(null, "", `/?preview=1${options.marks === false ? "&marks=off" : ""}`);
  __resetAppSettingsForTests(JSON.stringify({ language: options.language ?? "en", restoreLastSession: false, startupPage: "workbench" }));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLElement.prototype.scrollIntoView = vi.fn();
  HTMLElement.prototype.scrollTo = vi.fn();
  render(<App client={client} />);
  await waitFor(() => expect(document.querySelector("#workbench")).not.toBeNull());
  await waitFor(() => expect(document.querySelector('.cw-document [aria-busy="true"]#appRoot')).toBeNull());
}
