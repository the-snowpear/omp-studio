/**
 * Provider icon rules, pure: which picture a provider shows.
 *
 * Order in automatic mode: built-in brand (by provider id, then by the host
 * of its website / API URL) → the site's own icon → two-letter monogram.
 * A user choice (upload, site icon, brand or letters) overrides the order.
 */

import { hasBrand } from "../../brands";

export type ProviderIconMode = "auto" | "brand" | "site" | "upload" | "letters";

export const MONOGRAM_TONES = ["violet", "blue", "teal", "pink", "orange", "cyan", "indigo", "rose"] as const;
export type MonogramTone = (typeof MONOGRAM_TONES)[number];

export interface ProviderIconPref {
  readonly mode: ProviderIconMode;
  /** Uploaded picture as a `data:` URL (kept even when another mode is picked). */
  readonly upload?: string | undefined;
  /** Custom monogram text (1–2 characters). */
  readonly letters?: string | undefined;
  /** Monogram color: a tone name or `#rrggbb`. */
  readonly color?: string | undefined;
}

export interface ProviderIconSubject {
  readonly id: string;
  readonly name?: string | undefined;
  /** Website or API base URL; the website is preferred for the site icon. */
  readonly website?: string | undefined;
  readonly endpointUrl?: string | undefined;
}

export type ResolvedProviderIcon =
  | { readonly kind: "brand"; readonly brand: string }
  | { readonly kind: "image"; readonly src: string }
  | { readonly kind: "letters"; readonly text: string; readonly color: string };

/** Host suffix → brand id understood by `brands.tsx`. */
const HOST_BRANDS: ReadonlyArray<readonly [string, string]> = [
  ["openrouter.ai", "openrouter"], ["openai.com", "openai"], ["anthropic.com", "anthropic"],
  ["deepseek.com", "deepseek"], ["moonshot.cn", "moonshot"], ["moonshot.ai", "moonshot"],
  ["bigmodel.cn", "zhipu"], ["z.ai", "zai"], ["dashscope.aliyuncs.com", "qwen"], ["aliyuncs.com", "alibaba"],
  ["siliconflow.cn", "siliconflow"], ["siliconflow.com", "siliconflow"], ["groq.com", "groq"],
  ["mistral.ai", "mistral"], ["x.ai", "xai"], ["generativelanguage.googleapis.com", "gemini"],
  ["aiplatform.googleapis.com", "google-vertex"], ["together.xyz", "together"], ["together.ai", "together"],
  ["fireworks.ai", "fireworks"], ["cerebras.ai", "cerebras"], ["nvidia.com", "nvidia"],
  ["huggingface.co", "huggingface"], ["minimax.chat", "minimax"], ["minimaxi.com", "minimax"], ["minimax.io", "minimax"],
  ["githubcopilot.com", "github-copilot"], ["perplexity.ai", "perplexity"], ["cloudflare.com", "cloudflare"],
  ["openai.azure.com", "azure"], ["azure.com", "azure"], ["amazonaws.com", "aws"], ["vercel.sh", "vercel"], ["vercel.com", "vercel"],
  ["kimi.com", "kimi"], ["litellm.ai", "litellm"],
];

/** Well-known local server ports. */
const PORT_BRANDS: Readonly<Record<string, string>> = { "11434": "ollama", "1234": "lmstudio" };

function parseUrl(raw: string | undefined): URL | undefined {
  if (!raw?.trim()) return undefined;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

export function brandForUrl(raw: string | undefined): string | undefined {
  const url = parseUrl(raw);
  if (!url) return undefined;
  const host = url.hostname.toLowerCase();
  for (const [suffix, brand] of HOST_BRANDS) if (host === suffix || host.endsWith(`.${suffix}`)) return brand;
  return url.port ? PORT_BRANDS[url.port] : undefined;
}

export function providerBrand(subject: ProviderIconSubject): string | undefined {
  if (subject.id && hasBrand(subject.id)) return subject.id;
  return brandForUrl(subject.website) ?? brandForUrl(subject.endpointUrl);
}

/** The URL whose site icon a provider shows: its website, else its API base. */
export function siteIconUrl(subject: ProviderIconSubject): string | undefined {
  return parseUrl(subject.website)?.href ?? parseUrl(subject.endpointUrl)?.href;
}

/** Cache key for a site icon. */
export function siteIconKey(raw: string | undefined): string | undefined {
  return parseUrl(raw)?.origin;
}

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** Two characters: initials of the first two words, else the first two letters; CJK names keep their first two characters. */
export function monogram(name: string | undefined, id: string): string {
  const source = (name?.trim() || id.trim() || "?").replace(/\s*[/(（].*$/u, "") || name?.trim() || id;
  const chars = Array.from(source.replace(/[^\p{L}\p{N}\s_.-]/gu, ""));
  if (chars.length === 0) return "?";
  if (CJK.test(chars[0]!)) return chars.filter((char) => CJK.test(char)).slice(0, 2).join("");
  const words = chars.join("").replace(/([a-z])([A-Z])/gu, "$1 $2").split(/[\s_.-]+/u).filter(Boolean);
  if (words.length >= 2) return (Array.from(words[0]!)[0]! + Array.from(words[1]!)[0]!).toUpperCase();
  const letters = Array.from(words[0] ?? chars.join(""));
  return (letters[0]!.toUpperCase() + (letters[1] ?? "").toLowerCase());
}

export function monogramTone(id: string): MonogramTone {
  let hash = 2166136261;
  for (const char of id) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
  return MONOGRAM_TONES[(hash >>> 0) % MONOGRAM_TONES.length]!;
}

/** CSS color for a tone name or a validated hex value. */
export function monogramColor(color: string | undefined, id: string): string {
  if (color && /^#[0-9a-f]{6}$/iu.test(color)) return color;
  const tone = (MONOGRAM_TONES as readonly string[]).includes(color ?? "") ? color! : monogramTone(id);
  return `var(--tint-${tone})`;
}

export function cleanLetters(value: string): string {
  return Array.from(value.trim()).filter((char) => /[\p{L}\p{N}]/u.test(char)).slice(0, 2).join("");
}

export function resolveProviderIcon(
  subject: ProviderIconSubject,
  pref: ProviderIconPref | undefined,
  siteIcon: string | undefined,
): ResolvedProviderIcon {
  const letters: ResolvedProviderIcon = {
    kind: "letters",
    text: (pref?.letters && cleanLetters(pref.letters)) || monogram(subject.name, subject.id),
    color: monogramColor(pref?.color, subject.id),
  };
  const brand = providerBrand(subject);
  switch (pref?.mode) {
    case "upload": if (pref.upload) return { kind: "image", src: pref.upload }; break;
    case "site": if (siteIcon) return { kind: "image", src: siteIcon }; break;
    case "brand": if (brand) return { kind: "brand", brand }; break;
    case "letters": return letters;
    default: break;
  }
  if (brand) return { kind: "brand", brand };
  if (siteIcon) return { kind: "image", src: siteIcon };
  return letters;
}

/** Automatic site-icon lookups only help providers whose automatic pick would reach the site icon. */
export function wantsSiteIcon(subject: ProviderIconSubject, pref: ProviderIconPref | undefined): boolean {
  if (pref?.mode === "site") return true;
  if (pref?.mode && pref.mode !== "auto") return false;
  return !providerBrand(subject);
}
