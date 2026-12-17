import { useEffect, useMemo, useState } from "react";
import type { EditDiffRow } from "./extractChanges";
import { prepareInlineDiff, type InlineMarks, type InlineRequest, type InlineResponse } from "./inlineDiff";

const empty: InlineMarks = new Map();
const pending = new Map<number, (marks: InlineMarks) => void>();
let worker: Worker | undefined;
let nextId = 0;

function release(id: number) {
  pending.delete(id);
  if (pending.size) return;
  worker?.terminate();
  worker = undefined;
}

/** A multi-file card shares one short-lived worker. Cancelling the last file
 * also releases the worker's bounded token cache and any queued work. */
function compareInBackground(changes: InlineRequest["changes"], ready: (marks: InlineMarks) => void) {
  if (!worker) {
    try { worker = new Worker(new URL("./inlineDiff.worker.ts", import.meta.url), { type: "module" }); }
    catch { return; } // Line-level differences are already visible.
    worker.onmessage = ({ data }: MessageEvent<InlineResponse>) => {
      pending.get(data.id)?.(data.marks);
      release(data.id);
    };
    worker.onerror = () => {
      pending.clear();
      worker?.terminate();
      worker = undefined;
    };
  }
  const id = ++nextId;
  pending.set(id, ready);
  worker.postMessage({ id, changes } satisfies InlineRequest);
  return () => release(id);
}

export function useInlineDiff(rows: readonly EditDiffRow[], disabled: boolean): InlineMarks {
  const { changes, marks, key } = useMemo(() => ({ ...prepareInlineDiff(rows, disabled), key: Symbol() }), [rows, disabled]);
  const [completed, setCompleted] = useState<{ key: symbol; marks: InlineMarks }>();
  useEffect(() => {
    if (changes) return compareInBackground(changes, next => setCompleted({ key, marks: next }));
  }, [changes, key]);
  return marks ?? (completed?.key === key ? completed.marks : empty);
}
