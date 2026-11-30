import { createContext, useEffect, useState } from "react";
import type { CanvasBuffer } from "../document";
export const BufferContext = createContext<CanvasBuffer | null>(null);
export function DraftText({
  value,
  label,
  commit,
}: {
  value: string;
  label: string;
  commit(value: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <textarea
      className="nodrag nowheel"
      aria-label={label}
      placeholder={label}
      maxLength={20000}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) commit(draft);
      }}
    />
  );
}
