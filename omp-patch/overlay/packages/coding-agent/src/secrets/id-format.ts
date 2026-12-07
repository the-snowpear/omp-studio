export const SECRET_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/** Normalize a user-provided name into a canonical secret ID. */
export function normalizeSecretId(raw: string): string | undefined {
	const normalized = raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._]+|[-._]+$/g, "");
	// A slice can expose punctuation at the right edge. Keep normalization
	// idempotent when callers normalize a label before saving or looking it up.
	const id = normalized.length <= 64 ? normalized : normalized.slice(0, 64).replace(/[-._]+$/, "");
	return SECRET_ID_RE.test(id) ? id : undefined;
}
