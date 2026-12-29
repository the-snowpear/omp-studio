import { useI18n } from "../i18n";
import type { ConversationReplayState, HydrateStatus } from "./conversationViewModel";

export type ConversationReplayActionsProps = {
  readonly onResync?: (() => void) | undefined;
  readonly onViewSavedHistory?: (() => void) | undefined;
  readonly onReconnectSession?: (() => void) | undefined;
  readonly reconnectSessionDisabledReason?: string | undefined;
  readonly reconnectingSession?: boolean | undefined;
};

export function ConversationReplayNotice({
  replayState,
  hydrateStatus,
  onResync,
  onViewSavedHistory,
  onReconnectSession,
  reconnectSessionDisabledReason,
  reconnectingSession = false,
}: ConversationReplayActionsProps & {
  readonly replayState: ConversationReplayState | undefined;
  readonly hydrateStatus: HydrateStatus;
}) {
  const { t } = useI18n();
  if (replayState === undefined) return null;

  const resyncing = hydrateStatus === "resyncing";
  const level = replayState.mode === "saved-history" ? "info" : "warning";
  const message =
    replayState.mode === "saved-history"
      ? t("conversationReplay.savedHistoryTitle")
      : replayState.mode === "resync-failed"
        ? t("conversationReplay.resyncFailedTitle")
        : replayState.reason === "missing-tool-frame"
          ? t("conversationReplay.missingToolTitle")
          : t("conversationReplay.limitedTitle");

  const showViewSavedHistory = replayState.mode !== "saved-history" && onViewSavedHistory !== undefined;
  const showReconnect = replayState.mode !== "saved-history" && onReconnectSession !== undefined;
  const showResync = onResync !== undefined;
  const reconnectDisabled = reconnectingSession || resyncing || reconnectSessionDisabledReason !== undefined;

  return (
    <div className={`convo-notice ${level} convo-replay-notice`} role={level === "warning" ? "alert" : "status"}>
      <span>{message}</span>
      {showResync || showViewSavedHistory || showReconnect ? (
        <div className="convo-replay-actions">
          {showResync ? (
            <button type="button" className="btn small outline" disabled={resyncing || reconnectingSession} onClick={onResync}>
              {resyncing
                ? t("conversationReplay.resyncing")
                : replayState.mode === "saved-history"
                  ? t("conversationReplay.returnLive")
                  : t("conversationReplay.resync")}
            </button>
          ) : null}
          {showViewSavedHistory ? (
            <button type="button" className="btn small outline" disabled={resyncing || reconnectingSession} onClick={onViewSavedHistory}>
              {t("conversationReplay.viewSavedHistory")}
            </button>
          ) : null}
          {showReconnect ? (
            <button
              type="button"
              className="btn small outline"
              disabled={reconnectDisabled}
              data-tip={reconnectSessionDisabledReason}
              onClick={onReconnectSession}
            >
              {reconnectingSession ? t("conversationReplay.reconnecting") : t("conversationReplay.reconnectSession")}
            </button>
          ) : null}
        </div>
      ) : null}
      {showReconnect && reconnectSessionDisabledReason ? (
        <span className="convo-replay-hint">{reconnectSessionDisabledReason}</span>
      ) : null}
    </div>
  );
}
