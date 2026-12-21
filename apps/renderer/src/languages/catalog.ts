import { aliases, grammars, type Grammar } from "../highlight/languages";
import { codeMirrorMetadata } from "./codeMirrorMetadata";

export type Language = {
  id: string;
  name: string;
  aliases: readonly string[];
  extensions: readonly string[];
  codeMirror?: string;
  shiki?: Grammar;
  filename?: RegExp;
};

const ids: Record<string, string> = {
  "C++": "cpp", "C#": "csharp", "F#": "fsharp", "Objective-C++": "objective-cpp", "VB.NET": "vb",
  "Properties files": "ini", Dockerfile: "docker", Shell: "shellscript", WebAssembly: "wasm",
};
const names: Partial<Record<Grammar, string>> = {
  bat: "Batch", csv: "CSV", elixir: "Elixir", fish: "Fish", gdscript: "GDScript", graphql: "GraphQL",
  jsonc: "JSONC", json5: "JSON5", make: "Makefile", mdx: "MDX", svelte: "Svelte", terraform: "Terraform", zig: "Zig",
};

const entries = new Map<string, Language>();
export const plain: Language = { id: "plaintext", name: "Plain text", aliases: ["text", "txt"], extensions: ["txt"] };
entries.set(plain.id, plain);

for (const { name, aliases, extensions, pattern, flags } of codeMirrorMetadata) {
  const id = ids[name] ?? name.toLowerCase().replace(/\s+/gu, "-");
  entries.set(id, {
    id, name, aliases, extensions: extensions.map(ext => ext.toLowerCase()), codeMirror: name,
    ...(pattern ? { filename: new RegExp(pattern, flags) } : {}),
  });
}
for (const shiki of grammars) {
  const current = entries.get(shiki);
  const extra = Object.keys(aliases).filter(key => aliases[key] === shiki);
  entries.set(shiki, {
    id: shiki, name: names[shiki] ?? shiki, ...current, shiki,
    aliases: [...new Set([...(current?.aliases ?? []), ...extra])],
    extensions: current?.extensions ?? [shiki],
  });
}

export const catalog = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
export const languageById = (id?: string | null) => id ? entries.get(id) : undefined;
export const languageName = (language: Language | undefined, zh: boolean) =>
  language === plain ? (zh ? "纯文本" : "Plain text") : language?.name ?? (zh ? "未识别" : "Unrecognized");
export function findLanguages(search: string) {
  const query = search.trim().toLowerCase().replace(/^\./u, "");
  return catalog.filter(item => item !== plain &&
    [item.name, item.id, ...item.aliases, ...item.extensions].some(key => key.toLowerCase().includes(query)));
}
