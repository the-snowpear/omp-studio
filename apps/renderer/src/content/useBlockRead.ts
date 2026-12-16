import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { onAuthorityReset } from "../conversationWorkspace/projectReads";
import { BlockReader, fieldProjection, type BlockPage, type OmittedField } from "./blockReader";
import type { ReadAccess } from "./TranscriptContent";

/** Only mounted readers observe resets. A reset cancels the old request before
 * the new baseline resumes a page, including same-epoch Host reconnections. */
export function useBlockRead(access: ReadAccess, target: OmittedField, onSuccess: (page: BlockPage) => void, onInvalidate?: () => void) {
  const latest = useRef({ access, target, onSuccess, onInvalidate });
  latest.current = { access, target, onSuccess, onInvalidate };
  const ref = target.omission?.ref;
  const id = JSON.stringify([access.key, target.location, ref?.version, ref?.source, fieldProjection(target)]);
  const reader = useMemo(() => new BlockReader(latest.current.access.query, latest.current.access.scope, latest.current.target,
    () => latest.current.onInvalidate?.()), [id]);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const active = useRef<{ offset: number; inline: boolean } | undefined>(undefined);
  const run = useCallback((offset: number, inline: boolean) => {
    const request = { offset, inline };
    active.current = request;
    setState("loading");
    void reader.read(offset, inline).then(page => {
      if (active.current !== request) return;
      request.offset = page.offset;
      setState("idle");
      latest.current.onSuccess(page);
    }, () => {
      if (active.current !== request) return;
      latest.current.onInvalidate?.();
      setState("error");
    });
  }, [reader]);
  const cancel = useCallback(() => {
    active.current = undefined;
    reader.cancel();
    setState("idle");
  }, [reader]);
  useLayoutEffect(() => () => { active.current = undefined; reader.cancel(); }, [reader]);
  const live = useRef(access.live);
  useLayoutEffect(() => {
    const reset = () => {
      reader.invalidate();
      latest.current.onInvalidate?.();
      if (active.current) run(active.current.offset, active.current.inline);
    };
    if (live.current !== access.live) reset();
    live.current = access.live;
    return onAuthorityReset(access.client as StudioClient, reset);
  }, [access.client, access.live, reader, run]);
  // An inline cache hit remains a reader while expanded. Revalidate it on reset.
  const resumeCached = () => { active.current = { offset: 0, inline: true }; };
  return { state, run, cancel, resumeCached, currentTarget: () => reader.currentTarget() };
}
