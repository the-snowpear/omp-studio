import type { WorkspaceId } from "./ids";

export type SessionKind = "agent" | "chat";

export type ChatSystemPromptMode = "default" | "custom" | "none";

export interface ChatSystemPromptConfig {
  readonly mode: ChatSystemPromptMode;
  /** Custom prompt text after trimming, at most 32 KiB of UTF-8. */
  readonly text?: string;
}

export const CHAT_SYSTEM_PROMPT_MAX_BYTES = 32 * 1024;

export const DEFAULT_CHAT_SYSTEM_PROMPT =
  "You are a helpful conversational assistant in a tool-free chat session. You do not have access to local files, a shell, or external tools unless the user explicitly attaches content to the message. Answer directly and concisely.";

/** Reserved identity for the local Host's lazily created Chat workspace. */
export const CHAT_WORKSPACE_ID = "studio-chat" as WorkspaceId;
