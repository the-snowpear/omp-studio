/**
 * Composer magic-keyword helpers. OMP injects a hidden notice when a
 * standalone lowercase word appears in prompt prose — not inside code.
 */

import { containsMagicKeyword, type MagicKeywordId } from "./magicKeywords";

/** Sticky composer keywords (picker). Same three OMP magic words. */
export type MagicKeyword = MagicKeywordId;

/** Prefix both wire representations with the same standalone keyword. */
export function magicKeywordPrefix(text: string, keyword: MagicKeyword | null): string {
  return keyword && !containsMagicKeyword(text, keyword) ? `${keyword}\n` : "";
}
