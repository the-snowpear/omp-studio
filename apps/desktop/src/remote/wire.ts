import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import { FrameDecoder, FrameSizeError } from "@omp-studio/studio-protocol";
import { RemoteConnectionError, sshFailure, type RemoteConnectionErrorCode } from "./errors.js";
import { desktopText } from "../desktop-language-shared.js";

import { BULK_SLOTS, CONTROL_SLOTS, MAX_FRAME_BYTES, REQUEST_SLOTS, WAITING_BYTES,
  WireFlow, trafficLane, trafficOperation, wireFrame, type Fragment, type Lane } from "./traffic.js";

export const REMOTE_PROTOCOL_VERSION = 3;
export type RemoteMethod = "host.call" | "context.open" | "context.close" | "hello" | "ping" | "bootstrap" | "query" | "command" | "subscribe" | "workspace.register" | "workspace.path" | "directories" | "shutdown" | "network.open" | "network.configure" | "network.reset" | "provisioning.apply" | "memory.credentials.replace" | "timeTravel.settings.sync" | "desktop.language.set";
const METHODS = new Set<RemoteMethod>(["host.call", "context.open", "context.close", "hello", "ping", "bootstrap", "query", "command", "subscribe", "workspace.register", "workspace.path", "directories", "shutdown", "network.open", "network.configure", "network.reset", "provisioning.apply", "memory.credentials.replace", "timeTravel.settings.sync", "desktop.language.set"]);
export interface RemoteAttachment { key: string; sequence: number; }
export class RemoteOperationError extends Error {}
export class RemoteRequestTimeout extends Error {
  constructor() { super("Remote request timed out; its outcome may be unknown. It was not retried."); }
}

type Message =
  | { type: "request"; id: string; method: RemoteMethod; input: unknown; slices?: 1 }
  | { type: "response"; id: string; ok: true; result: unknown; slices?: 1 }
  | { type: "response"; id: string; ok: false; error: string; connectionCode?: RemoteConnectionErrorCode }
  | { type: "cancelRead"; id: string }
  | { type: "event"; event: unknown };

interface Pending {
  readonly method: RemoteMethod;
  readonly lane: Lane;
  readonly reject: (error: Error) => void;
  readonly resolve: (value: unknown) => void;
  readonly dispose: () => void;
  waiting?: Buffer;
  written?: boolean;
  cancelled?: boolean;
}

export class RemotePeer {
  readonly #decoder = new FrameDecoder(MAX_FRAME_BYTES);
  readonly #pending = new Map<string, Pending>();
  readonly #flow: WireFlow;
  readonly #reads = new Map<string, AbortController>();
  #waitingBytes = 0;
  #active = 0;
  #bulk = 0;
  readonly #events = new Set<(event: unknown) => void>();
  readonly #closedListeners = new Set<(error: Error) => void>();
  readonly #timeouts = new Set<(method: RemoteMethod) => void>();
  #handler: ((method: RemoteMethod, input: unknown, signal?: AbortSignal) => Promise<unknown>) | undefined;
  #closed: Error | undefined;
  #requests = 0;

