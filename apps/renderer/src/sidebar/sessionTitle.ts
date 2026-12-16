import type { SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { draftTitlePreview } from "../composer/draftSanitize";

const DEFAULT_SESSION_TITLES = new Set(["未命名会话", "untitled session"]);

export function isPlaceholderSessionTitle(title: string | undefined): boolean {
  const normalized = title?.replace(/\s+/gu, " ").trim();
  return !normalized || DEFAULT_SESSION_TITLES.has(normalized.toLowerCase());
}

/** Display fallback only. The Runtime still owns the saved session name. */
export const provisionalThreadTitle = draftTitlePreview;

export function sidebarThreadTitle(
  entry: { readonly sessionId?: SessionId; readonly title?: string },
  provisional: { readonly sessionId: SessionId; readonly title: string } | undefined,
  untitledTitle = "",
  liveTitle?: string,
): string {
  if (liveTitle && !isPlaceholderSessionTitle(liveTitle)) return liveTitle.trim();
  if (entry.title && !isPlaceholderSessionTitle(entry.title)) return entry.title;
  if (provisional && entry.sessionId === provisional.sessionId) return provisional.title;
  return entry.title ?? untitledTitle;
}

/**
 * Resolve the workspace that owns a session mutation.  Resident identity is
 * authoritative for the live session. A catalog match is scoped to a target.
 */
export function workspaceForSession(input: {
  readonly residentWorkspaceId?: WorkspaceId | undefined;
  readonly catalogWorkspaceId?: WorkspaceId | undefined;
  readonly selectedWorkspaceId?: WorkspaceId | undefined;
  readonly activeWorkspaceId?: WorkspaceId | undefined;
}): WorkspaceId | undefined {
  return input.residentWorkspaceId ?? input.catalogWorkspaceId ?? input.selectedWorkspaceId ?? input.activeWorkspaceId;
}

/** A history row is only a view until its Runtime is selected. Mutations must
 * resume that viewed session instead of falling through to another live one. */
export function renameNeedsSessionResume(input: {
  readonly hasViewedHistory: boolean;
  readonly viewedSessionId?: SessionId;
  readonly liveSessionId?: SessionId;
}): boolean {
  return input.hasViewedHistory
    && (input.viewedSessionId === undefined || input.viewedSessionId !== input.liveSessionId);
}
