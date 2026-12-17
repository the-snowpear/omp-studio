import type { MouseEvent, PointerEvent } from "react";
import type { ConversationWorkspaceStore } from "../../conversationWorkspace/store";
import type { PathAction } from "../../workbench/types";
import type { DirectoryAction, DirectoryBodyRow, ProjectHeaderRow, UnifiedConversationRow } from "./types";

export type ActionRow = ProjectHeaderRow | DirectoryBodyRow;
export type RowAction = DirectoryAction | PathAction | "history" | "continue" | "discard"
  | "terminal" | "move" | "remove" | "forget";

/** This is the entire document-to-directory interface. The callbacks must
 * resolve the captured row's owner even if another document is now active. */
export interface DirectoryActions {
  readonly workspace?: ConversationWorkspaceStore | undefined;
  readonly desktopReason?: string | undefined;
  readonly loading?: boolean;
  readonly compactPending?: boolean;
  createProject(): void;
  pickProject(): void;
  run(action: RowAction, target: ActionRow): void | Promise<void>;
}

export interface MenuAnchor {
  readonly target: ActionRow;
  readonly trigger: HTMLElement;
  readonly point: { x: number; y: number } | null;
}

export interface DirectoryEvents {
  invoke(action: RowAction, target: ActionRow): void;
  menu(event: MouseEvent<HTMLElement>, target: ActionRow): void;
  press(event: PointerEvent<HTMLElement>, row: UnifiedConversationRow): void;
  toggle(header: ProjectHeaderRow): void;
  fold(row: DirectoryBodyRow): void;
  previewPath(key: string | undefined): void;
}
