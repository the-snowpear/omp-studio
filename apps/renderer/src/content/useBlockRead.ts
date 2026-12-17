import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { onAuthorityReset } from "../conversationWorkspace/projectReads";
import { BlockReader, blockReaderKey, type BlockPage, type BlockReadMode, type OmittedField } from "./blockReader";
import type { ReadAccess } from "./TranscriptContent";

/** Only mounted readers observe resets. A reset cancels the old request before
 * the new baseline resumes a page, including same-epoch Host reconnections. */
export function useBlockRead(access: ReadAccess | null, target: OmittedField | undefined, onSuccess: (page: BlockPage) => void, onInvalidate?: () => void) {
  const latest = useRef({ access, target, onSuccess, onInvalidate });
  latest.current = { access, target, onSuccess, onInvalidate };
  const ref = target?.omission?.ref;
  const id = access && target ? blockReaderKey(access.key, target) : undefined;
  const legacy = ref || target?.previousVersion ? undefined : target;
  const reader = useMemo(() => {
    const { access, target } = latest.current;
    return access && target ? new BlockReader(access.query, access.scope, target,
      () => latest.current.onInvalidate?.()) : undefined;
  }, [id, legacy]);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const active = useRef<{ offset: number; inline: BlockReadMode } | undefined>(undefined);
  const run = useCallback((offset: number, inline: BlockReadMode) => {
    if (!reader) return;
    const request = { offset, inline };
    active.current = request;
    setState("loading");
    void reader.read(offset, inline).then(page => {
      if (active.current !== request) return;
      if (inline === "complete") active.current = undefined;
      request.offset = page.offset;
      setState("idle");
      latest.current.onSuccess(page);
    }, () => {
      if (active.current !== request) return;
      if (inline === "complete") active.current = undefined;
      latest.current.onInvalidate?.();
      setState("error");
    });
  }, [reader]);
  const cancel = useCallback(() => {
    active.current = undefined;
    reader?.cancel();
    setState("idle");
  }, [reader]);
  useLayoutEffect(() => {
    setState("idle");
    return () => { active.current = undefined; reader?.cancel(); };
  }, [reader]);
  const live = useRef(access?.live);
  useLayoutEffect(() => {
    if (!reader || !access) return;
    const reset = () => {
      reader.invalidate();
      latest.current.onInvalidate?.();
      if (active.current?.inline === "complete") cancel();
      else if (active.current) run(active.current.offset, active.current.inline);
    };
    if (live.current !== access.live) reset();
    live.current = access.live;
    return onAuthorityReset(access.client as StudioClient, reset);
  }, [access?.client, access?.live, reader, run, cancel]);
  // An inline cache hit remains a reader while expanded. Revalidate it on reset.
  const resumeCached = () => { active.current = { offset: 0, inline: true }; };
  return { reader, state, run, cancel, resumeCached, currentTarget: () => reader?.currentTarget() };
}
