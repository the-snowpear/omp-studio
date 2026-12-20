import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { rename, rm, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ClientTransport, SystemFileInfo, WorkspaceId } from "@omp-studio/client-contract";
import type { FileResource, FileResourceTarget } from "./file-viewer-shared.js";
import { desktopText } from "./desktop-language-shared.js";

const CHUNK = 512 * 1024;
interface Lease { target: FileResourceTarget; file: SystemFileInfo; controller: AbortController; owner: number; pdf?: string }
export class FileResources {
  private leases = new Map<string, Lease>();
  constructor(private transport: (targetId: string | null) => Pick<ClientTransport, "query">) {}
  async open(target: FileResourceTarget, owner: number): Promise<FileResource> {
    const transport = this.transport(target.targetId);
    const response = target.source === "system"
      ? await transport.query({ queryName: "fs.file.inspect", input: { path: target.path } })
      : await transport.query({ queryName: "workspace.file.inspect", input: { workspaceId: target.workspaceId as WorkspaceId, path: target.path } });
    if (!response.ok) throw new Error(response.error.message);
    const file = response.result as SystemFileInfo, id = randomUUID();
    this.leases.set(id, { target: { ...target, path: file.path }, file, controller: new AbortController(), owner });
    return { id, file, url: `omp-file://viewer/${id}` };
  }
  get(id: string, owner?: number): Lease {
    const lease = this.leases.get(id);
    if (!lease || owner !== undefined && lease.owner !== owner) throw new Error(desktopText("文件视图已关闭", "File viewer is closed"));
    return lease;
  }
  release(id: string, owner?: number): void {
    const lease = this.leases.get(id);
    if (lease && (owner === undefined || owner === lease.owner)) { lease.controller.abort(); this.leases.delete(id); }
  }
  releaseOwner(owner: number): void { for (const [id, lease] of this.leases) if (lease.owner === owner) this.release(id); }
  setPdf(id: string, path: string): void { this.get(id).pdf = path; }
  activePdfPaths(): ReadonlySet<string> { return new Set([...this.leases.values()].flatMap(lease => lease.pdf ? [resolve(lease.pdf)] : [])); }
  async *bytes(id: string, start = 0, end?: number, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const lease = this.get(id), limit = Math.min(end ?? lease.file.size - 1, lease.file.size - 1);
    const readSignal = signal ? AbortSignal.any([lease.controller.signal, signal]) : lease.controller.signal;
    for (let offset = start; offset <= limit;) {
      lease.controller.signal.throwIfAborted(); signal?.throwIfAborted();
      const transport = this.transport(lease.target.targetId);
      const input = { path: lease.target.path, version: lease.file.version, offset, length: Math.min(CHUNK, limit - offset + 1) };
      const response = lease.target.source === "system"
        ? await transport.query({ queryName: "fs.file.readChunk", input }, readSignal)
        : await transport.query({ queryName: "workspace.file.readChunk", input: { ...input, workspaceId: lease.target.workspaceId as WorkspaceId } }, readSignal);
      if (!response.ok) throw new Error(response.error.message);
      lease.controller.signal.throwIfAborted(); signal?.throwIfAborted();
      const chunk = response.result as { data: string; bytes: number };
      if (!chunk.bytes) throw new Error(desktopText("文件读取未完成，请重新加载", "File read did not complete; reload and try again"));
      offset += chunk.bytes;
      yield Buffer.from(chunk.data, "base64");
    }
  }
  async copy(id: string, destination: string, signal?: AbortSignal): Promise<void> {
    const leaseSignal = this.get(id).controller.signal;
    const copySignal = signal ? AbortSignal.any([leaseSignal, signal]) : leaseSignal;
    const temporary = resolve(dirname(destination), `.omp-download-${randomUUID()}`);
    try {
      await pipeline(Readable.from(this.bytes(id, 0, undefined, copySignal)), createWriteStream(temporary, { flags: "wx", mode: 0o600 }), { signal: copySignal });
      copySignal.throwIfAborted();
      await rename(temporary, destination);
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async response(request: Request, origin: string): Promise<Response> {
    let url: URL;
    try { url = new URL(request.url); } catch { return new Response(null, { status: 400 }); }
    if (url.hostname !== "viewer" || !["GET", "HEAD"].includes(request.method)) return new Response(null, { status: 400 });
    const requestOrigin = request.headers.get("origin");
    if (requestOrigin && requestOrigin !== origin) return new Response(null, { status: 403 });
    const [id, variant] = url.pathname.slice(1).split("/");
    let lease: Lease;
    try { lease = this.get(id!); } catch { return new Response(null, { status: 404 }); }
    const pdf = variant === "preview.pdf" ? lease.pdf : undefined;
    if (variant && !pdf) return new Response(null, { status: 404 });
    let size = lease.file.size;
    if (pdf) {
      try { size = (await stat(pdf)).size; } catch { return new Response(null, { status: 404 }); }
    }
    const range = request.headers.get("range");
    const match = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    let start = 0, end = size - 1;
    if (range) {
      if (!match || !match[1] && !match[2]) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
      if (!match[1]) start = Math.max(0, size - Number(match[2]));
      else { start = Number(match[1]); if (match[2]) end = Math.min(end, Number(match[2])); }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
    }
    const headers: Record<string, string> = {
      "Content-Type": pdf ? "application/pdf" : lease.file.mime, "Content-Length": String(Math.max(0, end - start + 1)), "Accept-Ranges": "bytes",
      "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "default-src 'none'; sandbox",
      "Access-Control-Allow-Origin": origin, "Access-Control-Expose-Headers": "Accept-Ranges,Content-Length,Content-Range", Vary: "Origin",
    };
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    const stream = request.method === "HEAD" || size === 0 ? null : pdf ? createReadStream(pdf, { start, end, signal: AbortSignal.any([request.signal, lease.controller.signal]) }) : Readable.from(this.bytes(id!, start, end, request.signal), { objectMode: false });
    return new Response(stream ? Readable.toWeb(stream) as ReadableStream<Uint8Array> : null, { status: range ? 206 : 200, headers });
  }
  dispose(): void { for (const id of this.leases.keys()) this.release(id); }
}
