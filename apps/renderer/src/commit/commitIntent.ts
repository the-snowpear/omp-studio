/** Opened from Git, Changes or `/commit`. `draft` is the native builtin.commit handle. */
export interface SelectiveCommitIntent {
  readonly key: number;
  readonly draft?: { readonly draftId: string; readonly revision: number; readonly runtimeEpoch?: number; readonly expiresAt?: number };
  readonly instructions?: string;
}

/** Reads the builtin.commit receipt; other command results never open the panel. */
export function selectiveCommitHandoff(result: unknown): Omit<SelectiveCommitIntent, "key"> | undefined {
  const value = result as { requiresConfirmation?: boolean; selectiveCommit?: NonNullable<SelectiveCommitIntent["draft"]>; instructions?: string } | undefined;
  if (value?.requiresConfirmation !== true || !value.selectiveCommit) return undefined;
  return {
    draft: value.selectiveCommit,
    ...(value.instructions?.trim() ? { instructions: value.instructions } : {}),
  };
}
