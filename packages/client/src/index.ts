/**
 * @omp-studio/client
 *
 * Platform-neutral product client: reducer, StudioClientImpl and the
 * in-process memory transport. No Node or Electron imports anywhere in
 * `src`; the Renderer receives `StudioClient` only.
 */

export { createBrowserClockAndIds, type ClientClockAndIds } from "./clock.js";
export { CLIENT_CLOSED_ERROR, toClientError } from "./errors.js";
export {
  createInitialClientState,
  isSensitiveCommand,
  reduceClientState,
  COMMAND_STATE_TERMINAL_CAP,
  RESYNC_REQUIRED_ERROR,
  type ClientAction,
  type ClientConnectionState,
  type ClientEntitiesState,
  type ClientState,
  type ClientUiState,
  selectBtwSnapshot,
  selectSessionTelemetry,
} from "./reducer.js";
export { StudioClientImpl } from "./studio-client.js";
export { MemoryClientTransport, type MemoryTransportHandlers } from "./memory-transport.js";
export { eventMatchesScope } from "@omp-studio/client-contract";
export {
  isComposerTerminal,
  selectComposerReceipt,
  selectComposerTerminal,
  type ComposerReceiptView,
} from "./receipt-selectors.js";

export { promptImagePlan, submitPromptWithImages } from "./prompt-images.js";

export { launchDraftWorktree, WorktreeCancelled, type DraftWorktreeChoice, type WorktreeLaunchOptions } from "./worktree-launch.js";
