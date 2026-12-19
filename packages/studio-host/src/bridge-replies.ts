import {
  FrameCodecError, FrameDecoder, STUDIO_REPLY_LIMITS, type DecodedFrame, type FrameHeader, type StudioReplyPart,
} from "@omp-studio/studio-protocol";

/** Parts of one authenticated reply are adjacent, including across a switch to the snapshot listener. */
export class BridgeReplyDecoder extends FrameDecoder {
  replyParts = false;
  #pending?: { header: FrameHeader; chunks: Buffer[]; length: number } | undefined;

  override push(chunk: Uint8Array): DecodedFrame[] {
    const frames = super.push(chunk);
    if (!this.replyParts) return frames;
    const complete: DecodedFrame[] = [];
    for (const frame of frames) {
      const part = frame.body as StudioReplyPart | null;
      if (part?.type !== "studio.reply.part") {
        if (this.#pending) throw new FrameCodecError("Interrupted Studio reply");
        complete.push(frame);
        continue;
      }
      const reply = this.#pending ??= { header: frame.header, chunks: [], length: 0 };
      if (reply.header.runtimeEpoch !== frame.header.runtimeEpoch || reply.header.frameId !== frame.header.frameId ||
          part.offset !== reply.length || typeof part.data !== "string" || typeof part.final !== "boolean") {
        throw new FrameCodecError("Unexpected Studio reply part");
      }
      const bytes = Buffer.from(part.data, "base64");
      const { partBytes, maxBytes } = STUDIO_REPLY_LIMITS;
      if (!bytes.length || bytes.length > partBytes || (!part.final && bytes.length !== partBytes) ||
          reply.length + bytes.length > maxBytes) throw new FrameCodecError("Invalid Studio reply length");
      reply.chunks.push(bytes);
      reply.length += bytes.length;
      if (!part.final) continue;
      this.#pending = undefined;
      const body = JSON.parse(Buffer.concat(reply.chunks, reply.length).toString("utf8")) as unknown;
      complete.push({ header: { ...reply.header, bodyLength: reply.length }, body });
    }
    return complete;
  }
}
