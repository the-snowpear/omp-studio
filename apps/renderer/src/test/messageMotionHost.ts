import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { ClientBootstrap, ClientEvent, ClientTransport, ConversationItem, ConversationSubmission } from "@omp-studio/client-contract";
import type { ConversationContentBlock, JsonValue } from "@omp-studio/studio-protocol";

/**
 * Controlled typed transport for the message-motion harness: a full App whose
 * `conversation.submit` answers with a scripted, timed stream (thinking, tool calls,
 * markdown text), so the arrival choreography can be filmed frame by frame.
 * No model or Host I/O.
 */
export const MOTION_SESSION_ID = "message-motion";
export const MOTION_WORKSPACE_ID = "message-motion-workspace";

type ReplyKind = "tools" | "text" | "short";

const text = (value: string): ConversationContentBlock => ({ type: "text", text: value });

function history(zh: boolean): ConversationItem[] {
  const turns: [string, string][] = zh ? [
    ["帮我看一下 composer 的发送流程，消息是在哪里清空输入框的？", "发送入口在 `WorkbenchCanvas` 的 `dispatchPrompt`。带 `clearComposer` 时会先清空输入框，再建立一条「发送中」的本地消息，等 Host 回执后换成正式消息。"],
    ["那流式回复是怎么渲染的？", "流式正文由 `MarkdownText` 渲染：已经稳定的段落冻结，只有尾部那一段跟着增量重新解析，所以长回复也不会每帧重排整篇。"],
  ] : [
    ["Walk me through the composer send flow. Where does the input get cleared?", "The entry is `dispatchPrompt` in `WorkbenchCanvas`. With `clearComposer` it clears the input first, then adds a local Sending row that the Host receipt later replaces with the saved message."],
    ["And how is a streaming reply rendered?", "`MarkdownText` renders it: settled paragraphs freeze and only the tail block is re-parsed on each delta, so a long reply never re-lays out the whole message."],
  ];
  return turns.flatMap(([user, answer], index): ConversationItem[] => [
    { kind: "message", itemId: `motion-user-${index}`, parentId: index ? `motion-assistant-${index - 1}` : null, createdAt: new Date(Date.UTC(2026, 11, 13, 9, index * 2)).toISOString(), role: "user", content: [text(user)] },
    { kind: "message", itemId: `motion-assistant-${index}`, parentId: `motion-user-${index}`, createdAt: new Date(Date.UTC(2026, 11, 13, 9, index * 2 + 1)).toISOString(), role: "assistant", content: [text(answer)] },
  ]);
}

function replyText(zh: boolean, kind: ReplyKind): string {
  if (kind === "short") return zh ? "好的，已经记下了。" : "Got it, noted.";
  return zh
    ? "看完了，消息出场可以分成三段来做：\n\n1. **用户消息**从输入框里浮起来，沿一条弧线落到右侧，背景在途中长成气泡。\n2. **AI 回复**先亮出头像，再让正文像墨水一样一点点显出来。\n3. **工具调用**逐条展开，不打断正在阅读的位置。\n\n```ts\nconst flight = launch(composer, bubble);\nawait flight.finished;\n```\n\n滚动跟随也改成平滑追赶，长回复和连续消息都不会跳。"
    : "Done reading. Message arrivals fall into three parts:\n\n1. **Your message** lifts out of the composer and arcs into place on the right, growing its bubble on the way.\n2. **The reply** shows its avatar first, then the text inks in a little at a time.\n3. **Tool calls** unfold one by one without moving what you are reading.\n\n```ts\nconst flight = launch(composer, bubble);\nawait flight.finished;\n```\n\nFollowing the tail now glides too, so long replies and back-to-back messages never jump.";
}

