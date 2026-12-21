import { languages } from "@codemirror/language-data";
import type { Language } from "./catalog";

export const SYNTAX_MAX_UNITS = 4 * 1024 * 1024;
const descriptions = new Map(languages.map(description => [description.name, description]));
export function editorSyntax(language: Language | undefined) {
  return language?.codeMirror ? descriptions.get(language.codeMirror) : undefined;
}
