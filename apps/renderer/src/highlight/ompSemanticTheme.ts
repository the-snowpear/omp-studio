import type { ThemeRegistration } from "shiki/types";

// Sentinel colours are an internal codebook. The worker never transmits a colour
// or arbitrary scope name, and changing the UI palette needs no tokenization.
const scopes = {
  keyword: ["keyword", "storage", "storage.type.function", "keyword.control"],
  operator: ["keyword.operator"],
  punctuation: ["punctuation", "meta.brace", "meta.delimiter"],
  string: ["string", "punctuation.definition.string"],
  escape: ["constant.character.escape"],
  regexp: ["string.regexp", "constant.regexp"],
  number: ["constant.numeric"],
  literal: ["constant.language", "constant.other", "variable.language"],
  comment: ["comment", "punctuation.definition.comment"],
  type: ["entity.name.type", "support.type", "support.class", "entity.name.class", "entity.name.namespace"],
  function: ["entity.name.function", "variable.function", "meta.function-call", "support.function"],
  variable: ["variable", "variable.other"],
  parameter: ["variable.parameter", "meta.function.parameters"],
  property: ["variable.other.property", "support.type.property-name", "meta.object-literal.key", "meta.object.member"],
  tag: ["entity.name.tag", "punctuation.definition.tag", "entity.name.tag.component"],
  attribute: ["entity.other.attribute-name", "entity.other.attribute-value"],
  builtin: ["support.function.builtin", "support.variable", "support.constant", "support.function.powershell"],
  meta: ["meta.preprocessor", "meta.decorator", "entity.name.section", "markup.heading", "keyword.other.directive"],
  invalid: ["invalid", "invalid.illegal"],
} as const;

export const semanticClasses = Object.keys(scopes).map(name => "syn-" + name);
const palette = new Map<string, string>();
export const ompSemanticTheme: ThemeRegistration = {
  name: "omp-semantic",
  type: "light",
  fg: "#000000",
  bg: "#ffffff",
  settings: Object.values(scopes).map((scope, index) => {
    const foreground = "#" + (index + 1).toString(16).padStart(6, "0");
    palette.set(foreground, semanticClasses[index]!);
    return { scope: [...scope], settings: { foreground } };
  }),
};

export function semanticClass(color?: string) {
  return color ? palette.get(color.toLowerCase()) : undefined;
}
