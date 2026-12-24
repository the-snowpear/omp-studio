import type { ArtifactKind, ArtifactRecord, ArtifactStorageState } from "@omp-studio/studio-protocol";

export const CHROME_ARTIFACT_CHANNELS = {
  chooseDirectory: "omp-studio:desktop:artifacts-directory",
  import: "omp-studio:desktop:artifacts-import",
  export: "omp-studio:desktop:artifacts-export",
  pasteClipboard: "omp-studio:desktop:artifacts-paste-clipboard",
} as const;
export type ArtifactFileResult = { ok: true; cancelled: boolean; artifact?: ArtifactRecord; storage?: ArtifactStorageState } | { ok: false; message: string };
export interface ArtifactImportInput { kind: ArtifactKind; sessionId?: string; workspaceId?: string }
export interface ClipboardMediaPasteInput {
  readonly sessionId?: string;
  readonly workspaceId?: string;
  readonly filesOnly?: boolean;
}
export type ClipboardPasteEntry =
  | { readonly kind: "artifact"; readonly artifact: ArtifactRecord }
  | { readonly kind: "text"; readonly text: string; readonly title?: string };
export type ClipboardMediaPasteResult =
  | {
      readonly ok: true;
      readonly items: readonly ClipboardPasteEntry[];
      readonly skippedOversize: number;
      readonly skippedUnsupported: number;
    }
  | { readonly ok: false; readonly message: string };
export interface ArtifactDesktopApi {
  chooseArtifactDirectory(): Promise<ArtifactFileResult>;
  importArtifact(input: ArtifactImportInput): Promise<ArtifactFileResult>;
  exportArtifact(input: { artifactId: string }): Promise<ArtifactFileResult>;
  pasteClipboardMedia(input: ClipboardMediaPasteInput): Promise<ClipboardMediaPasteResult>;
}
