import { describe, expect, it } from "vitest";
import type { DiagnosticEntry, EnvironmentReadModel, RuntimeConnection } from "@omp-studio/client-contract";
import {
  deriveDiagnosticsView,
  formatDiagnosticEntryMessage,
  formatRuntimeConnectionFacts,
  formatRuntimeDisconnectCopy,
  formatRuntimeUnavailableCopy,
  type I18nT,
} from "./diagnosticsModel";
import { translate } from "./i18n/I18nContext";
import type { Locale, TranslationParams } from "./i18n/types";

const COMMAND_MANIFEST_DRIFT = "managed runtime command manifest hash drift";

function localized(locale: Locale): I18nT {
  return (key, params) => translate(locale, key, params);
}

function diagnosticEntry(message: string, detail: DiagnosticEntry["detail"]): DiagnosticEntry {
  return {
    entryId: "diagnostics-regression" as DiagnosticEntry["entryId"],
    scope: "host",
    level: "error",
    message,
    ...(detail === undefined ? {} : { detail }),
    occurredAt: "2026-10-29T00:00:00.000Z",
  };
}

function driftedRuntime(): RuntimeConnection {
  return {
    status: "unavailable",
    classification: "unavailable",
    unavailableCode: "resolution-rejected",
    unavailableReason: COMMAND_MANIFEST_DRIFT,
  } as RuntimeConnection;
}

function installedEnvironment(): EnvironmentReadModel {
  return {
    platform: "win32",
    arch: "x64",
    authority: {
      authorityId: "auth-1" as EnvironmentReadModel["authority"]["authorityId"],
      authorityEpoch: 1 as EnvironmentReadModel["authority"]["authorityEpoch"],
    },
    runtime: driftedRuntime(),
    installer: { status: "installed", version: "18.0.11-studio.15", signature: "unknown" },
  };
}

describe("diagnostics hero copy", () => {
  // The hero line reported `签名：{sig}` in the field: the template placeholder is
  // `sig` while the caller passed `signature`, and formatTranslation leaves an
  // unmatched placeholder verbatim. Assert on the rendered text, not the params.
  it("substitutes the signature placeholder in every locale", () => {
    for (const locale of ["zh", "en"] as const) {
      const view = deriveDiagnosticsView(
        {
          runtime: driftedRuntime(),
          environment: installedEnvironment(),
          diagnostics: { entries: [], generatedAt: "2026-09-04T13:22:17.000Z" } as never,
        },
        localized(locale),
      );
      expect(view.hero.detail).not.toMatch(/[{}]/u);
      expect(view.hero.detail).toContain(translate(locale, "diagnostics.signatureUnknown"));
    }
  });

  it("localizes a known resolver rejection instead of printing the host sentence", () => {
    for (const locale of ["zh", "en"] as const) {
      const copy = formatRuntimeUnavailableCopy("resolution-rejected", COMMAND_MANIFEST_DRIFT, localized(locale));
      expect(copy.detail).not.toContain(COMMAND_MANIFEST_DRIFT);
      expect(copy.problem).not.toContain(COMMAND_MANIFEST_DRIFT);
      expect(copy.detail).toBe(translate(locale, "diagnostics.rejectedCommandManifestDriftDetail"));
      const legacyHost = formatRuntimeUnavailableCopy("resolution-rejected", COMMAND_MANIFEST_DRIFT, localized(locale), "other");
      expect(legacyHost.detail).toBe(copy.detail);
    }
  });

  it("uses structured rejection codes across hero, checks, facts and diagnostic messages when Host wording changes", () => {
    const runtime: RuntimeConnection = {
      ...driftedRuntime(),
      rejectionCode: "command-manifest-drift",
      // A recognized but different legacy sentence must not override the code.
      unavailableReason: "managed runtime capability hash drift",
    };
    const diagnostic = diagnosticEntry("candidate was not accepted", {
      code: runtime.unavailableCode, reason: runtime.unavailableReason, rejectionCode: runtime.rejectionCode,
    });
    for (const locale of ["zh", "en", "zh"] as const) {
      const t = localized(locale);
      const expectedDetail = t("diagnostics.rejectedCommandManifestDriftDetail");
      const expectedProblem = t("diagnostics.rejectedCommandManifestDriftProblem");
      const view = deriveDiagnosticsView({ runtime }, t);
      expect(view.hero.detail).toContain(expectedDetail);
      expect(view.checks.find(check => check.id === "runtime")?.detail).toBe(expectedProblem);
      expect(formatRuntimeConnectionFacts(runtime, t).find(fact => fact.label === t("diagnostics.factDetail"))?.value).toBe(expectedDetail);
      expect(formatDiagnosticEntryMessage(diagnostic, t)).toBe(expectedProblem);
    }
  });

  // Losing a translation is better than losing evidence, so anything unmapped
  // still reaches the operator verbatim.
  it("falls back to the raw reason for an unmapped rejection", () => {
    const copy = formatRuntimeUnavailableCopy("resolution-rejected", "some brand new resolver reason", undefined, "other");
    expect(copy.detail).toBe("some brand new resolver reason");
  });
});

