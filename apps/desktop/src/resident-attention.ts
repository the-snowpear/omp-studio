import type { ResidentAttention } from "@omp-studio/client-contract";
import type { StudioConversationForward } from "@omp-studio/studio-host";
import type { OperatorStateSnapshot } from "@omp-studio/studio-protocol";

/** One tracker per resident Worker. The terminal envelope precedes its state.changed. */
export class ResidentAttentionTracker {
  #pending: StudioConversationForward["envelope"] | undefined;
  #session?: string;
  #plan: { reference: string; id: string } | undefined;
  #consoles = new Map<string, string>();
  current: ResidentAttention = {};

  observe({ envelope }: StudioConversationForward): void {
    const { kind } = envelope.event;
    if (kind === "conversation.turn.completed" || kind === "conversation.turn.aborted") {
      this.#pending = envelope;
    }
  }

  publish(snapshot: OperatorStateSnapshot): void {
    const { runtimeId, runtimeEpoch, sessionId, stateVersion, pendingInteraction, plan } = snapshot;
    const session = JSON.stringify([runtimeId, runtimeEpoch, sessionId]);
    if (session !== this.#session) {
      this.#session = session;
      this.#pending = undefined;
      this.#plan = undefined;
      this.#consoles.clear();
      this.current = {};
    }
    const cycle = (key: string) => JSON.stringify([runtimeId, runtimeEpoch, sessionId, stateVersion, key]);
    if (plan?.status !== "review") this.#plan = undefined;
    else if (this.#plan?.reference !== (plan.planReference ?? "")) {
      this.#plan = { reference: plan.planReference ?? "", id: cycle("plan") };
    }

    const consoles = new Map<string, string>();
    let ptyWaiting = false;
    for (const row of snapshot.ptyInputWaits ?? []) {
      if (!row.waiting || row.sessionId !== sessionId) continue;
      ptyWaiting = true;
      if (row.notify) consoles.set(row.toolCallId, this.#consoles.get(row.toolCallId) ?? cycle(row.toolCallId));
    }
    this.#consoles = consoles;
    let wait: ResidentAttention["wait"];
    if (pendingInteraction?.owner === "gui") {
      const { request, leaseGeneration } = pendingInteraction;
      wait = {
        id: JSON.stringify(["interaction", request.interactionId, leaseGeneration]),
        kind: request.kind === "approval" || request.kind === "confirm" ? "approval" : "ask",
        itemKey: request.interactionId,
      };
    } else if (this.#plan) wait = { kind: "plan", id: this.#plan.id };
    else {
      const first = consoles.entries().next().value;
      if (first) wait = { kind: "pty", id: first[1], itemKey: first[0] };
    }

    let terminal = this.current.terminal;
    const pending = this.#pending;
    if (pending && pending.stateVersion <= stateVersion) {
      this.#pending = undefined;
      const event = pending.event;
      if (event.kind === "conversation.turn.completed" && pending.runtimeEpoch === runtimeEpoch
        && event.sessionId === sessionId && pending.stateVersion === stateVersion
        && !wait && !pendingInteraction && !snapshot.retry && !snapshot.awaitingAsyncWork
        && !snapshot.isCompacting && !snapshot.isStreaming && !snapshot.pendingMessages) {
        const id = JSON.stringify([runtimeId, runtimeEpoch, sessionId, event.turnId, pending.eventSeq]);
        if (snapshot.lastTurnError) terminal = { id, kind: "error" };
        else if (snapshot.lastTurnOutcome === "completed") terminal = { id, kind: "completed" };
      }
    }
    this.current = { ...(terminal && { terminal }), ...(wait && { wait }), ...(ptyWaiting && { ptyWaiting }) };
  }
}
