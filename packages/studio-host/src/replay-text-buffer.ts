import { truncateUtf8 } from "@omp-studio/studio-protocol";

const PAGE_UNITS = 1024;
const loneSurrogates = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const jsonBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

/** A deque of UTF-16 pages, charged in UTF-8. Each scalar enters and leaves
 * once. Only snapshots join the window. Formal replies instead keep the head. */
export class ReplayTextBuffer {
  #pages: string[] = [];
  #first = 0;
  #offset = 0;
  #materialized: string | undefined;
  #loneCount = 0;
  byteLength = 0;
  jsonBytes = 0;
  droppedBytes = 0;
  constructor(readonly maxBytes: number, readonly keep: "tail" | "head" = "tail") {}

  get chunkCount(): number { return this.#pages.length - this.#first; }

  replace(text: string): boolean {
    this.clear();
    return this.append(text);
  }

  append(text: string): boolean {
    this.droppedBytes = 0;
    if (!text) return false;
    const last = this.#pages.at(-1) ?? "";
    const pair = /[\uD800-\uDBFF]$/.test(last) && /^[\uDC00-\uDFFF]/.test(text);
    const bytes = Buffer.byteLength(text);
    if (this.keep === "head" && this.byteLength + bytes - (pair ? 2 : 0) > this.maxBytes) {
      if (this.#loneCount) {
        // truncateUtf8 normalizes isolated surrogates only when the cap is hit.
        const bounded = truncateUtf8(this.materialize() + text, this.maxBytes);
        this.clear();
        this.#add(bounded.text);
        return bounded.truncated;
      }
      this.#add(truncateUtf8(text, this.maxBytes - this.byteLength).text);
      return true;
    }
    // Keep a pair together even if its two halves came from distinct events.
    if (pair) {
      this.#pages[this.#pages.length - 1] = last.slice(0, -1);
      this.byteLength -= 3;
      this.jsonBytes -= 6;
      this.#loneCount--;
      text = last.slice(-1) + text;
    }
    this.#add(text);
    if (this.byteLength > this.maxBytes) this.#trim();
    return this.droppedBytes > 0;
  }

  #add(text: string): void {
    if (!text) return;
    this.#materialized = undefined;
    this.byteLength += Buffer.byteLength(text);
    this.jsonBytes += jsonBytes(text);
    this.#loneCount += text.match(loneSurrogates)?.length ?? 0;
    const last = this.#pages.at(-1);
    if (last !== undefined && last.length < PAGE_UNITS && text.length < PAGE_UNITS) {
      this.#pages[this.#pages.length - 1] = last + text;
    } else this.#pages.push(text);
  }

  /** Rare escape-heavy payloads may exceed the wire cap even after the UTF-8 cap. */
  limitJson(max: number): boolean {
    if (this.jsonBytes <= max) return false;
    const limit = Math.max(0, Math.floor(max / 6));
    if (this.keep === "tail") this.#trim(limit);
    else this.replace(truncateUtf8(this.materialize(), limit).text);
    return true;
  }

  #trim(limit = this.maxBytes): void {
    this.#materialized = undefined;
    const before = this.byteLength;
    while (this.byteLength > limit) {
      const page = this.#pages[this.#first]!;
      const start = this.#offset;
      let end = start;
      while (end < page.length && this.byteLength > limit) {
        const cp = page.codePointAt(end)!;
        this.byteLength -= cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
        end += cp <= 0xffff ? 1 : 2;
      }
      const removed = page.slice(start, end);
      this.jsonBytes -= jsonBytes(removed);
      this.#loneCount -= removed.match(loneSurrogates)?.length ?? 0;
      if (end < page.length) this.#offset = end;
      else {
        this.#pages[this.#first++] = "";
        this.#offset = 0;
      }
    }
    if (this.#first && this.#first * 2 >= this.#pages.length) {
      this.#pages = this.#pages.slice(this.#first);
      this.#first = 0;
    }
    this.droppedBytes += before - this.byteLength;
  }

  materialize(): string {
    if (this.#materialized === undefined) {
      const pages = this.#pages.slice(this.#first);
      if (this.#offset) pages[0] = pages[0]!.slice(this.#offset);
      this.#materialized = pages.join("");
    }
    return this.#materialized;
  }

  clear(): void {
    this.#pages = [];
    this.#materialized = undefined;
    this.#first = this.#offset = this.#loneCount = 0;
    this.byteLength = this.jsonBytes = this.droppedBytes = 0;
  }
}