describe("structured Runtime exit copy", () => {
  it.each([
    { exitCode: 0, exitSignal: null },
    { exitCode: null, exitSignal: "SIGTERM" },
  ])("prefers exit facts over legacy English for $exitCode / $exitSignal", exit => {
    const runtime: RuntimeConnection = {
      status: "disconnected", classification: "managed", disconnectCode: "process-exit",
      disconnectReason: "Runtime process exited (code=99, signal=SIGKILL)", ...exit,
    };
    const diagnostic = diagnosticEntry("Runtime stopped", { code: runtime.disconnectCode, reason: runtime.disconnectReason, ...exit });
    for (const locale of ["zh", "en", "zh"] as const) {
      const t = localized(locale);
      const bits = exit.exitCode === null
        ? t("diagnostics.exitSignal", { signal: exit.exitSignal })
        : t("diagnostics.exitCode", { code: exit.exitCode });
      const detail = t("diagnostics.managedProcessExitedSummary", { bits });
      const problem = t("diagnostics.disconnectProcessExitProblemWithBits", { bits });
      const view = deriveDiagnosticsView({ runtime }, t);
      expect(view.hero.detail).toContain(detail);
      expect(view.checks.find(check => check.id === "runtime")?.detail).toBe(problem);
      expect(formatRuntimeConnectionFacts(runtime, t).find(fact => fact.label === t("diagnostics.factDetail"))?.value).toBe(detail);
      expect(formatDiagnosticEntryMessage(diagnostic, t)).toBe(problem);
    }
  });

  it("preserves legacy process-exit parsing and unknown raw evidence when structured facts are absent", () => {
    for (const locale of ["zh", "en"] as const) {
      const t = localized(locale);
      const reason = "Runtime process exited (code=-1, signal=SIGTERM)";
      const bits = [t("diagnostics.exitCode", { code: -1 }), t("diagnostics.exitSignal", { signal: "SIGTERM" })]
        .join(t("diagnostics.listSeparator"));
      const problem = t("diagnostics.disconnectProcessExitProblemWithBits", { bits });
      expect(formatRuntimeDisconnectCopy("process-exit", reason, t, {}).problem).toBe(problem);
      expect(formatDiagnosticEntryMessage(diagnosticEntry(reason, { code: "process-exit", reason }), t)).toBe(problem);
      expect(formatRuntimeDisconnectCopy("process-exit", "unrecognized old-host failure", t).detail).toBe("unrecognized old-host failure");
      const noStatus = formatRuntimeDisconnectCopy("process-exit", reason, t, { exitCode: null, exitSignal: null });
      expect(noStatus.detail).toBe(t("diagnostics.disconnectProcessExitFallbackDetail"));
      expect(noStatus.problem).toBe(t("diagnostics.disconnectProcessExitProblem"));
    }
  });
});
