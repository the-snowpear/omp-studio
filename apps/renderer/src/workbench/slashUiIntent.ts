import type { SlashNativeUi } from "../composer/commands";
import type { SelectiveCommitIntent } from "../commit/commitIntent";

export type SlashUiIntent = SlashNativeUi
  | { readonly ui: "scheduled-prompts" | "conversation-copy" | "conversation-open" | "annotations"; readonly args: string }
  | { readonly ui: "local-files"; readonly name: string }
  | { readonly ui: "selective-commit"; readonly intent: Omit<SelectiveCommitIntent, "key"> };

const SLASH_UI_INTENT_KEY = "omp.slashUiIntent";

export function setSlashUiIntent(intent: SlashUiIntent, targetWindow: Window = window): void {
  try {
    targetWindow.sessionStorage.setItem(SLASH_UI_INTENT_KEY, JSON.stringify(intent));
  } catch {
    /* sessionStorage may be blocked */
  }
  targetWindow.dispatchEvent(new CustomEvent("omp-studio-slash-ui", { detail: intent }));
}

export function takeSlashUiIntent(targetWindow: Window = window): SlashUiIntent | undefined {
  try {
    const raw = targetWindow.sessionStorage.getItem(SLASH_UI_INTENT_KEY);
    if (raw === null) return undefined;
    targetWindow.sessionStorage.removeItem(SLASH_UI_INTENT_KEY);
    // Older windows stored the UI name as plain text.
    return raw.startsWith('"') || raw.startsWith("{") ? JSON.parse(raw) as SlashUiIntent : raw as SlashNativeUi;
  } catch {
    return undefined;
  }
}
