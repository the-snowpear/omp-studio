import { useState } from "react";
import type { JsonValue } from "@omp-studio/client-contract";

/** Only expanded branches mount their children; large eval values stay readable. */
export function JsonTree({ value, label, initialOpen = true }: { value: JsonValue; label?: string; initialOpen?: boolean }) {
  const [open, setOpen] = useState(initialOpen);
  if (value === null || typeof value !== "object") {
    const kind = value === null ? "null" : typeof value;
    return (
      <div className="json-tree-leaf">
        {label !== undefined ? <span className="json-tree-key">{label}: </span> : null}
        <span className={`json-val-${kind}`}>{JSON.stringify(value)}</span>
      </div>
    );
  }
  const count = Array.isArray(value) ? value.length : Object.keys(value).length;
  return <details className="json-tree" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{label !== undefined ? `${label}: ` : ""}{Array.isArray(value) ? `[${count}]` : `{${count}}`}</summary>
    {open ? <div className="json-tree-children">
      {Array.isArray(value) ? <ArrayItems values={value} start={0} end={value.length} />
        : Object.entries(value).map(([key, child]) => <JsonTree key={key} label={key} value={child} initialOpen={false} />)}
    </div> : null}
  </details>;
}

const RANGE_SIZE = 50;
const ROW_SIZE = 10;
type RangeProps = { values: readonly JsonValue[]; start: number; end: number };

function shortValue(value: JsonValue) {
  if (Array.isArray(value)) return `[${value.length}]`;
  if (value !== null && typeof value === "object") return "{…}";
  return typeof value === "string" && value.length > 20 ? JSON.stringify(value.slice(0, 20) + "…") : JSON.stringify(value);
}

function ArrayRange({ values, start, end }: RangeProps) {
  const [open, setOpen] = useState(false);
  const preview = values.slice(start, Math.min(start + 3, end)).map(shortValue);
  return <details className="json-range" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>[{start}–{end - 1}] <span>{preview.join(", ")}{end - start > 3 ? " …" : ""}</span></summary>
    {open ? <ArrayItems values={values} start={start} end={end} /> : null}
  </details>;
}

function ArrayItems({ values, start, end }: RangeProps) {
  const count = end - start;
  if (count > RANGE_SIZE) {
    // Bound both the number of summaries and the number of mounted values per level.
    let size = RANGE_SIZE;
    while (count > size * RANGE_SIZE) size *= RANGE_SIZE;
    return Array.from({ length: Math.ceil(count / size) }, (_, i) => {
      const offset = start + i * size;
      return <ArrayRange key={offset} values={values} start={offset} end={Math.min(offset + size, end)} />;
    });
  }
  const items = values.slice(start, end);
  if (count < ROW_SIZE || items.some(value => value !== null && typeof value === "object")) {
    return items.map((value, index) => <JsonTree key={index} label={String(start + index)} value={value} initialOpen={false} />);
  }
  if (items.every(value => typeof value === "boolean")) {
    const minority = items.filter(Boolean).length <= count / 2;
    const indices = items.flatMap((value, index) => value === minority ? [start + index] : []);
    return <div className="json-bools">
      <span className="json-tree-key">[{start}–{end - 1}]</span>
      <span className="json-bits" aria-label={items.join(", ")}>{items.map(value => value ? "■" : "□").join("")}</span>
      <span>{String(minority)} × {indices.length}{indices.length ? `  [${indices.join(", ")}]` : ""}</span>
    </div>;
  }
  return Array.from({ length: Math.ceil(count / ROW_SIZE) }, (_, i) => {
    const at = i * ROW_SIZE;
    return <div key={at} className="json-row">
      <span className="json-tree-key">[{start + at}]</span>
      <span>{items.slice(at, at + ROW_SIZE).map(value => JSON.stringify(value)).join(", ")}</span>
    </div>;
  });
}
