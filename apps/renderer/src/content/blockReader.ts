import type {
  ContentLocation, ContentOmission, DeferredContentRef, JsonValue, SessionTranscriptReadBlockBase,
  SessionTranscriptReadBlockInput, SessionTranscriptReadBlockResult, ToolProjection,
} from "@omp-studio/studio-protocol";
import { INLINE_BLOCK_BYTES } from "./expandedBlocksCache";

export type OmittedField = {
  location: ContentLocation;
  /** Required for MCP and wrappers whose full data cannot be identified from a shell. */
  toolProjection?: ToolProjection | undefined;
  omission?: ContentOmission | undefined;
  presentation?: "reply" | "replies";
  previousVersion?: string | undefined;
};
export type BlockScope = Pick<SessionTranscriptReadBlockBase, "sessionId" | "agentId" | "childSessionId">;
export type BlockQuery = (input: SessionTranscriptReadBlockInput, signal: AbortSignal) => Promise<SessionTranscriptReadBlockResult>;
export type BlockPage = SessionTranscriptReadBlockResult;
/** A one-shot structured document needs the whole referenced JSON value,
 * even when its escaped representation exceeds the inline display limit. */
export type BlockReadMode = boolean | "complete";

export function parseBlockField(text: string): JsonValue {
  // Legacy references may carry plain text instead of a serialized JSON value.
  try { return JSON.parse(text) as JsonValue; }
  catch { return text; }
}

export function fieldProjection(target: OmittedField) {
  return target.toolProjection ?? target.omission?.ref?.toolProjection;
}

export function permitsProjection(target: OmittedField, current: ToolProjection | undefined) {
  const required = fieldProjection(target);
  if (required === "mcp-summary" || current === "mcp-summary") return false;
  if (required === "mcp-v1" || current === "mcp-v1") return required === current;
  return !target.toolProjection || current === target.toolProjection;
}

/** Source and projection determine whether a mounted reader can survive
 * an authority handoff, even when the public content version is unchanged. */
export function blockReaderKey(scope: string, target: OmittedField) {
  const ref = target.omission?.ref;
  return JSON.stringify([scope, target.location, ref?.version ?? target.previousVersion,
    ref?.source, fieldProjection(target), target.omission?.state]);
}

export function blockCacheKey(scope: string, target: OmittedField, version: string) {
  return JSON.stringify([scope, target.location, version]);
}

export function reference(page: BlockPage): DeferredContentRef {
  const { source, ref, version, totalBytes, part } = page;
  return { source, ref, version, totalBytes, part, ...(page.toolProjection && { toolProjection: page.toolProjection }) };
}

/** A reader owns one in-flight request. A new authority receives a location and
 * the last public version only. A changed version restarts at byte zero. */
export class BlockReader {
  private controller?: AbortController;
  private handle: DeferredContentRef | undefined;
  private version: string | undefined;
  private source: BlockPage["source"] | undefined;

  constructor(private query: BlockQuery, private scope: BlockScope, private target: OmittedField, private onStale?: () => void) {
    this.handle = target.omission?.state === "deferred" ? target.omission.ref : undefined;
    this.version = this.handle?.version ?? target.previousVersion;
    this.source = this.handle?.source;
  }

  currentTarget(): OmittedField {
    return { ...this.target, toolProjection: fieldProjection(this.target), previousVersion: this.version, omission: this.handle && { state: "deferred", ref: this.handle } };
  }

  cancel() { this.controller?.abort(); }
  invalidate() { this.cancel(); this.handle = undefined; }

  private async page(offset: number, signal: AbortSignal): Promise<BlockPage> {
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
        this.onStale?.();
        result = await locate();
      }
    } else result = await locate();
    signal.throwIfAborted();
    // A public version is portable across authorities. It says nothing about
    // which public projection produced this particular slice.
    if (!permitsProjection(this.target, result.toolProjection)) {
      this.handle = undefined;
      throw new Error("Public projection unavailable");
    }
    const changed = this.source && result.source !== this.source;
    this.source = result.source;
    this.handle = reference(result);
    this.version = result.version;
    if (changed && result.offset > 0 && fieldProjection(this.target) === "mcp-v1") {
      const first = await this.page(0, signal);
      return { ...first, restartedFromZero: true as const };
    }
    return result;
  }

  async read(offset: number, inline: BlockReadMode = false) {
    this.cancel();
    const { signal } = this.controller = new AbortController();
    const requested = inline === "complete" ? this.target.omission?.ref : undefined;
    const limit = requested?.totalBytes ?? INLINE_BLOCK_BYTES;
    const next = async (offset: number) => {
      const page = await this.page(offset, signal);
      if (requested && (requested.version !== page.version || page.totalBytes > limit)) {
        throw new Error("Public document changed");
      }
      return page;
    };
    let page = await next(offset);
    if (!inline || page.totalBytes > limit) return page;
    let text = page.text;
    let proof = page.argumentsVerbatim;
    let restarted = false;
    while (page.nextOffset !== undefined) {
      const source = page.source, version = page.version;
      page = await next(page.nextOffset);
      if (!page.argumentsVerbatim || source !== page.source || version !== page.version) proof = undefined;
      if (page.restartedFromZero) {
        if (restarted) throw new Error("Public projection changed repeatedly");
        restarted = true;
      }
      if (page.totalBytes > limit) return page;
      text = page.restartedFromZero ? page.text : text + page.text;
    }
    const { argumentsVerbatim: _sliceEvidence, ...full } = page;
    return { ...full, text, offset: 0, ...(proof && { argumentsVerbatim: proof }) };
  }
}
