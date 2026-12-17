import type {
  ClientError,
  ConversationTranscriptPage,
  ConversationTranscriptReadPage,
  RuntimeEpoch,
  SessionId,
  StudioClient,
} from "@omp-studio/client-contract";

export type ConversationIdentity = {
  readonly runtimeEpoch?: RuntimeEpoch;
  readonly sessionId: SessionId;
  readonly transcriptRevision?: string;
};

/** Narrow data-plane surface used by the target-scoped conversation store. */
export type ConversationClient = Pick<StudioClient, "query" | "subscribe">;

export function asConversationClient(client: StudioClient): ConversationClient {
  return client;
}

export function asClientError(cause: unknown): ClientError {
  const value = cause as { code?: unknown; message?: unknown } | null;
  if (value && typeof value.code === "string" && typeof value.message === "string") {
    return { code: value.code as ClientError["code"], message: value.message };
  }
  return {
    code: "TRANSPORT_ERROR",
    message: cause instanceof Error && cause.message ? cause.message : "Unknown conversation client error",
  };
}

export function isStaleCursorError(error: { code?: string; message?: string }): boolean {
  if (error.code === "CURSOR_STALE" || error.code === "RESYNC_REQUIRED" || error.code === "STALE_EPOCH" || error.code === "INVALID_ARGUMENT") return true;
  return /stale|cursor/i.test(error.message ?? "");
}

export function identityKey(identity: ConversationIdentity | null): string {
  return identity
    ? `${identity.sessionId}:${identity.runtimeEpoch === undefined ? "archive" : String(identity.runtimeEpoch)}:${identity.transcriptRevision ?? ""}`
    : "";
}

export type { ConversationTranscriptPage, ConversationTranscriptReadPage };
