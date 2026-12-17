import { randomUUID } from "node:crypto";
import { Duplex, type TransformCallback } from "node:stream";
import type { RemotePeer } from "./wire.js";
import { desktopText } from "../desktop-language-shared.js";

export interface TcpDestination {
  service?: undefined;
  host: string;
  port: number;
}
export interface ModelDestination {
  service: "model-gateway";
  routeId: string;
  revision: number;
}
export type NetworkDestination =
  TcpDestination | ModelDestination | { service: "broker"; host?: string; port?: number };
type Dial = (destination: NetworkDestination, stream: Duplex) => Promise<Duplex | void>;
interface Packet {
  channel: "network";
  id: string;
  kind: "data" | "credit" | "end" | "close";
  data?: string;
  bytes?: number;
}
const WINDOW = 256 * 1024,
  CHUNK = 48 * 1024;
const DATA_BUDGET = 4 * 1024 * 1024,
  MODEL_LIMIT = 24;

function closedError() {
  return new Error(
    desktopText("联网通道已断开，未重发请求", "Network channel disconnected. The request was not replayed."),
  );
}

/** Credit follows consumption. The shared budget also covers a stalled wire writer. */
class ByteStream extends Duplex {
  credit = WINDOW;
  private withheld = 0;
  private pending: { data: Buffer; offset: number; callback: TransformCallback } | undefined;
  remoteClosed = false;
  private flushing = false;
  private ended = false;
  constructor(
    readonly owner: NetworkStreams,
    readonly id: string,
    readonly model: boolean,
  ) {
    super({ highWaterMark: 64 * 1024, allowHalfOpen: true });
    this.on("error", () => {});
  }

  override _read(): void {
    if (!this.withheld) return;
    const bytes = this.withheld;
    this.withheld = 0;
    this.owner.send({ channel: "network", id: this.id, kind: "credit", bytes });
  }

  override _write(data: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    this.pending = { data, offset: 0, callback };
    this.flush();
  }

  flush(): void {
    const pending = this.pending;
    if (!pending || this.destroyed || this.flushing) return;
    this.flushing = true;
    while (this.credit > 0 && pending.offset < pending.data.length && !this.destroyed) {
      const length = Math.min(CHUNK, this.credit, pending.data.length - pending.offset);
      if (!this.owner.reserve(this, length)) break;
      const data = pending.data.subarray(pending.offset, pending.offset + length).toString("base64");
      pending.offset += length;
      this.credit -= length;
      this.owner.send({ channel: "network", id: this.id, kind: "data", data });
    }
    this.flushing = false;
    if (this.pending === pending && pending.offset === pending.data.length) {
      this.pending = undefined;
      pending.callback();
    }
  }

  receive(packet: Packet): void {
    if (packet.kind === "credit") {
      const bytes = packet.bytes!;
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || this.credit + bytes > WINDOW) {
        this.destroy();
        return;
      }
      this.credit += bytes;
      this.flush();
    } else if (packet.kind === "data") {
      const bytes = Buffer.from(packet.data!, "base64");
      if (this.push(bytes)) this.owner.send({ channel: "network", id: this.id, kind: "credit", bytes: bytes.length });
      else this.withheld += bytes.length;
    } else if (packet.kind === "end") this.push(null);
    else {
      this.remoteClosed = true;
      this.destroy();
    }
  }

  override _final(callback: TransformCallback): void {
    this.ended = true;
    this.owner.send({ channel: "network", id: this.id, kind: "end" });
    callback();
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    this.owner.release(this);
    if (!this.remoteClosed && (!this.ended || !this.readableEnded || error))
      this.owner.send({ channel: "network", id: this.id, kind: "close" });
    const pending = this.pending;
    this.pending = undefined;
    pending?.callback(error ?? closedError());
    callback(error);
  }
}

export class NetworkStreams {
  readonly streams = new Map<string, ByteStream>();
  readonly #waiting = new Set<ByteStream>();
  #queued = 0;
  #models = 0;
  #closed = false;
  #draining = false;
  readonly #off: () => void;

