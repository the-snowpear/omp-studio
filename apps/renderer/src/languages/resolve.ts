import { aliases } from "../highlight/languages";
import { catalog, languageById, type Language } from "./catalog";

export interface Association {
  readonly kind: "name" | "suffix";
  readonly match: string;
  readonly language: string;
}
export type LanguageDecision = {
  language: Language | undefined;
  reason: "manual" | "projectName" | "projectSuffix" | "filename" | "suffix" | "firstLine" | "ambiguous" | "unknown";
  candidates: readonly Language[];
  association?: Association;
};

export const basename = (path: string) => path.slice(Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/")) + 1);
export function fileSuffixes(path: string): string[] {
  const name = basename(path).toLowerCase(), result: string[] = [];
  for (let i = name.indexOf("."); i >= 0 && i + 1 < name.length; i = name.indexOf(".", i + 1)) result.push(name.slice(i + 1));
  return result;
}
const filenames = new Map<string, string>();
for (const [id, names] of Object.entries({
  docker: ["dockerfile", "containerfile"], shellscript: [".bashrc", ".bash_profile", ".zshrc", ".profile"],
  make: ["makefile", "gnumakefile", "justfile"], cmake: ["cmakelists.txt"],
  json: [".eslintrc", ".prettierrc", ".stylelintrc"], ini: [".gitignore", ".gitattributes", ".npmignore", ".dockerignore", ".editorconfig"],
})) for (const name of names) filenames.set(name, id);

const suffixIndex = new Map<string, Language[]>();
const patterns = catalog.filter(language => language.filename);
for (const language of catalog) for (const extension of language.extensions) {
  const candidates = suffixIndex.get(extension) ?? [];
  if (!candidates.includes(language)) candidates.push(language);
  suffixIndex.set(extension, candidates);
}
// Language aliases are also useful for snippets, but never displace a native file match.
for (const [extension, id] of Object.entries({ ...aliases, "gradle.kts": "kotlin", "d.ts": "typescript" })) {
  const language = languageById(id);
  if (language && !suffixIndex.has(extension)) suffixIndex.set(extension, [language]);
}
const interpreters: Record<string, string> = {
  python: "python", python2: "python", python3: "python", node: "javascript", nodejs: "javascript", bun: "javascript",
  ruby: "ruby", perl: "perl", sh: "shellscript", bash: "shellscript", zsh: "shellscript", fish: "fish", pwsh: "powershell",
  lua: "lua", octave: "octave", julia: "julia", php: "php",
};
function shebang(firstLine: string | undefined) {
  if (!firstLine?.startsWith("#!")) return;
  const command = /^#!\s*(?:\S*\/)?(?:env\s+(?:-S\s+)?)?([a-zA-Z][\w.-]*)(?:\s|$)/.exec(firstLine.slice(0, 200))?.[1];
  return command ? languageById(interpreters[command]) : undefined;
}
export function matchingRule(path: string, rules: readonly Association[], insensitive = false): Association | undefined {
  const name = basename(path);
  const exact = rules.find(item => item.kind === "name" && (insensitive ? item.match.toLowerCase() === name.toLowerCase() : item.match === name));
  if (exact) return exact;
  for (const suffix of fileSuffixes(name)) {
    const rule = rules.find(item => item.kind === "suffix" && item.match === suffix);
    if (rule) return rule;
  }
}

export function resolveLanguage(path: string, options: {
  manual?: string | undefined; rules?: readonly Association[] | undefined; firstLine?: string | undefined; insensitive?: boolean | undefined;
} = {}): LanguageDecision {
  const name = basename(path), lower = name.toLowerCase();
  const explicit = filenames.get(lower) ?? (/^\.env(?:\.|$)/u.test(lower) ? "ini" : undefined);
  const named = languageById(explicit) ?? patterns.find(item => item.filename!.test(name));
  const bySuffix = fileSuffixes(name).map(suffix => suffixIndex.get(suffix)).find(Boolean);
  const candidates = named ? [named] : bySuffix ?? [];
  const manual = languageById(options.manual);
  if (manual) return { language: manual, reason: "manual", candidates };
  const rule = options.rules && matchingRule(name, options.rules, options.insensitive);
  const associated = languageById(rule?.language);
  if (rule && associated) return { language: associated, reason: rule.kind === "name" ? "projectName" : "projectSuffix", candidates, association: rule };
  if (candidates.length === 1) return { language: candidates[0], reason: named ? "filename" : "suffix", candidates };
  const hint = shebang(options.firstLine);
  if (hint && (!candidates.length || candidates.includes(hint))) return { language: hint, reason: "firstLine", candidates };
  return { language: undefined, reason: candidates.length ? "ambiguous" : "unknown", candidates };
}
