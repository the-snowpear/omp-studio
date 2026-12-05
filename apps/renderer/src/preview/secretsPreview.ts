import type { NamedSecretMeta, SecretAtom } from "@omp-studio/studio-protocol";

/** Metadata and value-free references only. No example credential values. */
export function previewNamedSecrets(): NamedSecretMeta[] {
  return [
    { id: "deploy-token", createdAt: 1796428800000, updatedAt: 1796428800000 },
    { id: "test-service", createdAt: 1796342400000, updatedAt: 1796428800000 },
  ];
}
export const previewSecretAtoms: readonly SecretAtom[] = [
  { kind: "secret", id: "deploy-token" },
  { kind: "secret", id: "e-preview", n: 1, ephemeral: true },
];