  constructor(
    readonly peer: RemotePeer,
    dial?: Dial,
  ) {
    this.#off = peer.onEvent(event => {
      const packet = event as Packet;
      if (packet?.channel === "network") this.streams.get(packet.id)?.receive(packet);
    });
    if (dial)
      peer.handle(async (method, input) => {
        if (method !== "network.open") throw new Error("Unsupported network channel operation");
        const request = input as NetworkDestination & { id: string };
        const valid =
          request?.service === "model-gateway"
            ? typeof request.routeId === "string" &&
              !!request.routeId &&
              Number.isSafeInteger(request.revision) &&
              request.revision > 0
            : request?.service === "broker" ||
              (request?.service === undefined &&
                typeof request?.host === "string" &&
                !!request.host &&
                Number.isInteger(request.port) &&
                request.port > 0 &&
                request.port <= 65535);
        if (
          !valid ||
          typeof request.id !== "string" ||
          !request.id ||
          request.id.length > 128 ||
          this.streams.has(request.id)
        )
          throw new Error("Invalid network destination");
        // Register before dialing so a timeout/cancel also owns a late connection.
        const stream = this.#create(request.id, request.service === "model-gateway");
        try {
          const socket = await dial(request, stream);
          if (stream.destroyed) {
            socket?.destroy();
            throw closedError();
          }
          if (socket) {
            socket.on("error", error => stream.destroy(error));
            stream.on("close", () => socket.destroy());
            socket.on("close", (failed: boolean) => {
              if (failed) stream.destroy();
              else stream.push(null);
            });
            socket.pipe(stream).pipe(socket);
          }
          return { connected: true };
        } catch (error) {
          stream.destroy();
          throw error;
        }
      });
    peer.onClose(() => this.close());
  }

  #create(id: string, model: boolean) {
    if (this.#closed) throw closedError();
    if (model && this.#models >= MODEL_LIMIT)
      throw new Error(desktopText("本机模型并发请求已满", "The local model request limit has been reached"));
    if (model) this.#models++;
    const stream = new ByteStream(this, id, model);
    this.streams.set(id, stream);
    return stream;
  }

  release(stream: ByteStream): void {
    this.#waiting.delete(stream);
    this.streams.delete(stream.id);
    if (stream.model) this.#models--;
  }

  reserve(stream: ByteStream, length: number): boolean {
    // Account for base64 and a conservative frame/envelope allowance.
    const bytes = 4 * Math.ceil(length / 3) + 512;
    if (this.#queued + bytes > DATA_BUDGET) {
      this.#waiting.add(stream);
      return false;
    }
    this.#queued += bytes;
    return true;
  }

  send(packet: Packet): void {
    if (this.#closed) return;
    const cost = packet.kind === "data" ? packet.data!.length + 512 : 0;
    try {
      this.peer.publish(
        packet,
        cost
          ? () => {
              this.#queued -= cost;
              if (!this.#waiting.size || this.#draining) return;
              this.#draining = true;
              setImmediate(() => {
                this.#draining = false;
                for (const stream of [...this.#waiting]) {
                  this.#waiting.delete(stream);
                  stream.flush();
                  if (this.#queued + (4 * CHUNK) / 3 + 512 > DATA_BUDGET) break;
                }
              });
            }
          : undefined,
      );
    } catch {
      this.close();
    }
  }

  async open(destination: NetworkDestination, signal?: AbortSignal): Promise<Duplex> {
    signal?.throwIfAborted();
    const id = randomUUID(),
      stream = this.#create(id, destination.service === "model-gateway");
    try {
      await this.peer.request("network.open", { ...destination, id }, 20_000, signal);
      if (stream.destroyed) throw closedError();
      return stream;
    } catch (error) {
      stream.destroy();
      throw error;
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#off();
    for (const stream of this.streams.values()) {
      stream.remoteClosed = true;
      stream.destroy(closedError());
    }
  }
}
