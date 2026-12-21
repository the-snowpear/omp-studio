import type { FileOpener } from "../../../desktop/src/workspace-shell-shared";
import type { FileMenuAction, FileMenuTarget } from "../menus";

export type LineRange = readonly [number, number];
export type InsertOutcome = "inserted" | "cancelled" | "blocked" | "failed";
export type ContextInsert =
  | { kind: "location"; path: string; label: string; lines?: LineRange | undefined; targetId: string | null }
  | { kind: "selection"; name: string; lines: LineRange; text: string; revision: number; source: "draft" | "disk"; targetId: string | null };
export type ContextDestination = {
  owner: string; title: string; targetId: string | null; workspaceId: string | undefined;
};

/** Shell and Composer actions the workbench lends to file windows; absent in harnesses, where the items stay disabled. */
export interface FileViewerActions {
  destination(): ContextDestination | undefined;
  /** Installed editors for 「打开方式」; local files only. */
  openers: readonly FileOpener[];
  runShell(workspaceId: string, action: FileMenuAction, target: FileMenuTarget, targetId?: string | null): void;
  openProjectPath?(path: string, targetId: string | null): Promise<void>;
  revealInExplorer?(workspaceId: string, path: string): void;
  /** A single guarded Composer edit. No save or submit. */
  addContext(input: ContextInsert, current?: () => boolean): Promise<InsertOutcome>;
}
