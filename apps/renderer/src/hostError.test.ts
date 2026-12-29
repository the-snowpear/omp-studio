import { describe, expect, it, vi } from "vitest";
import type {
  ClientEvent,
  CommandReceipt,
  CommandRequestId,
  CommandState,
  StudioClient,
  SubscriptionScope,
  Unsubscribe,
} from "@omp-studio/client-contract";

import { hostErrorMessage, isRuntimeSnapshotUnavailable, waitReceipt } from "./hostError";

const REQ = "req-1" as CommandRequestId;

describe("hostErrorMessage", () => {
  // The exact rejection the desktop transport produces for a Host
  // `UNAVAILABLE` ClientError: a plain `{ code, message }` object (NOT an
  // Error instance) whose message carries Electron's invoke wrapper.
  const snapshotReject = {
    code: "TRANSPORT_ERROR",
    message:
      "Error invoking remote method 'omp-studio:desktop:command': UNAVAILABLE: prediction.prepare requires a Runtime snapshot",
  } as const;

  it("strips the invoke prefix from a plain object (transport rejections)", () => {
    expect(hostErrorMessage(snapshotReject, "Prediction unavailable")).toBe(
      "UNAVAILABLE: prediction.prepare requires a Runtime snapshot",
    );
  });

  it("strips the invoke prefix from an Error instance", () => {
    const error = new Error(
      "Error invoking remote method 'omp-studio:desktop:command': UNAVAILABLE: prediction.prepare requires a Runtime snapshot",
    );
    expect(hostErrorMessage(error, "Prediction unavailable")).toBe(
      "UNAVAILABLE: prediction.prepare requires a Runtime snapshot",
    );
  });

  it("keeps an unprefixed message intact", () => {
    expect(hostErrorMessage({ code: "FAILED", message: "boom" }, "fallback")).toBe("boom");
  });

  it("falls back when there is no usable message", () => {
    expect(hostErrorMessage(undefined, "Prediction unavailable")).toBe("Prediction unavailable");
    expect(hostErrorMessage({ code: "FAILED" }, "Prediction unavailable")).toBe("Prediction unavailable");
  });
});

describe("isRuntimeSnapshotUnavailable", () => {
  it("matches the transient Runtime-snapshot rejection", () => {
    const snapshotReject = {
      code: "TRANSPORT_ERROR",
      message:
        "Error invoking remote method 'omp-studio:desktop:command': UNAVAILABLE: prediction.prepare requires a Runtime snapshot",
    };
    expect(isRuntimeSnapshotUnavailable(snapshotReject)).toBe(true);
    expect(
      isRuntimeSnapshotUnavailable(new Error("UNAVAILABLE: prediction.prepare requires a Runtime snapshot")),
    ).toBe(true);
  });

  it("does not match unrelated rejections", () => {
    expect(isRuntimeSnapshotUnavailable({ code: "FAILED", message: "boom" })).toBe(false);
    expect(isRuntimeSnapshotUnavailable(new Error("Error invoking remote method 'omp-studio:desktop:command': CAPABILITY_UNAVAILABLE: nope"))).toBe(false);
    expect(isRuntimeSnapshotUnavailable(undefined)).toBe(false);
  });
});

interface FakeClientHooks {
  setCommand(id: string, command: unknown): void;
  emitEvent(event: ClientEvent): void;
}