  constructor(readonly input: Readable, readonly output: Writable, readonly timeoutMs = 30_000, readonly endError: () => Error = () => new RemoteConnectionError("network", "Remote connection closed; pending command outcomes are unknown")) {
    this.#flow = new WireFlow(output);
    input.on("data", this.#onData);
    input.once("end", this.#onEnd);
    input.once("close", this.#onEnd);
    input.once("error", this.#onError);
    output.on("error", this.#onError);
    output.once("close", this.#onEnd);
  }

  handle(handler: (method: RemoteMethod, input: unknown, signal?: AbortSignal) => Promise<unknown>): void { this.#handler = handler; }
  onEvent(listener: (event: unknown) => void): () => void { this.#events.add(listener); return () => { this.#events.delete(listener); }; }
  onTimeout(listener: (method: RemoteMethod) => void): () => void { this.#timeouts.add(listener); return () => { this.#timeouts.delete(listener); }; }
  onClose(listener: (error: Error) => void): () => void {
    if (this.#closed) { listener(this.#closed); return () => {}; }
    this.#closedListeners.add(listener);
    return () => { this.#closedListeners.delete(listener); };
  }

  request<T>(method: RemoteMethod, input: unknown = null, timeoutMs = this.timeoutMs, signal?: AbortSignal): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = randomUUID(), lane = trafficLane(method, input);
    return new Promise<T>((resolve, reject) => {
      signal?.throwIfAborted();
      let frame: Buffer;
      try {
        frame = wireFrame({ type: "request", id, method, input, ...(method === "hello" && { slices: 1 as const }) } satisfies Message);
      } catch (error) {
        const name = trafficOperation(method, input);
        if (error instanceof FrameSizeError && (name === "workspace.file.writeText" || name === "fs.file.writeText")) {
          throw Object.assign(new RemoteOperationError(desktopText("草稿编码后超过传输上限，未发送。请复制草稿后分开保存。", "Encoded draft exceeds the transport limit. Nothing was sent. Copy your draft to save it separately.")),
            { code: "INVALID_ARGUMENT", reason: "fileFrameTooLarge" });
        }
        throw error;
      }
      const canSend = this.#available(lane);
      if (!canSend && (lane !== "bulk" || this.#waitingBytes + frame.length > WAITING_BYTES || this.#pending.size >= 512))
        throw new RemoteOperationError(desktopText("请求队列已满，请稍后重试", "The request queue is full. Try again shortly."));
      const abort = () => {
        const current = this.#pending.get(id);
        if (!current) return;
        // An already-written request keeps its slot until the reply or timeout.
        // Releasing it early could exceed the receiver's 64-request ceiling.
        reject(signal!.reason);
        if (current.waiting) this.#finish(id);
        else if (current.lane === "bulk") {
          current.cancelled = true;
          if (current.written) this.#cancelRead(id);
        }
      };
      const timer = setTimeout(() => {
        const sent = !this.#pending.get(id)?.waiting;
        this.#finish(id);
        reject(new RemoteRequestTimeout());
        if (sent) for (const listener of this.#timeouts) listener(method);
      }, timeoutMs);
      signal?.addEventListener("abort", abort, { once: true });
      const pending: Pending = { method, lane, resolve: value => resolve(value as T), reject,
        dispose: () => { clearTimeout(timer); signal?.removeEventListener("abort", abort); } };
      this.#pending.set(id, pending);
      if (canSend) this.#writeRequest(id, pending, frame);
      else { pending.waiting = frame; this.#waitingBytes += frame.length; }
    });
  }

  #available(lane: Lane) {
    if (lane === "control") return this.#active < REQUEST_SLOTS;
    return this.#active < REQUEST_SLOTS - CONTROL_SLOTS && (lane !== "bulk" || this.#bulk < BULK_SLOTS);
  }

  #cancelRead(id: string) {
    if (!this.#flow.enabled || this.#closed) return;
    // If a saturated legacy connection cannot accept the cancellation,
    // ignore the late response but retain its slot until completion.
    try { this.#flow.push(wireFrame({ type: "cancelRead", id } satisfies Message), "control"); }
    catch { /* best effort */ }
  }

  #writeRequest(id: string, pending: Pending, frame: Buffer) {
    this.#active++;
    if (pending.lane === "bulk") this.#bulk++;
    try {
      this.#flow.push(frame, pending.lane, pending.lane === "bulk" ? () => {
        // A priority cancel must not overtake the request it names.
        pending.written = true;
        if (pending.cancelled) this.#cancelRead(id);
      } : undefined);
    }
    catch (error) {
      this.#finish(id);
      pending.reject(error as Error);
    }
  }

  #finish(id: string) {
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    pending.dispose();
    if (pending.waiting) this.#waitingBytes -= pending.waiting.length;
    else {
      this.#active--;
      if (pending.lane === "bulk") this.#bulk--;
    }
    if (this.#waitingBytes && this.#available("bulk")) {
      for (const [key, next] of this.#pending) {
        if (!next.waiting) continue;
        const frame = next.waiting;
        delete next.waiting;
        this.#waitingBytes -= frame.length;
        this.#writeRequest(key, next, frame);
        break;
      }
    }
  }

  publish(event: unknown, written?: () => void): void {
    if (this.#closed) throw this.#closed;
    try { this.#flow.push(wireFrame({ type: "event", event }), "normal", written); }
    catch (error) { this.close(error as Error); throw error; }
  }

  close(error = this.endError()): void {
    if (this.#closed) return;
    this.#closed = error;
    this.input.off("data", this.#onData);
    this.input.off("end", this.#onEnd);
    this.input.off("close", this.#onEnd);
    this.output.off("close", this.#onEnd);
    this.#flow.close();
    for (const read of this.#reads.values()) read.abort();
    this.#reads.clear();
    for (const pending of this.#pending.values()) { pending.dispose(); pending.reject(error); }
    this.#pending.clear();
    this.#events.clear();
    this.#timeouts.clear();
    for (const listener of this.#closedListeners) listener(error);
    this.#closedListeners.clear();
    this.input.destroy();
    this.output.destroy();
  }

  readonly #onEnd = (): void => { this.close(); };
  readonly #onError = (error: Error): void => { this.close(sshFailure("", error)); };
  readonly #onData = (chunk: Buffer): void => {
    try {
      for (const frame of this.#decoder.push(chunk)) this.#receive(frame.body);
    } catch { this.close(new RemoteConnectionError("protocol", desktopText("远端控制协议异常，已停止连接；不会重发命令", "Remote control protocol error; connection stopped and commands will not be resent"))); }
  };

  #receive(value: unknown): void {
    if (this.#closed) return;
    if (!value || typeof value !== "object") throw new Error("Invalid remote envelope");
    if ((value as Fragment).type === "fragment") {
      value = this.#flow.receive(value as Fragment);
      if (value === undefined) return;
    }
    const message = value as Message;
    if (message.type === "event") { for (const listener of this.#events) listener(message.event); return; }
    if (typeof message.id !== "string" || message.id.length > 128) throw new Error("Invalid remote request identity");
    if (message.type === "cancelRead" && this.#flow.enabled) {
      this.#reads.get(message.id)?.abort();
      return;
    }
    if (message.type === "response") {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      if (pending.waiting) return;
      if (pending.method === "hello" && message.ok && message.slices) this.#flow.enabled = true;
      this.#finish(message.id);
      if (message.ok === true) pending.resolve(message.result);
      else {
        const text = typeof message.error === "string" ? message.error : "Remote request failed";
        pending.reject(message.connectionCode ? new RemoteConnectionError(message.connectionCode, text) : new RemoteOperationError(text));
      }
      return;
    }
    if (message.type !== "request" || !METHODS.has(message.method)) throw new Error("Unknown remote method");
    const lane = trafficLane(message.method, message.input);
    if (this.#requests >= REQUEST_SLOTS) {
      this.#flow.push(wireFrame({ type: "response", id: message.id, ok: false, error: "Too many incoming remote requests" }), "control");
      return;
    }
    const query = message.method === "query" ||
      (message.method === "host.call" && (message.input as { action?: string } | null)?.action === "query");
    const read = query && lane === "bulk" ? new AbortController() : undefined;
    if (read) this.#reads.set(message.id, read);
    this.#requests++;
    void Promise.resolve().then(() => {
      if (this.#closed) return;
      if (!this.#handler) throw new Error("Remote request handler unavailable");
      return this.#handler(message.method, message.input, read?.signal);
    }).then(result => {
      if (this.#closed) return;
      read?.signal.throwIfAborted();
      // Negotiate only after the authenticated hello succeeds. Older peers
      // ignore the envelope extension and continue receiving ordinary frames.
      const negotiate = message.method === "hello" && message.slices === 1;
      this.#flow.push(wireFrame({ type: "response", id: message.id, ok: true, result,
        ...(negotiate && { slices: 1 as const }) } satisfies Message), lane);
      if (negotiate) this.#flow.enabled = true;
    }).catch(error => {
      if (this.#closed) return;
      const queryName = trafficOperation(message.method, message.input);
      if (error instanceof FrameSizeError && (queryName === "workspace.file.readText" || queryName === "fs.file.readText")) {
        const result = { ok: false, queryName, error: { code: "INVALID_ARGUMENT", reason: "fileFrameTooLarge",
          message: desktopText("文本编码后超过传输上限，请下载原件或使用外部编辑器。", "Encoded text exceeds the transport limit. Download the original or use an external editor.") } };
        this.#flow.push(wireFrame({ type: "response", id: message.id, ok: true, result }), "control");
        return;
      }
      this.#flow.push(wireFrame({ type: "response", id: message.id, ok: false,
        error: error instanceof Error ? error.message : "Remote operation failed",
        ...(error instanceof RemoteConnectionError ? { connectionCode: error.connectionCode }
          : error instanceof RemoteRequestTimeout ? { connectionCode: "network" as const } : {}),
      } satisfies Message), "control");
    }).catch(error => this.close(error instanceof Error ? error : new Error(String(error))))
      .finally(() => { this.#requests--; if (read) this.#reads.delete(message.id); });
  }
}
