import type { ArtifactRecord } from "./artifacts.js";

export type ProcessCaptureKind = "profile" | "report" | "memory";
export type ProcessCapture = { kind: ProcessCaptureKind; seconds?: number };
export interface AuthEncryptionDiagnostic {
  mode: "auto" | "on" | "off";
  source: "default" | "environment" | "global";
  keychainAvailable: boolean;
  /** State of the open local store. Omitted when the store is owned elsewhere. */
  sealingNewWrites?: boolean;
}
export interface ProcessDiagnosticsStatus {
  platform: string;
  captures: ProcessCaptureKind[];
  unavailableReason?: "artifact-channel";
  authEncryption: AuthEncryptionDiagnostic;
  predictions?: { source: "native-history"; offered: number; accepted: number };
}
export interface ProcessCaptureResult {
  id: string;
  capturedAt: number;
  kind: ProcessCaptureKind;
  asset: Pick<ArtifactRecord, "artifactId" | "name" | "mimeType" | "bytes" | "sha256"> & { kind: "export" };
}
export type ProcessDiagnosticsOperation =
  | { kind: "diagnostics.debug.status"; sessionId: string }
  | { kind: "diagnostics.debug.capture"; sessionId: string; capture: ProcessCapture };
export interface ProcessDiagnosticsResultMap {
  "diagnostics.debug.status": ProcessDiagnosticsStatus;
  "diagnostics.debug.capture": ProcessCaptureResult;
}
export const PROCESS_DIAGNOSTICS_KINDS = ["diagnostics.debug.status", "diagnostics.debug.capture"] as const;
export const PROCESS_DIAGNOSTICS_READ_KINDS = ["diagnostics.debug.status"] as const;
