import { randomUUID } from "node:crypto";
import type { Writable } from "node:stream";
import { encodeFrame, FrameDecoder, type RuntimeEpoch } from "@omp-studio/studio-protocol";
import { desktopText } from "../desktop-language-shared.js";

export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const SLICE_BYTES = 64 * 1024;
export const BULK_SLOTS = 4;
export const REQUEST_SLOTS = 64;
export const CONTROL_SLOTS = 8;
export const WAITING_BYTES = 4 * 1024 * 1024;
const WRITE_LIMIT = 32 * 1024 * 1024 - WAITING_BYTES;
const CONTROL_RESERVE = 4 * 1024 * 1024;
const lanes = ["control", "normal", "bulk"] as const;
export type Lane = typeof lanes[number];

const bulkReads = new Set([
  "session.transcript.readPage", "session.transcript.readBlock", "session.transcript.read", "agent.conversation.read",
  "conversation.image.stage", "workspace.file.readText", "fs.file.readText", "workspace.file.readChunk", "fs.file.readChunk", "artifacts.append", "artifacts.readText",
  "terminals.list", "evaluations.rows",
]);
const controls = new Set([
  "ping", "hello", "identity", "control.take", "control.release", "shutdown", "desktop.detach",
  "core.abort", "interaction.respond", "permissions.mode.set", "conversation.outbox.control",
  "conversation.outbox.get", "worktrees.session.create.cancel", "worktrees.session.create.status",
]);

/** Desktop host.call and SSH root/context envelopes share the same policy. */
export function trafficOperation(method: string, raw: unknown) {
  const call = raw as { action?: string; input?: unknown; contextId?: string } | null;
  const operation = method === "host.call" ? call?.action : method;
  const request = (method === "host.call" || call?.contextId ? call?.input : raw) as
    { queryName?: string; commandName?: string } | undefined;
  return operation === "query" ? request?.queryName : operation === "command" ? request?.commandName : operation;
}

export function trafficLane(method: string, raw: unknown): Lane {
  const name = trafficOperation(method, raw);
  return name && controls.has(name) ? "control" : name && bulkReads.has(name) ? "bulk" : "normal";
}

export function wireFrame(message: unknown) {
  return encodeFrame(randomUUID(), 1 as RuntimeEpoch, message, MAX_FRAME_BYTES);
}
export type Fragment = { type: "fragment"; lane: Lane; data: string; last: boolean };
type Packet = { frame: Buffer; offset: number; sliced: boolean; written: (() => void) | undefined };

/** One bounded physical write at a time. Between slices control wins. An
 * event stream stays on a single FIFO, including while responses overtake it. */
export class WireFlow {
  enabled = false;
  readonly #queues: Record<Lane, Packet[]> = { control: [], normal: [], bulk: [] };
  readonly #decoders = new Map<Lane, FrameDecoder>();
  #queued = 0;
  #writing = false;
  #closed = false;
  constructor(readonly output: Writable) {}

  push(frame: Buffer, lane: Lane, written?: () => void) {
    const budget = lane === "control" ? WRITE_LIMIT : WRITE_LIMIT - CONTROL_RESERVE;
    if (this.#queued + frame.length > budget)
      throw new Error(desktopText("数据传输繁忙，请稍后重试", "Transfer busy. Try again shortly."));
    this.#queued += frame.length;
    this.#queues[lane].push({ frame, offset: 0, written, sliced: this.enabled && frame.length > SLICE_BYTES });
    this.#flush();
  }

  #flush() {
    if (this.#closed || this.#writing) return;
    const lane = lanes.find(name => this.#queues[name].length);
    if (!lane) return;
    const queue = this.#queues[lane], packet = queue[0]!;
    const { frame, offset, sliced } = packet;
    const end = sliced ? Math.min(offset + SLICE_BYTES, frame.length) : frame.length;
    const last = end === frame.length;
    const bytes = sliced ? wireFrame({
      type: "fragment", lane, data: frame.toString("base64", offset, end), last,
    } satisfies Fragment) : frame;
    packet.offset = end;
    this.#writing = true;
    this.output.write(bytes, () => {
      if (this.#closed) return;
      if (last) {
        queue.shift();
        this.#queued -= frame.length;
        packet.written?.();
      }
      this.#writing = false;
      if (sliced) setImmediate(() => this.#flush());
      else this.#flush();
    });
  }

  receive(part: Fragment): unknown {
    if (!this.enabled || !lanes.includes(part.lane) || typeof part.data !== "string" ||
        part.data.length > Math.ceil(SLICE_BYTES / 3) * 4)
      throw new Error("Unexpected wire fragment");
    let decoder = this.#decoders.get(part.lane);
    if (!decoder) {
      decoder = new FrameDecoder(MAX_FRAME_BYTES);
      this.#decoders.set(part.lane, decoder);
    }
    const decoded = decoder.push(Buffer.from(part.data, "base64"));
    if (decoded.length !== (part.last ? 1 : 0)) throw new Error("Incomplete wire message");
    if (!part.last) return;
    this.#decoders.delete(part.lane);
    return decoded[0]!.body;
  }

  close() {
    this.#closed = true;
    this.#decoders.clear();
    for (const lane of lanes) this.#queues[lane].length = 0;
  }
}
