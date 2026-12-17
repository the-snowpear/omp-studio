import type { StagedPromptImage } from "./commands.js";
import type { RichTextPart, RichTextAtom } from "./conversation.js";

/** A reference, never a credential value or a reversible encoding of one. */
export type SecretAtom = {
  readonly kind: "secret";
  readonly id: string;
  readonly n?: number;
  readonly ephemeral?: boolean;
  readonly ref?: string;
};
/** Public numbered reference to a secret held by the active session. */
export interface SessionSecretMeta {
  readonly ref: string;
  readonly n: number;
}

export interface NamedSecretMeta {
  readonly id: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}
export type SecretsOperation =
  | { readonly kind: "secrets.session.list"; readonly sessionId: string }
  | { readonly kind: "secrets.session.remove"; readonly sessionId: string; readonly ref: number | string }
  | { readonly kind: "secrets.detectPaste"; readonly sessionId: string; readonly text: string }
  | { readonly kind: "secrets.register"; readonly sessionId: string; readonly atom?: SecretAtom; readonly value?: string; readonly name?: string }
  | { readonly kind: "secrets.listMeta"; readonly sessionId: string; readonly optIn?: boolean }
  | { readonly kind: "secrets.remove"; readonly sessionId: string; readonly id: string }
  | { readonly kind: "secrets.activate"; readonly sessionId: string; readonly id: string }
  | { readonly kind: "richText.submit"; readonly clientSubmissionId?: string; readonly sessionId: string; readonly mode: "prompt" | "steer" | "followUp"; readonly literal?: true; readonly text: string; readonly richText: readonly RichTextPart[]; readonly images?: readonly ({ type: "image"; mimeType: string; data: string } | StagedPromptImage)[] };
export const SECRETS_KINDS = ["secrets.detectPaste", "secrets.register", "secrets.listMeta", "secrets.remove", "secrets.activate", "secrets.session.list", "secrets.session.remove", "richText.submit"] as const;
export const SENSITIVE_OPERATION_KINDS = ["secrets.detectPaste", "secrets.register", "secrets.listMeta", "secrets.remove", "secrets.activate", "secrets.session.list"] as const;
export function isSensitiveOperationKind(kind: string): boolean {
  return (SENSITIVE_OPERATION_KINDS as readonly string[]).includes(kind);
}
export interface SecretsResultMap {
  "secrets.session.list": { readonly items: readonly SessionSecretMeta[] };
  "secrets.session.remove": { readonly removed: true; readonly ref: string };
  /** Detected spans are replaced in Runtime before the text is returned. */
  "secrets.detectPaste": { readonly detected: boolean; readonly richText: readonly RichTextPart[]; readonly atoms: readonly SecretAtom[] };
  "secrets.register": { readonly atom: SecretAtom; readonly saved: boolean };
  "secrets.listMeta": { readonly optedIn: boolean; readonly vaultAvailable: boolean; readonly entries: readonly NamedSecretMeta[] };
  "secrets.remove": { readonly removed: boolean };
  "secrets.activate": { readonly atom?: SecretAtom };
  "richText.submit": { readonly started: boolean };
}
export function secretRichTextAtom(atom: SecretAtom): Extract<RichTextAtom, { type: "secret" }> {
  return { type: "secret", id: atom.id, ...(atom.n === undefined ? {} : { n: atom.n }),
    ...(atom.ephemeral === undefined ? {} : { ephemeral: atom.ephemeral }), ...(atom.ref === undefined ? {} : { ref: atom.ref }) };
}
