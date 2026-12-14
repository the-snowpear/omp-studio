import type {
  ContentLocation, ContentOmission, DeferredContentRef, SessionTranscriptReadBlockBase,
  SessionTranscriptReadBlockInput, SessionTranscriptReadBlockResult,
} from "@omp-studio/studio-protocol";
import { INLINE_BLOCK_BYTES } from "./expandedBlocksCache";

export type OmittedField = {
  location: ContentLocation;
  omission?: ContentOmission | undefined;
  presentation?: "reply" | "replies";
  previousVersion?: string | undefined;
};
export type BlockScope = Pick<SessionTranscriptReadBlockBase, "sessionId" | "agentId" | "childSessionId">;
export type BlockQuery = (input: SessionTranscriptReadBlockInput, signal: AbortSignal) => Promise<SessionTranscriptReadBlockResult>;
export type BlockPage = SessionTranscriptReadBlockResult;

function reference(page: BlockPage): DeferredContentRef {
  const { source, ref, version, totalBytes, part } = page;
  return { source, ref, version, totalBytes, part };
}

/** A reader owns one in-flight request. A new authority receives a location and
 * the last public version only. A changed version restarts at byte zero. */
export class BlockReader {
  private controller?: AbortController;
  private handle: DeferredContentRef | undefined;
  private version: string | undefined;

  constructor(private query: BlockQuery, private scope: BlockScope, private target: OmittedField) {
    this.handle = target.omission?.state === "deferred" ? target.omission.ref : undefined;
    this.version = this.handle?.version ?? target.previousVersion;
  }

  currentTarget(): OmittedField {
    return { ...this.target, previousVersion: this.version, omission: this.handle && { state: "deferred", ref: this.handle } };
  }

  cancel() { this.controller?.abort(); }
  invalidate() { this.cancel(); this.handle = undefined; }

  private async page(offset: number, signal: AbortSignal) {
    const { handle, version } = this;
    const base = { ...this.scope, offset, maxEncodedBytes: 96 * 1024 };
    const locate = () => this.query({ ...base, relocate: { ...this.target.location, ...(version && { previousVersion: version }) } }, signal);
    let result: BlockPage;
    if (handle) {
      try {
        result = await this.query({ ...base, ref: handle.ref, version: handle.version }, signal);
      } catch (cause) {
        signal.throwIfAborted();
        const code = (cause as { code?: string })?.code;
        if (code !== "CURSOR_STALE" && code !== "STALE_EPOCH" && code !== "STATE_VERSION_CONFLICT" &&
          code !== "CAPABILITY_UNAVAILABLE" && code !== "RESYNC_REQUIRED") throw cause;
        this.handle = undefined;
        result = await locate();
      }
    } else result = await locate();
    signal.throwIfAborted();
    this.handle = reference(result);
    this.version = result.version;
    return result;
  }

  async read(offset: number, inline = false) {
    this.cancel();
    const { signal } = this.controller = new AbortController();
    let page = await this.page(offset, signal);
    if (!inline || page.totalBytes > INLINE_BLOCK_BYTES) return page;
    let text = page.text;
    while (page.nextOffset !== undefined) {
      page = await this.page(page.nextOffset, signal);
      if (page.totalBytes > INLINE_BLOCK_BYTES) return page;
      text = page.restartedFromZero ? page.text : text + page.text;
    }
    return { ...page, text, offset: 0 };
  }
}
