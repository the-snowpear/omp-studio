import { DEFAULT_CHAT_SYSTEM_PROMPT, type ChatSystemPromptConfig, type ContextCategoryId, type ContextEntrySummary, type ContextViewIndex, type SessionId, type SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { getPreviewConversationTree, previewChatSystemPrompt } from "./conversationFixtures";

export function previewChatInspector(threadId: string | undefined, config: ChatSystemPromptConfig | undefined, zh: boolean) {
  const rows = new Map<ContextCategoryId, ContextEntrySummary[]>();
  const add = (category: ContextCategoryId, label: string, text: string) => {
    if (!text) return;
    const entries = rows.get(category) ?? [];
    entries.push({ id: `chat/${category}/${entries.length}`, label, tokens: Math.ceil(text.length / 4),
      bytes: new TextEncoder().encode(text).length, preview: text });
    rows.set(category, entries);
  };
  const prompt = config ?? previewChatSystemPrompt(threadId, zh);
  if (prompt?.mode !== "none") add("system-prompt", zh ? "系统提示词" : "System prompt", prompt?.text ?? DEFAULT_CHAT_SYSTEM_PROMPT);
  for (const item of threadId && threadId !== "t0" ? getPreviewConversationTree(threadId, zh).page().items : []) {
    if (item.kind !== "message" || item.role !== "assistant" && item.role !== "user") continue;
    add(item.role === "user" ? "user-messages" : "assistant-messages", item.role === "user" ? (zh ? "用户" : "User") : (zh ? "助手" : "Assistant"),
      item.content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n"));
  }
  const category = (id: ContextCategoryId, label: string) => {
    const entries = rows.get(id) ?? [];
    return { id, label, entries: entries.length, tokens: entries.reduce((total, entry) => total + entry.tokens, 0) };
  };
  const system = category("system-prompt", "System Prompt");
  const user = category("user-messages", "User Messages");
  const assistant = category("assistant-messages", "Assistant Messages");
  const categories = [system, user, assistant];
  const contextWindow = 128_000;
  const usedTokens = categories.reduce((n, category) => n + category.tokens, 0);
  const index: ContextViewIndex = { sessionId: threadId ?? "chat-draft", snapshotId: "preview-chat-context",
    capturedAt: "2026-10-28T10:00:00Z", contextWindow, usedTokens, freeTokens: contextWindow - usedTokens,
    contextTokensSource: "estimate", bufferTokens: 0, thresholdTokens: null, savedTokens: 0, truncated: false, categories };
  const systemPromptTokens = system.tokens;
  const context: NonNullable<SessionTelemetrySnapshot["context"]> = { contextWindow, usedTokens, percent: usedTokens / contextWindow * 100,
    anchored: false, systemPromptTokens, messagesTokens: usedTokens - systemPromptTokens, systemToolsTokens: 0, systemContextTokens: 0, skillsTokens: 0 };
  const input = user.entries ? system.tokens + user.tokens : 0;
  const output = assistant.tokens;
  const telemetry: SessionTelemetrySnapshot = { sessionId: index.sessionId as SessionId, capturedAt: index.capturedAt,
    tokens: { input, output, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, total: input + output }, context };
  return { rows, index, context, telemetry };
}
