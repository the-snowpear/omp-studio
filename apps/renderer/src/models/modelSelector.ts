import { SESSION_THINKING_SELECTORS, type SessionThinkingSelector } from "@omp-studio/client-contract";
import type { StudioSpeed } from "@omp-studio/studio-protocol";

/** Mirrors native literal-ID-first precedence; never strips suffixes before catalog lookup. */
export function resolveModelSelector<T extends { selector: string; id: string }>(selector: string, models: readonly T[]): { model: T; thinking?: SessionThinkingSelector; speed?: StudioSpeed } | undefined {
  const find = (value: string) => models.find(row => row.selector.toLowerCase() === value.toLowerCase() || row.id.toLowerCase() === value.toLowerCase());
  const wanted = selector.trim();
  const literal = find(wanted);
  if (literal) return { model: literal };
  let base = wanted;
  let speed: StudioSpeed | undefined;
  const speedValue = (value: string) => value === "std" ? "normal" : value === "fast" || value === "ultrafast" || value === "slow" ? value : undefined;
  const thinkingValue = (value: string) => SESSION_THINKING_SELECTORS.includes(value as SessionThinkingSelector) ? value as SessionThinkingSelector : undefined;
  const last = base.lastIndexOf(":");
  if (last > 0) {
    const tail = base.slice(last + 1);
    speed = speedValue(tail);
    if (speed) base = base.slice(0, last);
    else {
      const previous = base.lastIndexOf(":", last - 1);
      const inner = previous > 0 && thinkingValue(tail) ? speedValue(base.slice(previous + 1, last)) : undefined;
      if (inner) { speed = inner; base = `${base.slice(0, previous)}:${tail}`; }
    }
  }
  const exactBase = find(base);
  if (exactBase) return { model: exactBase, ...(speed ? { speed } : {}) };
  const colon = base.lastIndexOf(":");
  const thinking = colon > 0 ? thinkingValue(base.slice(colon + 1)) : undefined;
  const model = thinking ? find(base.slice(0, colon)) : undefined;
  return model ? { model, ...(thinking ? { thinking } : {}), ...(speed ? { speed } : {}) } : undefined;
}
