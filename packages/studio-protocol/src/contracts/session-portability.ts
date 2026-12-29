export interface PortableAsset { artifactId: string; kind: "export"; name: string; mimeType: string; bytes: number; sha256: string }
export interface PortableExport { id: string; format: "pack" | "anonymous"; asset: PortableAsset; warnings: string[]; members: number }
export interface SessionImportPreview { token: string; expiresAt: number; sourceSessionId: string; title: string; sourceDirectory: string; destinationDirectory: string; upstreamVersion: string; messages: number; artifacts: number; blobs: number; conflicts: boolean }
export interface SessionPortabilityStatus { phase: "idle" | "preparing" | "exporting" | "importing" | "complete" | "failed"; preview?: SessionImportPreview; exported?: PortableExport; imported?: { sessionId: string; mode: "created" | "forked"; workspaceId?: string; cwd?: string }; error?: string }
/** Editable summary produced from the current branch by the local Runtime. */
export interface LocalHandoffBrief {
  readonly sessionId: string;
  readonly brief: string;
  readonly source: "local";
}

export type SessionPortabilityOperation =
  | { kind: "session.move"; sessionId: string; targetPath: string }
  | { kind: "session.handoff.local.prepare"; sessionId: string; customInstructions?: string }
  | { kind: "session.handoff.local.save"; sessionId: string }
  | { kind: "session.handoff.local.commit"; sessionId: string; brief: string }
  | { kind: "session.portability.pack"; sessionId: string; targetSessionId: string }
  | { kind: "session.portability.anonymize"; sessionId: string; targetSessionId: string }
  | { kind: "session.portability.prepare"; sessionId: string; artifactId: string; targetWorkspaceId?: string; targetCwd?: string; inputTransfers?: Array<{ artifactId: string; transferId: string }> }
  | { kind: "session.portability.import"; sessionId: string; token: string }
  | { kind: "session.portability.cancel"; sessionId: string; token: string }
  | { kind: "session.portability.moved"; sessionId: string; targetSessionId: string; label: string }
  | { kind: "session.portability.status"; sessionId: string };
export interface SessionPortabilityResultMap {
  "session.move": { moved: true; cwd: string; silent: boolean };
  "session.handoff.local.prepare": LocalHandoffBrief;
  "session.handoff.local.save": { savedPath: string };
  "session.handoff.local.commit": { handedOff: true; sessionId: string; newSessionId: string };
  "session.portability.pack": PortableExport;
  "session.portability.anonymize": PortableExport;
  "session.portability.prepare": SessionImportPreview;
  "session.portability.import": { sessionId: string; mode: "created" | "forked"; workspaceId?: string; cwd?: string };
  "session.portability.cancel": { cancelled: true };
  "session.portability.moved": { marked: true };
  "session.portability.status": SessionPortabilityStatus;
}
export const SESSION_PORTABILITY_KINDS = ["session.move", "session.handoff.local.prepare", "session.handoff.local.save", "session.handoff.local.commit", "session.portability.pack", "session.portability.anonymize", "session.portability.prepare", "session.portability.import", "session.portability.cancel", "session.portability.moved", "session.portability.status"] as const;
export function isSessionPortabilityKind(kind: string): kind is SessionPortabilityOperation["kind"] { return (SESSION_PORTABILITY_KINDS as readonly string[]).includes(kind); }
