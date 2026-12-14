import { expect, it } from "vitest";
import { visit } from "unist-util-visit";
import { contentCorpus } from "../../test/contentCorpus";
import { parseMarkdown } from "./grammar";
import { streamHeal } from "../streamHeal";

const tokens = (source: string, kind: string) => {
  const values: string[] = [];
  visit(parseMarkdown(source), "inlineCode", node => { if (node.data?.hName === kind) values.push(node.value); });
  return values;
};

it("lexes wire atoms before math while preserving code and secret placeholders", () => {
  expect(tokens(contentCorpus.atoms, "omp-token")).toEqual(["$$IMG1$$", "$$VID2$$", "$$ATT3$$", "$$MDL4$$", "$$SEC5$$", "@s:id"]);
  expect(tokens(contentCorpus.atoms, "omp-math")).toEqual([]);
  expect(tokens("```md\n$$IMG1$$ $a*b*c$\n```", "omp-token")).toEqual([]);
});

it("respects slash parity, literal currency and raw TeX operators", () => {
  expect(tokens(contentCorpus.math, "omp-math")).toEqual(["x + y", "x + y", "a*b*c", "x_i^2", "a+b=c", "\\frac{1}{2}"]);
  expect(tokens("$$a+b$$ and $$IMG1$$", "omp-math")).toEqual(["a+b"]);
  expect(tokens("$$\na\n\nb\n$$", "omp-math")).toEqual(["a\n\nb"]);
});

it("keeps CJK punctuation inside emphasis and strike marks", () => {
  expect(parseMarkdown(contentCorpus.cjk).children[0]).toMatchObject({ children: [
    { type: "strong" }, { type: "text" }, { type: "delete" }, { type: "text" }, { type: "emphasis" }, { type: "text" },
  ] });
});

it("only heals the streamed tail outside code, escaped text, math and table rows", () => {
  expect(streamHeal("**growing")).toBe("**growing**");
  expect(streamHeal("~~正在")).toBe("~~正在~~");
  expect(streamHeal("abc `foo")).toBe("abc `foo`");
  for (const source of ["$a*b*c$", "$$IMG1$$", "\\*a", "```tsx\n**a", "`a*b`"]) expect(streamHeal(source)).toBe(source);
  expect(streamHeal("|a|b|\n|-|-|\n|a|b|\n|next")).not.toContain("next");
});
