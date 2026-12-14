/** One id space per trusted WebContents. No cancellation can cross a window,
 * and only pending reads retain controllers. Commands never enter this map. */
export class IpcReads {
  readonly #active = new Map<object, Map<string, AbortController>>();

  async run<T>(sender: object, id: unknown, query: (signal?: AbortSignal) => Promise<T>): Promise<T> {
    if (id === undefined) return query();
    const reads = this.#active.get(sender) ?? new Map<string, AbortController>();
    if (typeof id !== "string" || !id || id.length > 64 || reads.has(id)) throw new Error("Invalid read identity");
    const controller = new AbortController();
    reads.set(id, controller);
    this.#active.set(sender, reads);
    try { return await query(controller.signal); }
    finally {
      reads.delete(id);
      if (!reads.size) this.#active.delete(sender);
    }
  }

  cancel(sender: object, id: unknown) {
    if (typeof id === "string") this.#active.get(sender)?.get(id)?.abort();
  }

  dispose(sender: object) {
    for (const controller of this.#active.get(sender)?.values() ?? []) controller.abort();
  }
}
