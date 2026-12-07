/**
 * Credential-shaped token patterns scrubbed from outbound provider traffic when
 * credential redaction is enabled. Exported so hosts can route the same shapes
 * through reversible obfuscation (keyed placeholders restored before local tool
 * execution) instead of the irreversible `[*_token_redacted]` rewrite below —
 * an irreversible placeholder echoed back in edit-tool `old_string` can never
 * match the real bytes on disk.
 */
export const SENSITIVE_TOKEN_RE =
	/(?<![a-zA-Z0-9_*-])(gh[opusr]_[a-zA-Z0-9_*]{36,}|github_pat_[a-zA-Z0-9_*]{36,}|glpat-[a-zA-Z0-9_*-]{20,}|sk-proj-[a-zA-Z0-9_*-]{36,}|sk-ant-[a-zA-Z0-9_*-]{36,}|sk-[a-zA-Z0-9_*-]{48,})(?![a-zA-Z0-9_*-])/gi;
