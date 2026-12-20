import { languages } from "@codemirror/language-data";
import type { Language } from "./catalog";

const descriptions = new Map(languages.map(description => [description.name, description]));
export function editorSyntax(language: Language | undefined) {
  return language?.codeMirror ? descriptions.get(language.codeMirror) : undefined;
}
