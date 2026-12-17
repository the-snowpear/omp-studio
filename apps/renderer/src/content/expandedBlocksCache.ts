import type { DeferredContentRef } from "@omp-studio/studio-protocol";
import { utf8ByteLength } from "@omp-studio/client-contract";
import { registerRendererResource } from "../rendererResources";

export const INLINE_BLOCK_BYTES = 256 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;

type PublicSource = Pick<DeferredContentRef, "source" | "toolProjection">;
type Entry = { scope: string; text: string; bytes: number; origin?: PublicSource; instance: symbol };

/** Public display values only. Never retain an authority's access token or a client here. */
export class ExpandedBlocksCache {
  private readonly entries = new Map<string, Entry>();
  private readonly active = new Map<string, number>();
  private readonly owners = new WeakMap<object, number>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private nextOwner = 0;
  private bytes = 0;

  constructor(readonly limit = MAX_BYTES) {}

  scope(owner: object, sessionId: string, agentId?: string, childSessionId?: string, generation?: number) {
    if (!this.owners.has(owner)) this.owners.set(owner, ++this.nextOwner);
    return JSON.stringify([this.owners.get(owner), sessionId, agentId, childSessionId, generation]);
  }

  retain(scope: string) {
    this.active.set(scope, (this.active.get(scope) ?? 0) + 1);
    return () => {
      const count = this.active.get(scope)! - 1;
      if (count) this.active.set(scope, count);
      else this.active.delete(scope);
    };
  }

  subscribe(key: string, notify: () => void) {
    const group = this.listeners.get(key) ?? new Set();
    group.add(notify);
    this.listeners.set(key, group);
    return () => { group.delete(notify); if (!group.size) this.listeners.delete(key); };
  }

  get(key: string, expected?: PublicSource) {
    return this.entry(key, expected)?.text;
  }

  entry(key: string, expected?: PublicSource) {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (expected && (expected.toolProjection !== entry.origin?.toolProjection ||
      (expected.toolProjection === "mcp-v1" && expected.source !== entry.origin?.source))) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.bytes -= entry.bytes;
    this.entries.delete(key);
    this.listeners.get(key)?.forEach(notify => notify());
  }

  invalidate(scope: string) {
    for (const [key, entry] of this.entries) if (entry.scope === scope) this.remove(key);
  }

  put(scope: string, key: string, text: string, source?: PublicSource): symbol | undefined {
    const size = utf8ByteLength(text), bytes = size + utf8ByteLength(key) + utf8ByteLength(scope);
    if (size > INLINE_BLOCK_BYTES || bytes > this.limit) return;
    const prior = this.entries.get(key);
    if (prior) { this.bytes -= prior.bytes; this.entries.delete(key); }
    this.bytes += bytes;
    const origin = source && { source: source.source, ...(source.toolProjection && { toolProjection: source.toolProjection }) };
    const instance = Symbol();
    this.entries.set(key, { scope, text, bytes, instance, ...(origin && { origin }) });
    for (const includeActive of [false, true]) {
      for (const [id, entry] of this.entries) {
        if (this.bytes <= this.limit && this.entries.size <= 512) break;
        if (includeActive || !this.active.has(entry.scope)) this.remove(id);
      }
    }
    this.listeners.get(key)?.forEach(notify => notify());
    return instance;
  }

  diagnostics() { return { expandedEntries: this.entries.size, expandedBytes: this.bytes, expandedActiveScopes: this.active.size }; }
}

export const expandedBlocksCache = new ExpandedBlocksCache();
const unregister = registerRendererResource("content", () => expandedBlocksCache.diagnostics());
import.meta.hot?.dispose(unregister);
