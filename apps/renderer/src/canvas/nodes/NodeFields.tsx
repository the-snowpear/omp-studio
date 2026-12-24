import { createContext, useRef } from "react";
import type { CanvasNode, CanvasPort } from "@omp-studio/studio-protocol";
import type { CanvasBuffer } from "../document";
import type { CanvasInputKind } from "../ports";

export const BufferContext = createContext<CanvasBuffer | null>(null);

export type ResizePreview = {
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number | undefined;
  readonly setsH?: boolean;
};

export type ResizeCommit = {
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number;
  readonly setsW: boolean;
  readonly setsH: boolean;
};

export type GenCardHandle = {
  run(): void;
  cancel(): void;
  resume(): void;
  closeJob(): void;
  toggleParams(): void;
  readonly canRun: boolean;
  readonly paramsOpen: boolean;
};

export type VideoCardHandle = {
  captureFrame(): Promise<File | null>;
};

/** Editor actions a node card can call: quick-extend, resize, compare, inspect,
 *  rename, duplicate, remove, and imperative card controls for context menus. */
export type CanvasActions = {
  extend(from: string, kind: CanvasInputKind): void;
  duplicate(ids: readonly string[]): void;
  remove(ids: readonly string[]): void;
  getZoom(): number;
  previewResize(id: string, next: ResizePreview): void;
  commitResize(id: string, next: ResizeCommit): void;
  cancelResize(id: string): void;
  resetSize(id: string, axes?: "w" | "h" | "both"): void;
  inspect(id: string): void;
  renameNode(id: string): void;
  swapCompare(id: string): void;
  disconnectPort(nodeId: string, port: CanvasPort): void;
  registerGen?(id: string, handle: GenCardHandle | null): void;
  registerVideo?(id: string, handle: VideoCardHandle | null): void;
};

export const ActionsContext = createContext<CanvasActions | null>(null);

/** Helper to read an item's effective display title. */
export function nodeTitle(item: CanvasNode, fallback: string): string {
  return item.title?.trim() ? item.title : fallback;
}

export function DraftText({
  value,
  label,
  commit,
  className,
  placeholder,
}: {
  value: string;
  label: string;
  commit(value: string, group: object): void;
  className?: string;
  placeholder?: string;
}) {
  const group = useRef<object | undefined>(undefined);
  return (
    <textarea
      className={className ? `nodrag nowheel ${className}` : "nodrag nowheel"}
      aria-label={label}
      placeholder={placeholder ?? label}
      maxLength={20000}
      value={value}
      spellCheck={false}
      onFocus={() => { group.current ??= {}; }}
      onChange={(e) => {
        group.current ??= {};
        commit(e.currentTarget.value, group.current);
      }}
      onBlur={() => { group.current = undefined; }}
    />
  );
}
