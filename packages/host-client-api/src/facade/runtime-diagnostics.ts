import { redactText } from "../read-models.js";
import {
  formatRuntimeDisconnectMessage,
  formatRuntimeUnavailableMessage,
  type HostRuntimeAccess,
  type HostRuntimeDisconnect,
  type HostRuntimeUnavailable,
} from "../services.js";

export function unavailableDiagnostic(facts: HostRuntimeUnavailable | undefined): {
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>>;
} {
  if (facts === undefined) {
    return { message: "Runtime is not available" };
  }
  const reason = redactText(facts.reason);
  return {
    message: formatRuntimeUnavailableMessage(facts),
    detail: { code: facts.code, reason, ...(facts.rejectionCode === undefined ? {} : { rejectionCode: facts.rejectionCode }) },
  };
}

export function disconnectDiagnostic(facts: HostRuntimeDisconnect | undefined): {
  readonly message: string;
  readonly detail?: Readonly<Record<string, unknown>>;
} {
  if (facts === undefined) {
    return { message: "Runtime connection was lost" };
  }
  const reason = redactText(facts.reason);
  return {
    message: formatRuntimeDisconnectMessage(facts),
    detail: {
      code: facts.code,
      reason,
      ...(facts.occurredAt === undefined ? {} : { occurredAt: facts.occurredAt }),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    },
  };
}

export function readUnavailable(runtime: HostRuntimeAccess | undefined): HostRuntimeUnavailable | undefined {
  try {
    const facts = runtime?.unavailable?.();
    if (facts === undefined) return undefined;
    const reason = redactText(facts.reason).trim();
    return { code: facts.code, reason, ...(facts.rejectionCode === undefined ? {} : { rejectionCode: facts.rejectionCode }) };
  } catch {
    return undefined;
  }
}
export function readDisconnect(runtime: HostRuntimeAccess | undefined): HostRuntimeDisconnect | undefined {
  try {
    const facts = runtime?.disconnect?.();
    if (facts === undefined) return undefined;
    const reason = redactText(facts.reason).trim();
    return {
      code: facts.code,
      reason,
      ...(facts.occurredAt === undefined ? {} : { occurredAt: facts.occurredAt }),
      ...(facts.exitCode === undefined ? {} : { exitCode: facts.exitCode }),
      ...(facts.exitSignal === undefined ? {} : { exitSignal: facts.exitSignal }),
      ...(facts.autoRespawn === undefined ? {} : { autoRespawn: facts.autoRespawn }),
    };
  } catch {
    return undefined;
  }
}
