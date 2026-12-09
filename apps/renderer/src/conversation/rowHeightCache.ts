/** Cross-mount estimates, partitioned by actual body width, typography and
 * conversation/panel identity. Measurements remain authoritative. All contexts
 * share one bounded LRU, so a resize never clears an entire measured prefix. */
import { sessionSwitchPerformance } from "../sessionSwitchPerformance";

export const MAX_ROW_HEIGHT_ENTRIES = 8192;
export const ROW_WIDTH_BUCKET_PX = 32;
export const DEFAULT_ROW_ESTIMATE = 132;
export type RowHeightContext = {
  readonly width: number;
  readonly typography: string;
  readonly panel: string;
};

const heights = new Map<string, number>();
const contexts = new Map<string, RowHeightContext>();
const MAX_ROW_HEIGHT_CONTEXTS = 128;
export function lastKnownRowHeightContext(panel: string | undefined): RowHeightContext | undefined {
  return panel === undefined ? undefined : contexts.get(panel);
}
export function rememberRowHeightContext(context: RowHeightContext): void {
  if (!(context.width > 0)) return;
  contexts.delete(context.panel);
  contexts.set(context.panel, context);
  if (contexts.size > MAX_ROW_HEIGHT_CONTEXTS) contexts.delete(contexts.keys().next().value!);
}
const unregister = sessionSwitchPerformance.register(() => ({ rowHeightEntries: heights.size, rowHeightContexts: contexts.size }));
import.meta.hot?.dispose(unregister);
function cacheKey(key: string, context?: RowHeightContext): string {
  return JSON.stringify([context?.panel ?? "", context?.typography ?? "", context === undefined ? 0 : Math.round(context.width / ROW_WIDTH_BUCKET_PX), key]);
}
export function rememberRowHeight(key: string, height: number, context?: RowHeightContext): void {
  if (!(height > 0) || !Number.isFinite(height)) return;
  const entry = cacheKey(key, context);
  heights.delete(entry);
  heights.set(entry, height);
  if (heights.size > MAX_ROW_HEIGHT_ENTRIES) heights.delete(heights.keys().next().value!);
}
export function knownRowHeight(key: string | undefined, context?: RowHeightContext): number | undefined {
  if (key === undefined) return undefined;
  const entry = cacheKey(key, context);
  const remembered = heights.get(entry);
  if (remembered === undefined) return undefined;
  heights.delete(entry);
  heights.set(entry, remembered);
  return remembered;
}
export function rowHeightEstimate(key: string | undefined, context?: RowHeightContext): number {
  return knownRowHeight(key, context) ?? DEFAULT_ROW_ESTIMATE;
}
/** Explicit typography invalidation or test reset. Width changes do not call it. */
export function resetRowHeightCache(): void {
  heights.clear();
  contexts.clear();
}
