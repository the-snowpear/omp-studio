export type ComposerMentionCategory = "files" | "models" | "chat" | "vcs" | "int" | "mcp" | "ssh" | "secrets";
export type ComposerCapabilityActivation =
  | { readonly kind: "browser" | "computer" }
  | { readonly kind: "integration"; readonly name: string };

export interface ComposerMentionItem {
  id: string;
  label: string;
  detail?: string;
  category: ComposerMentionCategory;
  insertText: string;
  deprecatedPrefix?: string;
  canonicalPrefix?: string;
  capabilityActivation?: ComposerCapabilityActivation;
  directory?: boolean;
  namespaceShortcut?: boolean;
  appendSpace?: boolean;
  status?: string;
}
export interface ComposerMentionResult {
  items: ComposerMentionItem[];
}