/** StudioClientImpl-shaped fake: getState + onState + subscribe fan-out. */
function fakeClient(initial: Record<string, CommandState> = {}): StudioClient & FakeClientHooks {
  const commands: Record<string, CommandState> = { ...initial };
  const stateListeners = new Set<() => void>();
  const eventListeners = new Set<(event: ClientEvent) => void>();
  const client = {
    getState: () => ({ commands }),
    onState(listener: () => void): Unsubscribe {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    subscribe(scope: SubscriptionScope, listener: (event: ClientEvent) => void): Unsubscribe {
      void scope;
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    async bootstrap() {
      throw new Error("unused");
    },
    async query() {
      throw new Error("unused");
    },
    async command() {
      throw new Error("unused");
    },
    async close() {
      throw new Error("unused");
    },
    setCommand(id: string, command: unknown) {
      if (command === undefined) delete commands[id];
      else commands[id] = command as CommandState;
      for (const listener of [...stateListeners]) listener();
    },
    emitEvent(event: ClientEvent) {
      for (const listener of [...eventListeners]) listener(event);
    },
  };
  return client as StudioClient & FakeClientHooks;
}

const accepted = (): CommandState =>
  ({
    requestId: REQ,
    commandName: "core.steer",
    status: "accepted",
    acceptedAt: "2026-01-01T00:00:00.000Z",
  }) as unknown as CommandState;

function receipt(status: CommandReceipt["status"], extra: Record<string, unknown> = {}): CommandReceipt {
  return {
    requestId: REQ,
    commandName: "core.steer",
    status,
    observedAt: "2026-01-01T00:00:00.000Z",
    ...extra,
  } as CommandReceipt;
}

const outcomeUnknown = (reason: string): CommandState =>
  receipt("outcome_unknown", { reason }) as unknown as CommandState;

const cursorlessEvent = (kind: ClientEvent["kind"], payload: Record<string, unknown>): ClientEvent =>
  ({ kind, ...payload }) as ClientEvent;

describe("waitReceipt", () => {
  it("preserves native command failure even when the bridge completed its dispatch", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    const pending = waitReceipt(client, REQ);
    client.emitEvent(cursorlessEvent("command.receipt", {
      receipt: receipt("completed", {
        commandName: "operator.invoke",
        result: { output: ["Usage: /prewalk [into] | restart [from] [into] | off"], result: { consumed: true, failed: true } },
      }),
    }));
    await expect(pending).rejects.toThrow("Usage: /prewalk");
  });

  it("resolves with the result when a terminal command.receipt event arrives", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    const pendingPromise = waitReceipt(client, REQ, 2_000);
    client.emitEvent(
      cursorlessEvent("command.receipt", {
        receipt: receipt("completed", { result: { ok: true } }),
      }),
    );
    await expect(pendingPromise).resolves.toEqual({ ok: true });
  });

  it("settles with the real reason when a re-bootstrap marks the command outcome_unknown — not the timeout", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    const pendingPromise = waitReceipt(client, REQ, 1_000);
    // The reducer transitions the in-flight command on bootstrap.set, with no
    // command.receipt event emitted for this requestId.
    client.setCommand(REQ, outcomeUnknown("client re-bootstrapped; outcome unknown"));
    await expect(pendingPromise).rejects.toMatchObject({
      code: "OUTCOME_UNKNOWN",
      message: "client re-bootstrapped; outcome unknown",
    });
  });

  it("settles with the real reason when a runtime epoch change marks the command outcome_unknown", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    const pendingPromise = waitReceipt(client, REQ, 1_000);
    client.setCommand(REQ, outcomeUnknown("runtime epoch changed; outcome unknown"));
    await expect(pendingPromise).rejects.toMatchObject({
      code: "OUTCOME_UNKNOWN",
      message: "runtime epoch changed; outcome unknown",
    });
  });

  it("rejects with the receipt error when the receipt is failed", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    const pendingPromise = waitReceipt(client, REQ, 2_000);
    client.emitEvent(
      cursorlessEvent("command.receipt", {
        receipt: receipt("failed", { error: { code: "CAPABILITY_UNAVAILABLE", message: "nope" } }),
      }),
    );
    await expect(pendingPromise).rejects.toEqual({
      code: "CAPABILITY_UNAVAILABLE",
      message: "nope",
    });
  });

  it("times out with 等待 Host 回执超时 only when nothing settles", async () => {
    const client = fakeClient({ [REQ]: accepted() });
    await expect(waitReceipt(client, REQ, 30)).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: "等待 Host 回执超时",
    });
  });

  it("returns the terminal state immediately when it already exists", async () => {
    const client = fakeClient({ [REQ]: outcomeUnknown("client re-bootstrapped; outcome unknown") });
    await expect(waitReceipt(client, REQ, 200)).rejects.toMatchObject({
      code: "OUTCOME_UNKNOWN",
      message: "client re-bootstrapped; outcome unknown",
    });
  });
});

it("keeps a human folder picker pending beyond the protocol deadline and applies its eventual result", async () => {
  vi.useFakeTimers();
  try {
    const client = fakeClient({ [REQ]: { ...accepted(), commandName: "workspace.pick" } as CommandState });
    let settled = false;
    const pending = waitReceipt(client, REQ, null);
    void pending.then(() => { settled = true; }, () => { settled = true; });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(settled).toBe(false);
    client.emitEvent(cursorlessEvent("command.receipt", {
      receipt: { ...receipt("completed", { result: { workspace: "selected-after-three-minutes" } }), commandName: "workspace.pick" },
    }));
    await expect(pending).resolves.toEqual({ workspace: "selected-after-three-minutes" });
  } finally {
    vi.useRealTimers();
  }
});
