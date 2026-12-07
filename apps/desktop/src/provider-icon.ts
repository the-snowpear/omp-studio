/**
 * Site icons for model providers (Main-only; preload must not import).
 *
 * Electron-free: the fetcher and the raster shrink are injected so headless
 * tests need no Electron. Only the provider's own host (and its parent, for
 * `api.` style hosts) is contacted; loopback, private and bare-IP hosts are
 * never asked. Icons leave as small `data:` URLs via the managed browser's
 * sniffing and size limits.
 */

import { faviconDataUrl, faviconType, loadFavicon, type FaviconShrink } from "./managed-browser-favicon.js";
import { PROVIDER_ICON_CHANNEL, parseProviderIconInput, type ProviderIconResult } from "./provider-icon-shared.js";

export type ProviderIconFetch = (url: string, init: { signal: AbortSignal }) => Promise<Response>;

const PAGE_LIMIT = 512 * 1024;
const TIMEOUT_MS = 12_000;
const MAX_CANDIDATES = 5;
/** Second-level labels under which "drop the first label" would reach a public suffix. */
const PUBLIC_SECOND_LEVEL = new Set(["com", "net", "org", "edu", "gov", "co", "ac", "or", "ne"]);

function isLocalHost(host: string): boolean {
  if (!host.includes(".")) return true;
  if (host.startsWith("[") || host.includes(":")) return true;
  if (/^\d+(?:\.\d+){3}$/u.test(host)) return true;
  return /\.(?:localhost|local|internal|lan|home|arpa)$/u.test(host);
}

/** Origins worth asking, in order: the URL's own origin, then its parent domain. `[]` = never contact; `undefined` = not a URL. */
export function providerIconOrigins(raw: string): string[] | undefined {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return undefined; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
  const host = url.hostname.toLowerCase().replace(/\.$/u, "");
  if (isLocalHost(host)) return [];
  const origins = [`${url.protocol}//${url.host}`];
  const labels = host.split(".");
  const parent = labels.slice(1);
  if (labels.length >= 3 && !(parent.length === 2 && PUBLIC_SECOND_LEVEL.has(parent[0]!))) origins.push(`https://${parent.join(".")}`);
  return origins;
}

function attributes(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of tag.matchAll(/([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu)) {
    out[match[1]!.toLowerCase()] ??= match[2] ?? match[3] ?? match[4] ?? "";
  }
  return out;
}

const decodeEntities = (value: string) => value
  .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
  .replace(/&#(\d+);/gu, (_, dec: string) => String.fromCodePoint(Number(dec)))
  .replace(/&quot;/gu, "\"").replace(/&apos;/gu, "'").replace(/&amp;/gu, "&");

/** `<link rel=icon|apple-touch-icon>` targets, largest first (vectors count as large). */
export function iconLinks(html: string, base: string): string[] {
  const found: { href: string; score: number }[] = [];
  for (const tag of html.matchAll(/<link\b[^>]*>/giu)) {
    const attrs = attributes(tag[0]);
    const rel = (attrs.rel ?? "").toLowerCase().split(/\s+/u);
    if (rel.includes("mask-icon") || !attrs.href) continue;
    const touch = rel.some(token => token.startsWith("apple-touch-icon"));
    if (!touch && !rel.includes("icon")) continue;
    let href: string;
    try { href = new URL(decodeEntities(attrs.href.trim()), base).href; } catch { continue; }
    const sizes = (attrs.sizes ?? "").toLowerCase();
    const vector = /svg/u.test(attrs.type ?? "") || /\.svg(?:$|[?#])/iu.test(href) || sizes === "any";
    const declared = Math.max(0, ...Array.from(sizes.matchAll(/(\d+)x\d+/gu), match => Number(match[1])));
    found.push({ href, score: Math.min(vector ? 256 : declared || (touch ? 180 : 32), 256) });
  }
  return [...new Set(found.sort((a, b) => b.score - a.score).map(item => item.href))];
}

/**
 * Multi-size `.ico` files are often too big to pass through. Keep the best
 * single image: an embedded PNG (then shrunk like any PNG), else the largest
 * bitmap entry re-wrapped as a one-image icon.
 */
export function singleIcoImage(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.length < 6) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  let best: { width: number; offset: number; size: number; png: boolean; entry: number } | undefined;
  for (let index = 0; index < count; index += 1) {
    const entry = 6 + index * 16;
    if (entry + 16 > bytes.length) break;
    const width = bytes[entry]! || 256;
    const size = view.getUint32(entry + 8, true);
    const offset = view.getUint32(entry + 12, true);
    if (!size || offset + size > bytes.length) continue;
    const png = bytes[offset] === 0x89 && bytes[offset + 1] === 0x50;
    if (!png && size > 24 * 1024) continue;
    if (!best || (png && !best.png) || (png === best.png && width > best.width)) best = { width, offset, size, png, entry };
  }
  if (!best) return undefined;
  const image = bytes.subarray(best.offset, best.offset + best.size);
  if (best.png) return new Uint8Array(image);
  const out = new Uint8Array(22 + best.size);
  out.set([0, 0, 1, 0, 1, 0]);
  out.set(bytes.subarray(best.entry, best.entry + 12), 6);
  new DataView(out.buffer).setUint32(18, 22, true);
  out.set(image, 22);
  return out;
}

async function readText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      length += value.byteLength;
      if (length >= limit) { await reader.cancel(); break; }
    }
  } finally { reader.releaseLock(); }
  const decoder = new TextDecoder();
  return chunks.map(chunk => decoder.decode(chunk, { stream: true })).join("");
}

