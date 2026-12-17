import { useCallback, useState, useSyncExternalStore } from "react";
import type { DeferredContentRef } from "@omp-studio/studio-protocol";
import { useTranscriptContent } from "../TranscriptContent";
import { blockCacheKey, fieldProjection, permitsProjection, reference, type BlockReader, type OmittedField } from "../blockReader";
import { expandedBlocksCache, INLINE_BLOCK_BYTES } from "../expandedBlocksCache";
import { useBlockRead } from "../useBlockRead";

type Expansion = {
  reader: BlockReader;
  key: string;
  origin: DeferredContentRef;
  instance: symbol;
  argumentsVerbatim?: true;
};

export type BlockHydrationController = ReturnType<typeof useBlockHydrationController>;

/** The cache holds the only long-lived copy. Execution evidence is scoped to a
 * fresh read and that exact entry instance. A text-only hit never signs input. */
export function useBlockHydrationController(target?: OmittedField, onComplete?: (text: string) => void) {
  const access = useTranscriptContent();
  const ref = target?.omission?.ref;
  const readable = !!(access && target && (!target.omission || target.omission.state === "deferred")
    && fieldProjection(target) !== "mcp-summary");
  const [expansion, setExpansion] = useState<Expansion>();
  const read = useBlockRead(readable ? access : null, target, page => {
    if (!target || !access || !read.reader) return;
    const origin = reference(page);
    if (page.totalBytes > INLINE_BLOCK_BYTES && !onComplete) {
      access.open({ ...target, omission: { state: "deferred", ref: origin } });
      read.cancel();
      return;
    }
    const key = blockCacheKey(access.key, target, page.version);
    if (expansion && expansion.key !== key) expandedBlocksCache.remove(expansion.key);
    const instance = page.totalBytes <= INLINE_BLOCK_BYTES
      ? expandedBlocksCache.put(access.key, key, page.text, origin) : undefined;
    if (onComplete) { onComplete(page.text); return; }
    if (!instance) return;
    const proven = page.argumentsVerbatim && !page.truncated && page.offset === 0 &&
      page.version === ref?.version && page.source === ref.source && target.location.part === "arguments";
    setExpansion({ reader: read.reader, key, origin, instance, ...(proven && { argumentsVerbatim: true }) });
  }, () => {
    if (expansion) expandedBlocksCache.remove(expansion.key);
    setExpansion(undefined);
  });
  const current = expansion?.reader === read.reader ? expansion : undefined;
  const key = current?.key;
  const subscribe = useCallback((notify: () => void) => key ? expandedBlocksCache.subscribe(key, notify) : () => {}, [key]);
  const entry = useSyncExternalStore(subscribe, () => current ? expandedBlocksCache.entry(current.key, current.origin) : undefined, () => undefined);
  const text = entry?.instance === current?.instance ? entry?.text : undefined;
  const large = ref !== undefined && ref.totalBytes > INLINE_BLOCK_BYTES;
  const pending = read.state === "loading";
  const open = () => {
    const latest = read.currentTarget();
    if (latest) access?.open(latest);
  };
  const toggle = () => {
    if (!access || !target || !read.reader) return;
    if (pending || text !== undefined) {
      read.cancel();
      setExpansion(undefined);
      return;
    }
    if (large && !onComplete) { open(); return; }
    const cached = read.currentTarget()?.omission?.ref;
    if (cached && permitsProjection(target, cached.toolProjection)) {
      const key = blockCacheKey(access.key, target, cached.version);
      const hit = expandedBlocksCache.entry(key, cached);
      if (hit) {
        if (onComplete) { onComplete(hit.text); return; }
        read.resumeCached();
        setExpansion({ reader: read.reader, key, origin: cached, instance: hit.instance });
        return;
      }
    }
    read.run(0, onComplete ? "complete" : true);
  };
  return {
    target, readable, large, pending, text, open, toggle, cancel: read.cancel, error: read.state === "error",
    argumentsVerbatim: text !== undefined && current?.argumentsVerbatim === true,
  };
}
