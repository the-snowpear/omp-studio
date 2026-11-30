import { createContext, useRef } from "react";
import type { CanvasGenKind } from "@omp-studio/studio-protocol";
import type { CanvasBuffer } from "../document";

export const BufferContext = createContext<CanvasBuffer | null>(null);

/** Editor actions a node card can call: the quick-extend toolbar, duplicate
 *  and remove. Provided by CanvasEditor. */
export type CanvasActions = {
  extend(from: string, kind: CanvasGenKind): void;
  duplicate(ids: readonly string[]): void;
  remove(ids: readonly string[]): void;
};
export const ActionsContext = createContext<CanvasActions | null>(null);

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
