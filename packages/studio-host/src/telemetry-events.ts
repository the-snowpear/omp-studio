import type {
  SessionTelemetryEvent,
  StudioEventEnvelope,
} from "@omp-studio/studio-protocol";

export interface StudioTelemetryForward {
  readonly envelope: StudioEventEnvelope<SessionTelemetryEvent>;
}

/** Live latest-value telemetry fan-out. Events are not retained for replay. */
export class TelemetryEventFanout {
  readonly #listeners = new Set<(event: StudioTelemetryForward) => void>();

  onEvent(listener: (event: StudioTelemetryForward) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  forward(envelope: StudioEventEnvelope): boolean {
    if (envelope.event === null || typeof envelope.event !== "object" || !("kind" in envelope.event)) return false;
    if (envelope.event.kind !== "session.telemetry.changed") return false;
    const raw = envelope.event as { readonly sessionId?: unknown; readonly telemetry?: unknown };
    if (typeof raw.sessionId !== "string" || raw.sessionId.length === 0) return false;
    if (raw.telemetry === null || typeof raw.telemetry !== "object" || Array.isArray(raw.telemetry)) return false;
    if ((raw.telemetry as { readonly sessionId?: unknown }).sessionId !== raw.sessionId) return false;
    const event: StudioTelemetryForward = {
      envelope: { ...envelope, event: raw as SessionTelemetryEvent },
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
