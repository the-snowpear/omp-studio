/**
 * Provider icon lookup IPC contract (Main ⇄ sandboxed preload).
 *
 * Not a Host / Studio Bridge surface: the renderer hands over a provider's
 * website or API base URL, Main fetches the site's icon with the system proxy
 * and returns a small `data:` URL (the renderer CSP admits no remote images).
 */

export const PROVIDER_ICON_CHANNEL = "omp-studio:desktop:provider-icon" as const;

export interface ProviderIconInput {
  readonly url: string;
}

export type ProviderIconResult =
  | { readonly ok: true; readonly icon: string }
  /** `skipped`: loopback, private or bare-IP hosts are never contacted. */
  | { readonly ok: false; readonly reason: "skipped" | "not-found" | "invalid" };

const MAX_URL = 2048;

export function parseProviderIconInput(value: unknown): ProviderIconInput | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const url = (value as { url?: unknown }).url;
  if (typeof url !== "string" || url.length === 0 || url.length > MAX_URL) return undefined;
  return { url };
}
