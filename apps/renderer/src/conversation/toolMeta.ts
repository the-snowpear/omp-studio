/** Compatibility exports for conversation consumers. Domain code imports its owner directly. */
export {
  type ToolKind, type ThinkView, KIND_ICON,
  KIND_LABEL, NAME_TO_KIND, xdevToolName,
  toolKind, toolIcon, toolLabel,
  isPathKind, statusLabel,
} from "./tools/registry";
export {
  type SubagentView, type SubagentHubTarget, isRealSubagentId,
  resolveSubagentHubTarget, subagentCardKey, collectAgents,
  parseTaskBrief, taskJobs, saPill,
} from "./subagentMeta";
export {
  resolveToolTextOutput, toolResultFields, type ToolDeclineNotice,
  toolDeclineNotice, toolActionsView, toolWorkTape,
} from "./tools/envelope";
export {
  type ComputerToolMediaItem, computerToolMedia, hasComputerMedia,
  type ComputerFrameRef, type ToolImage, type ToolImages,
  toolImages,
} from "./toolMedia";
export {
  isPlanProposeTool, type PlanProposal, type PlanDocument,
  isPlanArtifactPath, planProposalRawTitle, planProposedContent, planArtifactWriteContent,
  collectLatestPlanDocument, collectPlanProposal,
} from "./planExtraction";
export {
  fileBase, splitDisplayPath, type FileIconMeta,
  stripFileSelector, extractEditInputPaths, resolveFileIconMeta,
  extractFileLineNumber, openableToolFilePath, type ToolHeaderFileTarget,
  toolHeaderFileTarget, toolHeaderFileMeta, toolFilePath,
} from "./filePathMeta";
export {
  jsonNumber, durationText, jsonStringArray,
} from "./tools/values";
export {
  askQuestionText, askFormRows, askAnswer,
  isAskPending,
} from "./askMeta";
export {
  toolTarget, chainItemDetail, type BatchSummary,
  stripMarkdownForSummary, batchSummary,
} from "./tools/batchMeta";
export {
  type EditDiffRow, editDiffRows, editDiffStats,
  type AppliedEditFileResult, type AppliedEditResults, appliedEditResults,
  type CommandFileChange, commandFileChanges, toolDiffStats,
} from "./tools/extractChanges";
export {
  type FileEditKind, type TurnFileChange, CHANGE_NOTE,
  collectTurnFileChanges, hasAssistantText, SESSION_CHANGE_LAST_ID,
  SESSION_CHANGE_SESSION_ID, type SessionChangeTurnKind, type SessionChangeTurn,
  type SessionChangeScope, sessionChangeTurnRanges, sessionChangeTurnIdForRange,
  listSessionChangeTurns, sessionChangeScope, sessionChangeTurnIdForPath,
} from "./turnChanges";
export {
  type TodoStatus, type TodoTask, type TaskProgress,
  type TodoPhaseGroup, groupTodosByPhase, todoPhaseHeadersVisible,
  isTodoPhaseComplete, todoPhaseOpenByDefault, collectLatestTodos,
  todoStepProgress, todoHudVisible, sessionTaskProgress,
} from "./todoState";
