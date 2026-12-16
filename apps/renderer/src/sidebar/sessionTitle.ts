import type { SessionId, WorkspaceId } from "@omp-studio/client-contract";
import { draftTitlePreview } from "../composer/draftSanitize";
import type { ProjectHistoryCache } from "./useProjectHistories";

export const PROVISIONAL_THREAD_TITLE_CODE_POINTS = 20;
export type SessionTitleState = "missing" | "stable";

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
 * authoritative for the live session; cache membership handles a selected
 * history row; the selected/active project values are only fallbacks.
 */
export function workspaceForSession(input: {
  readonly sessionId?: SessionId;
  readonly residentWorkspaceId?: WorkspaceId;
  readonly projectHistoryCache: ProjectHistoryCache;
  readonly selectedWorkspaceId?: WorkspaceId;
  readonly activeWorkspaceId?: WorkspaceId;
}): WorkspaceId | undefined {
  if (input.residentWorkspaceId !== undefined) return input.residentWorkspaceId;
  if (input.sessionId !== undefined) {
    for (const [workspaceId, history] of Object.entries(input.projectHistoryCache)) {
      if (history.model?.entries.some((entry) => entry.sessionId === input.sessionId)) {
        return workspaceId as WorkspaceId;
      }
    }
  }
  return input.selectedWorkspaceId ?? input.activeWorkspaceId;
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
