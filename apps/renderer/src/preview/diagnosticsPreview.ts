import type { ProcessCaptureKind, ProcessCaptureResult, ProcessDiagnosticsStatus } from "@omp-studio/studio-protocol";

export const PREVIEW_PROCESS_DIAGNOSTICS: ProcessDiagnosticsStatus = {
  platform: "win32",
  captures: ["profile", "report", "memory"],
  authEncryption: { mode: "auto", source: "default", keychainAvailable: true, sealingNewWrites: true },
  predictions: { source: "native-history", offered: 140, accepted: 47 },
};

export function previewDebugCapture(kind: ProcessCaptureKind): ProcessCaptureResult {
  return {
    id: "preview-capture",
    kind,
    capturedAt: Date.now(),
    asset: {
      artifactId: "preview-capture",
      kind: "export",
      name: `omp-${kind}.${kind === "profile" ? "cpuprofile" : "json"}`,
      mimeType: "application/json",
      bytes: 32768,
      sha256: "0".repeat(64),
    },
  };
}
