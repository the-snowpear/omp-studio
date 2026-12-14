import { createHighlighterCore } from "shiki/core";
import { createJavaScriptRegexEngine } from "@shikijs/engine-javascript";
import { languageLoaders, normalizeHighlightLanguage, type Grammar } from "./languages";
import { ompSemanticTheme, semanticClass } from "./ompSemanticTheme";
import type { HighlightToken } from "./protocol";

const createCore = () => createHighlighterCore({
  themes: [ompSemanticTheme], langs: [], engine: createJavaScriptRegexEngine({ forgiving: true }),
});
let core: ReturnType<typeof createCore> | undefined;
const loading = new Map<Grammar, Promise<void>>();

export async function tokenizer(language: string) {
  const id = normalizeHighlightLanguage(language);
  if (!id) throw new Error("unknown-language");
  const engine = await (core ??= createCore());
  if (!engine.getLoadedLanguages().includes(id)) {
    let pending = loading.get(id);
    if (!pending) {
      pending = engine.loadLanguage(languageLoaders[id]()).finally(() => loading.delete(id));
      loading.set(id, pending);
    }
    await pending;
  }

  return (source: string): HighlightToken[] => {
    const lines = engine.codeToTokensBase(source, { lang: id, theme: "omp-semantic" });
    const result: HighlightToken[] = [];
    let offset = 0;
    const append = (value: string, cls?: string) => {
      if (!value) return;
      const last = result.at(-1);
      if (!cls && last?.type === "text") { last.value += value; return; }
      if (cls && last?.type === "span" && last.classes[0] === cls && last.children[0]?.type === "text") {
        last.children[0].value += value;
        return;
      }
      const text = { type: "text" as const, value };
      result.push(cls ? { type: "span", classes: [cls], children: [text] } : text);
    };
    for (const line of lines) for (const token of line) {
      if (token.offset > offset) append(source.slice(offset, token.offset));
      append(token.content, semanticClass(token.color));
      offset = token.offset + token.content.length;
    }
    append(source.slice(offset));
    return result;
  };
}
