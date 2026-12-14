// Keep the grammar list independent so Rollup can remove all worker-only imports from the renderer.
const grammars = [
  "bat", "c", "cmake", "cpp", "csharp", "css", "csv", "dart", "diff",
  "docker", "elixir", "fish", "gdscript", "go", "graphql", "haskell", "html", "ini",
  "java", "javascript", "json", "json5", "jsonc", "jsx", "kotlin", "latex", "less",
  "lua", "make", "markdown", "mdx", "nginx", "objective-c", "objective-cpp", "perl", "php",
  "powershell", "python", "r", "ruby", "rust", "scala", "scss", "shellscript", "sql",
  "svelte", "swift", "terraform", "toml", "tsx", "typescript", "vb", "vue", "wasm",
  "xml", "yaml", "zig",
] as const;
export type Grammar = typeof grammars[number];
const supported: ReadonlySet<string> = new Set(grammars);

// Keep the dynamic imports explicit so the packaged ES worker can load only the requested grammar.
export const languageLoaders = {
  "bat": () => import("@shikijs/langs/bat"),
  "c": () => import("@shikijs/langs/c"),
  "cmake": () => import("@shikijs/langs/cmake"),
  "cpp": () => import("@shikijs/langs/cpp"),
  "csharp": () => import("@shikijs/langs/csharp"),
  "css": () => import("@shikijs/langs/css"),
  "csv": () => import("@shikijs/langs/csv"),
  "dart": () => import("@shikijs/langs/dart"),
  "diff": () => import("@shikijs/langs/diff"),
  "docker": () => import("@shikijs/langs/docker"),
  "elixir": () => import("@shikijs/langs/elixir"),
  "fish": () => import("@shikijs/langs/fish"),
  "gdscript": () => import("@shikijs/langs/gdscript"),
  "go": () => import("@shikijs/langs/go"),
  "graphql": () => import("@shikijs/langs/graphql"),
  "haskell": () => import("@shikijs/langs/haskell"),
  "html": () => import("@shikijs/langs/html"),
  "ini": () => import("@shikijs/langs/ini"),
  "java": () => import("@shikijs/langs/java"),
  "javascript": () => import("@shikijs/langs/javascript"),
  "json": () => import("@shikijs/langs/json"),
  "json5": () => import("@shikijs/langs/json5"),
  "jsonc": () => import("@shikijs/langs/jsonc"),
  "jsx": () => import("@shikijs/langs/jsx"),
  "kotlin": () => import("@shikijs/langs/kotlin"),
  "latex": () => import("@shikijs/langs/latex"),
  "less": () => import("@shikijs/langs/less"),
  "lua": () => import("@shikijs/langs/lua"),
  "make": () => import("@shikijs/langs/make"),
  "markdown": () => import("@shikijs/langs/markdown"),
  "mdx": () => import("@shikijs/langs/mdx"),
  "nginx": () => import("@shikijs/langs/nginx"),
  "objective-c": () => import("@shikijs/langs/objective-c"),
  "objective-cpp": () => import("@shikijs/langs/objective-cpp"),
  "perl": () => import("@shikijs/langs/perl"),
  "php": () => import("@shikijs/langs/php"),
  "powershell": () => import("@shikijs/langs/powershell"),
  "python": () => import("@shikijs/langs/python"),
  "r": () => import("@shikijs/langs/r"),
  "ruby": () => import("@shikijs/langs/ruby"),
  "rust": () => import("@shikijs/langs/rust"),
  "scala": () => import("@shikijs/langs/scala"),
  "scss": () => import("@shikijs/langs/scss"),
  "shellscript": () => import("@shikijs/langs/shellscript"),
  "sql": () => import("@shikijs/langs/sql"),
  "svelte": () => import("@shikijs/langs/svelte"),
  "swift": () => import("@shikijs/langs/swift"),
  "terraform": () => import("@shikijs/langs/terraform"),
  "toml": () => import("@shikijs/langs/toml"),
  "tsx": () => import("@shikijs/langs/tsx"),
  "typescript": () => import("@shikijs/langs/typescript"),
  "vb": () => import("@shikijs/langs/vb"),
  "vue": () => import("@shikijs/langs/vue"),
  "wasm": () => import("@shikijs/langs/wasm"),
  "xml": () => import("@shikijs/langs/xml"),
  "yaml": () => import("@shikijs/langs/yaml"),
  "zig": () => import("@shikijs/langs/zig"),
} as const satisfies Record<Grammar, () => Promise<unknown>>;

const aliases: Readonly<Record<string, Grammar>> = {
  ts: "typescript", mts: "typescript", cts: "typescript", typescriptreact: "tsx",
  js: "javascript", mjs: "javascript", cjs: "javascript", javascriptreact: "jsx", node: "javascript", bun: "javascript",
  py: "python", pyi: "python", pyw: "python", sh: "shellscript", shell: "shellscript", bash: "shellscript", zsh: "shellscript",
  cmd: "bat", batch: "bat", pwsh: "powershell", ps1: "powershell", psm1: "powershell", psd1: "powershell",
  yml: "yaml", md: "markdown", rs: "rust", cs: "csharp", "c#": "csharp", "c++": "cpp",
  cxx: "cpp", hpp: "cpp", cc: "cpp", hh: "cpp", hxx: "cpp", ino: "cpp", h: "c",
  htm: "html", svg: "xml", plist: "xml", csproj: "xml", props: "xml", targets: "xml", xhtml: "html",
  jsonl: "json", cfg: "ini", conf: "ini", properties: "ini", env: "ini",
  kt: "kotlin", kts: "kotlin", rb: "ruby", erb: "ruby", gemspec: "ruby", gql: "graphql",
  wat: "wasm", wast: "wasm", patch: "diff", sass: "scss", m: "objective-c", objc: "objective-c",
  objectivec: "objective-c", mm: "objective-cpp", pl: "perl", pm: "perl", gradle: "java",
  makefile: "make", dockerfile: "docker", vbnet: "vb", tf: "terraform", ex: "elixir", hs: "haskell",
};

export function normalizeHighlightLanguage(language?: string): Grammar | undefined {
  const id = language?.trim().toLowerCase();
  if (!id) return;
  const mapped = Object.hasOwn(aliases, id) ? aliases[id]! : id;
  return supported.has(mapped) ? mapped as Grammar : undefined;
}