export function createMessageMotionHost(options: { zh: boolean; empty?: boolean; speed?: number }) {
  const { snapshot: baseSnapshot, stateVersion: _stateVersion, ...base } = structuredClone(contractFixtures.bootstrap);
  const sessionId = MOTION_SESSION_ID;
  const items: ConversationItem[] = options.empty ? [] : history(options.zh);
  const listeners = new Set<(event: ClientEvent) => void>();
  const speed = options.speed ?? 1;
  let cursor = 0;
  let streamSeq = 0;
  let streaming = false;
  let serial = 0;
  let replyKind: ReplyKind = "tools";
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const snapshot = () => ({ ...baseSnapshot!, sessionId: sessionId as never, runtimeId: `runtime:${sessionId}` as never, isStreaming: streaming, isCompacting: false, pendingMessages: 0, pendingInteractions: [], agents: [], jobs: [], stateVersion: (100 + cursor) as never, sessionTitle: options.zh ? "消息动效" : "Message motion" });
  const emit = (event: object) => {
    const value = { ...event, authorityEpoch: base.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString() } as ClientEvent;
    for (const listener of listeners) listener(value);
  };
  const conversation = (update: object) => emit({ kind: "conversation.changed", sessionId, runtimeEpoch: baseSnapshot!.runtimeEpoch, stateVersion: snapshot().stateVersion, streamSeq: ++streamSeq, update });
  const at = (ms: number, run: () => void) => { const timer = setTimeout(() => { timers.delete(timer); run(); }, ms / speed); timers.add(timer); };
  const append = (item: ConversationItem) => { items.push({ ...item, parentId: items.at(-1)?.itemId ?? null } as ConversationItem); return items.at(-1)!; };
  const setStreaming = (next: boolean) => { streaming = next; emit({ kind: "snapshot", snapshot: snapshot() }); };

  /** Schedules an assistant turn. Returns when (in scaled ms) it ends. */
  function reply(turnId: string, start: number, kind: ReplyKind): number {
    let time = start;
    const steps: Array<[number, () => void]> = [];
    const step = (delay: number, run: () => void) => { time += delay; steps.push([time, run]); };
    step(0, () => setStreaming(true));
    if (kind === "tools") {
      const first = `${turnId}-a1`;
      const thought = options.zh ? "先看一下消息行和输入框各自在哪里渲染，再决定动效从哪里接手。" : "First find where the message rows and the composer render, then decide where the motion takes over.";
      step(260, () => conversation({ kind: "conversation.message.started", sessionId, turnId, messageId: first, role: "assistant", createdAt: new Date().toISOString() }));
      for (let index = 0; index < thought.length; index += 6) {
        const delta = thought.slice(index, index + 6);
        step(40, () => conversation({ kind: "conversation.message.delta", sessionId, turnId, messageId: first, blockId: "thinking-0", blockType: "thinking", delta }));
      }
      const calls: Array<[string, string, JsonValue, string]> = [
        ["read", "read-1", { path: "apps/renderer/src/conversation/ConversationItemView.tsx" }, "export function ConversationItemView(…)"],
        ["grep", "grep-1", { pattern: "replaceDraft", path: "apps/renderer/src/workbench" }, "WorkbenchCanvas.tsx:2045: replaceDraft(emptySnapshot())"],
      ];
      for (const [name, id, args, output] of calls) {
        const toolCallId = `${turnId}-${id}`;
        step(220, () => conversation({ kind: "conversation.tool.started", sessionId, turnId, messageId: first, toolCallId, toolName: name, arguments: args, startedAt: new Date().toISOString() }));
        step(520, () => conversation({ kind: "conversation.tool.completed", sessionId, turnId, toolCallId, completedAt: new Date().toISOString(), result: { type: "toolResult", toolCallId, toolName: name, output, isError: false } }));
      }
      step(160, () => {
        const content: ConversationContentBlock[] = [{ type: "thinking", text: thought }];
        for (const [name, id, args, output] of calls) {
          const toolCallId = `${turnId}-${id}`;
          content.push({ type: "toolCall", toolCallId, toolName: name, arguments: args }, { type: "toolResult", toolCallId, toolName: name, output, isError: false });
        }
        const item = append({ kind: "message", itemId: first, parentId: null, createdAt: new Date().toISOString(), role: "assistant", content });
        conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: first, item });
      });
    }
    const second = `${turnId}-a2`;
    const body = replyText(options.zh, kind);
    step(kind === "tools" ? 240 : 380, () => conversation({ kind: "conversation.message.started", sessionId, turnId, messageId: second, role: "assistant", createdAt: new Date().toISOString() }));
    const chunk = options.zh ? 3 : 7;
    for (let index = 0; index < body.length; index += chunk) {
      const delta = body.slice(index, index + chunk);
      step(48, () => conversation({ kind: "conversation.message.delta", sessionId, turnId, messageId: second, blockId: "text-0", blockType: "text", delta }));
    }
    step(140, () => {
      const item = append({ kind: "message", itemId: second, parentId: null, createdAt: new Date().toISOString(), role: "assistant", content: [text(body)] });
      conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: second, item });
      conversation({ kind: "conversation.turn.completed", sessionId, turnId });
      setStreaming(false);
    });
    for (const [when, run] of steps) at(when, run);
    return time;
  }

  const transport: ClientTransport = {
    bootstrap: async () => ({ ...base, conversationSubmit: true, conversationReconcile: true, cursor: String(cursor) as never, runtime: { ...base.runtime, runtimeId: snapshot().runtimeId, runtimeEpoch: baseSnapshot!.runtimeEpoch }, snapshot: snapshot(), stateVersion: snapshot().stateVersion,
      selected: { ...base.selected, workspaceId: MOTION_WORKSPACE_ID as never, sessionId: sessionId as never, threadId: `thread:${sessionId}` as never } } as ClientBootstrap),
    subscribe: (_scope, listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    query: async request => {
      const page = { runtimeEpoch: baseSnapshot!.runtimeEpoch, sessionId, branchLeafId: items.at(-1)?.itemId ?? null, items: [...items], headCursor: "motion" as never, hasMoreBefore: false };
      let result: unknown;
      if (request.queryName === "capabilities.get") result = base.capabilityManifest;
      else if (request.queryName === "projects.list") result = { activeWorkspaceId: MOTION_WORKSPACE_ID, workspaces: [{ workspaceId: MOTION_WORKSPACE_ID, name: "OMP Studio", root: "/omp-studio", active: true, lastOpenedAt: "2026-12-13T09:03:00Z" }] };
      else if (request.queryName === "history.list") result = { entries: [{ historyId: `history:${sessionId}`, threadId: `thread:${sessionId}`, sessionId, title: snapshot().sessionTitle, status: "active", lastActiveAt: "2026-12-13T09:03:00Z", startedAt: "2026-12-13T09:00:00Z", environmentId: base.selected!.environmentId!, messageCount: items.length, cwd: "/omp-studio" }], total: 1 };
      else if (request.queryName === "conversation.outbox.get") result = [];
      else if (request.queryName === "conversation.open") result = { target: { kind: "session", sessionId, conversationSessionId: sessionId }, page, live: { status: "complete", watermark: streamSeq, events: [] } };
      else if (request.queryName === "session.transcript.readPage") result = page;
      else {
        const fixture = (contractFixtures.queryResponses as Record<string, unknown>)[request.queryName];
        if (fixture === undefined) console.warn(`[motion-host] no fixture for ${request.queryName}`);
        return structuredClone(fixture) as never;
      }
      return { ok: true, queryName: request.queryName, result } as never;
    },
    command: async request => {
      if (request.commandName === "conversation.submit" || request.commandName === "core.prompt" || request.commandName === "core.followUp") {
        const submission = request.commandName === "conversation.submit" ? request.input as ConversationSubmission : undefined;
        const prompt = submission?.prompt ?? request.input as ConversationSubmission["prompt"];
        const turnId = `motion-turn-${++serial}`;
        // The Host acknowledges after a beat, so the local Sending row is on screen first.
        at(180, () => {
          const item = append({ kind: "message", itemId: `${turnId}-user`, parentId: null, createdAt: new Date().toISOString(), role: "user", ...(submission && { clientSubmissionId: submission.id }), content: [text(prompt.text)], ...(prompt.richText && { richText: prompt.richText }) });
          conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: item.itemId, item });
          const result = submission ? { id: submission.id, workspaceId: submission.workspaceId, sessionId, itemId: item.itemId, phase: "submitted" } : snapshot();
          emit({ kind: "command.receipt", receipt: { status: "completed", commandName: request.commandName, requestId: request.requestId, observedAt: new Date().toISOString(), result } });
        });
        reply(turnId, 180, replyKind);
      } else {
        at(0, () => emit({ kind: "command.receipt", receipt: { status: "completed", commandName: request.commandName, requestId: request.requestId, observedAt: new Date().toISOString(), result: snapshot() } }));
      }
      return { status: "accepted", commandName: request.commandName, requestId: request.requestId, acceptedAt: new Date().toISOString() };
    },
    close: async () => { listeners.clear(); },
  };
  const client = new StudioClientImpl(transport);
  return {
    client,
    /** Which reply the next prompt gets. */
    setReply: (kind: ReplyKind) => { replyKind = kind; },
    /** A user message that arrives from elsewhere (another window, a queued follow-up). */
    receiveUser: (value: string) => {
      const turnId = `motion-turn-${++serial}`;
      const item = append({ kind: "message", itemId: `${turnId}-user`, parentId: null, createdAt: new Date().toISOString(), role: "user", content: [text(value)] });
      conversation({ kind: "conversation.message.completed", sessionId, turnId, messageId: item.itemId, item });
      return reply(turnId, 0, replyKind);
    },
    stop: () => { for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}
