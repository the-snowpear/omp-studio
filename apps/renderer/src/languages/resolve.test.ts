import { describe, expect, it } from "vitest";
import { languages } from "@codemirror/language-data";
import { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { classHighlighter, highlightTree } from "@lezer/highlight";
import { fileBadge } from "../files/formats";
import { isLikelyInlineFileReference } from "../files/references";
import { isSensitive } from "../explorer-types";
import { editorSyntax } from "./editorSyntax";
import { catalog, findLanguages } from "./catalog";
import { resolveLanguage } from "./resolve";

describe("built-in language recognition", () => {
  it("offers every installed editor grammar and preserves competing extensions", () => {
    for (const description of languages) {
      const entry = catalog.find(item => item.codeMirror === description.name);
      expect(editorSyntax(entry), description.name).toBe(description);
      for (const suffix of description.extensions) {
        expect(resolveLanguage("sample." + suffix).candidates, suffix).toContain(entry);
      }
    }
    expect(resolveLanguage("solve.m").candidates.map(item => item.name)).toEqual(["Mathematica", "Objective-C", "Octave"]);
    expect(resolveLanguage("solve.m").language).toBeUndefined();
    expect(findLanguages("objc").map(item => item.id)).toContain("objective-c");
  });
  it.each([
    ["hello.lua", "Lua", "local n = 42"], ["app.cc", "C++", "int answer = 42;"],
    ["CMakeLists.txt", "CMake", "set(NAME \"Studio\")"], ["sample.cmake.in", "CMake", "set(NAME \"Studio\")"],
  ])("loads and colors %s with the displayed grammar", async (path, language, code) => {
    const decision = resolveLanguage(path);
    expect(fileBadge(path, false).label).toBe(language);
    const grammar = await editorSyntax(decision.language)!.load();
    const state = EditorState.create({ doc: code, extensions: [grammar] });
    const spans: string[] = [];
    highlightTree(syntaxTree(state), classHighlighter, (from, to) => spans.push(code.slice(from, to)));
    expect(spans.length).toBeGreaterThan(0);
  });
  it("keeps read-only highlighting separate from editable syntax and unknown files", () => {
    for (const id of ["svelte", "jsonc", "zig"]) {
      const { language } = resolveLanguage("file." + id);
      expect(language?.shiki).toBe(id);
      expect(editorSyntax(language)).toBeUndefined();
    }
    expect(fileBadge("demo.acme", false).badge).not.toBe("TXT");
    expect(resolveLanguage("run", { firstLine: "#!/usr/bin/env python3" }).language?.id).toBe("python");
    expect(resolveLanguage("run", { firstLine: "#!/usr/bin/not-bash" }).language).toBeUndefined();
    expect(resolveLanguage("solve.m", { firstLine: "#!/usr/bin/octave" }).language?.id).toBe("octave");
    expect(isSensitive(".env.production")).toBe(true);
    expect(isSensitive(".env.example")).toBe(false);
  });
  it("limits bare inline probes even when a file could have a language association", () => {
    for (const path of ["hello.lua", "app.cc", "app.zig", "CMakeLists.txt"]) expect(isLikelyInlineFileReference(path)).toBe(true);
    for (const path of ["client.query", "obj.key", "Array.map", "demo.acme"]) expect(isLikelyInlineFileReference(path)).toBe(false);
  });
  it("resolves manual choices before project names, longest suffixes and built-in rules", () => {
    const rules = [
      { kind: "suffix", match: "ts", language: "python" },
      { kind: "name", match: "special.d.ts", language: "lua" },
      { kind: "suffix", match: "d.ts", language: "rust" },
    ] as const;
    expect(resolveLanguage("src/special.d.ts", { rules, manual: "plaintext" }).language?.id).toBe("plaintext");
    expect(resolveLanguage("src/special.d.ts", { rules }).language?.id).toBe("lua");
    expect(resolveLanguage("test.d.TS", { rules }).language?.id).toBe("rust");
    expect(resolveLanguage("test.ts", { rules }).language?.id).toBe("python");
    expect(resolveLanguage("test.ts").language?.id).toBe("typescript");
  });
});