async function pageIconLinks(origin: string, fetcher: ProviderIconFetch, signal: AbortSignal): Promise<string[]> {
  try {
    const response = await fetcher(`${origin}/`, { signal });
    if (!response.ok || !/html/iu.test(response.headers.get("content-type") ?? "html")) { await response.body?.cancel(); return []; }
    return iconLinks(await readText(response, PAGE_LIMIT), response.url || `${origin}/`);
  } catch {
    return [];
  }
}

export async function fetchProviderIcon(raw: string, fetcher: ProviderIconFetch, shrink?: FaviconShrink, signal: AbortSignal = AbortSignal.timeout(TIMEOUT_MS)): Promise<ProviderIconResult> {
  const origins = providerIconOrigins(raw);
  if (!origins) return { ok: false, reason: "invalid" };
  if (!origins.length) return { ok: false, reason: "skipped" };
  for (const origin of origins) {
    const candidates = [...await pageIconLinks(origin, fetcher, signal), `${origin}/favicon.ico`];
    const allowed = candidates.filter(candidate => {
      if (candidate.startsWith("data:image/")) return true;
      const url = new URL(candidate);
      return !url.username && !url.password && origins.includes(url.origin);
    });
    for (const candidate of [...new Set(allowed)].slice(0, MAX_CANDIDATES)) {
      if (signal.aborted) return { ok: false, reason: "not-found" };
      const loaded = await loadFavicon(candidate, (url, init) => fetcher(url, { signal: init.signal }), signal).catch(() => undefined);
      const bytes = loaded && faviconType(loaded) === "image/x-icon" ? singleIcoImage(loaded) : loaded;
      const icon = bytes ? faviconDataUrl(bytes, shrink) : undefined;
      if (icon) return { ok: true, icon };
    }
  }
  return { ok: false, reason: "not-found" };
}

export interface ProviderIconSender {
  isDestroyed(): boolean;
  getURL(): string;
}

export interface ProviderIconIpcOptions {
  readonly ipcMain: {
    handle(channel: string, listener: (event: { sender: ProviderIconSender }, payload?: unknown) => unknown): void;
    removeHandler(channel: string): void;
  };
  readonly isTrustedSender: (sender: ProviderIconSender) => boolean;
  readonly fetch: ProviderIconFetch;
  readonly shrink?: FaviconShrink;
}

export function registerProviderIconIpc(options: ProviderIconIpcOptions): { dispose(): void } {
  const ipc = options.ipcMain;
  ipc.removeHandler(PROVIDER_ICON_CHANNEL);
  ipc.handle(PROVIDER_ICON_CHANNEL, async (event, payload): Promise<ProviderIconResult> => {
    if (event.sender.isDestroyed() || !options.isTrustedSender(event.sender)) return { ok: false, reason: "invalid" };
    const input = parseProviderIconInput(payload);
    if (!input) return { ok: false, reason: "invalid" };
    return fetchProviderIcon(input.url, options.fetch, options.shrink);
  });
  return Object.freeze({ dispose(): void { ipc.removeHandler(PROVIDER_ICON_CHANNEL); } });
}
