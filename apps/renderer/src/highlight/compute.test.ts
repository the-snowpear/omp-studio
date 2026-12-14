import { expect, it } from "vitest";
import { computeHighlight, computeHighlightBatch } from "./compute";
import { HIGHLIGHT_MAX_UNITS, validateTokens } from "./protocol";
import { normalizeHighlightLanguage } from "./languages";

it.each([
  ["ts", 'export class App extends Base { run(x: number) { return "hello" + x; } }\n'],
  ["typescriptreact", 'const app = <Demo msg="值" />;\r\n// second\r\n'],
  ["python", '@decorator\ndef greet(name):\n    print(f"Hello {name}")\n'],
  ["html", '<script>const x = 1;</script><style>a {color: red}</style>'],
  ["vue", '<template><span>{{ message }}</span></template>\n<script setup lang="ts">const message = "hello"</script>'],
  ["rust", 'fn main() { let message: &str = "你好😺"; }'],
  ["sql", 'SELECT * FROM users WHERE id = 5;'], ["json", '{"name": "值", "ok": true}'],
  ["bash", 'echo "$PATH" # note'], ["markdown", '# Title\n**strong** and *emphasis*'],
  ["ps1", 'Get-Location\nWrite-Output "hello"'],
])("uses TextMate with exact text and closed semantic classes for %s", async (language, code) => {
  const tokens = await computeHighlight(language, code);
  expect(tokens.some(token => token.type === "span" && token.classes[0]?.startsWith("syn-"))).toBe(true);
  expect(validateTokens(tokens, code)).toBe(true);
});

it("isolates matches and rejects unsupported and oversized source before highlighting", async () => {
  const source = "/* unfinished\u0000const next = 42;";
  const tokens = await computeHighlightBatch("ts", source);
  expect(validateTokens(tokens, source)).toBe(true);
  expect(tokens).toContainEqual({ type: "span", classes: ["syn-keyword"], children: [{ type: "text", value: "const" }] });
  expect(normalizeHighlightLanguage("TSX")).toBe("tsx");
  await expect(computeHighlight("unknown-language", "x")).rejects.toThrow();
  await expect(computeHighlight("ts", "x".repeat(HIGHLIGHT_MAX_UNITS + 1))).rejects.toThrow();
});
