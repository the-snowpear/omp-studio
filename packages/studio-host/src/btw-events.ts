import {
  isBtwStatus,
  type BtwSnapshot,
  type StudioEventEnvelope,
} from "@omp-studio/studio-protocol";

export interface StudioBtwEvent {
  readonly kind: "btw.changed";
  readonly snapshot: BtwSnapshot;
}

export interface StudioBtwForward {
  readonly envelope: StudioEventEnvelope<StudioBtwEvent>;
}

/**
 * Live BTW side-channel fan-out. The Runtime owns a single slot and emits the
 * whole snapshot on every delta, so only the latest value matters and nothing
 * is retained for replay. Minimal envelope shape checks drop corrupted frames
 * without blocking forward-compatible Runtime fields.
 */
export class BtwEventFanout {
  readonly #listeners = new Set<(event: StudioBtwForward) => void>();

  onEvent(listener: (event: StudioBtwForward) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  forward(envelope: StudioEventEnvelope): boolean {
    if (envelope.event === null || typeof envelope.event !== "object" || !("kind" in envelope.event)) return false;
    if (envelope.event.kind !== "btw.changed") return false;
    const raw = (envelope.event as { readonly snapshot?: unknown }).snapshot;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return false;
    const record = raw as { readonly ephemeralId?: unknown; readonly status?: unknown; readonly text?: unknown };
    if (typeof record.ephemeralId !== "string" || record.ephemeralId.length === 0) return false;
    if (!isBtwStatus(record.status) || typeof record.text !== "string") return false;
    const snapshot = raw as BtwSnapshot;
    const event: StudioBtwForward = {
      envelope: { ...envelope, event: { kind: "btw.changed", snapshot } },
    };
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate sibling listeners.
      }
    }
    return true;
  }

  dispose(): void {
    this.#listeners.clear();
  }
}
