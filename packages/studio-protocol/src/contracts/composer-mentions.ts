export type ComposerMentionCategory = "files" | "models" | "chat" | "vcs" | "int" | "mcp" | "ssh" | "secrets";
export interface ComposerMentionItem {
  id: string;
  label: string;
  detail?: string;
  category: ComposerMentionCategory;
  insertText: string;
  directory?: boolean;
  namespaceShortcut?: boolean;
  appendSpace?: boolean;
  status?: string;
}
export interface ComposerMentionResult {
  items: ComposerMentionItem[];
}
