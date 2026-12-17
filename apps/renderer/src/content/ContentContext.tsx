import { createContext, type ReactNode } from "react";
import type { ConversationAtomReferences } from "@omp-studio/studio-protocol";
import type { ComposerChip } from "../composer/types";
import type { ComposerSource } from "./sourceMap";
import type { Footnote } from "./types";

export interface AtomBindings {
  readonly sessionId?: string | undefined;
  readonly references?: ConversationAtomReferences | undefined;
  readonly map?: ComposerSource | undefined;
  readonly capsule?: ((chip: ComposerChip) => ReactNode) | undefined;
}
export const AtomContext = createContext<AtomBindings>({});
export const NoteContext = createContext<{ namespace: string; footnotes: readonly Footnote[] }>({ namespace: "", footnotes: [] });
export const MessagePreset = createContext<"main-conversation" | "subagent" | "static-preview">("main-conversation");
