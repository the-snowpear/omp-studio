/** Shared by the Chromium probe and character-by-character parser replay. */
export const contentCorpus = {
  containers: [
    "> - nested",
    ">",
    ">   ````tsx file=demo.tsx",
    ">   const demo = <T,>(v: T) => ```",
    ">   ````",
    "",
    "1. first",
    "",
    "   continued with **bold**",
    "",
    "2. second",
    "",
    "Heading",
    "-------",
    "",
    "~~~text",
    "  ``` is data",
    "~~~",
  ].join("\n"),
  references: "See [manual][docs] and [later]. See[^b].\n\nAgain[^a] and again[^b].\n\n[docs]: https://example.org/manual\n[later]: /page\n\n[^a]: first [manual][docs]\n\n[^b]: second",
  cjk: "**「结论」**将保留。~~旧方案（废弃）~~新方案，*《书名》*好看。",
  math: String.raw`\(x + y\) \\(x + y\) \\\(x + y\) \$100 $a*b*c$ $x_i^2$

\[a+b=c\]

$$
\frac{1}{2}
$$`,
  atoms: "## $$IMG1$$ and $$VID2$$\n\n> $$ATT3$$ $$MDL4$$ $$SEC5$$ @s:id\n\n`$$IMG1$$ $x$`",
  safeHtml: "Result<T> and Array<string> <kbd>Ctrl</kbd><br>H<sub>2</sub>O x<sup>2</sup> <mark>亮</mark> <u>下划线</u>\n\n<details><summary>Read</summary>\n\n**body**\n\n</details>",
  alert: "> [!WARNING]\n> Beware **changes**\n\n| key | count |\n| :-- | --: |\n| a | 12 |\n| b | 43 |",
  offsets: "a\\*b &amp; &lt; 😺\r\n\r\n> **nested**\r\n\r\n- 𠮷",
  external: "![remote](https://example.invalid/pixel)\n\n<img src=\"//example.invalid/beacon\" alt=\"beacon\">",
} as const;

export function completionFixture(sample: number): string {
  const sections = Array.from({ length: 18 }, (_, i) => [
    `### Reading point ${sample}.${i}`,
    contentCorpus.cjk + " A **stable** paragraph with `value` and [a link](https://example.org/).",
    "- a short item\n- another one",
    "```ts\nconst value" + i + " = compute(" + sample + ");\n```",
  ].join("\n\n"));
  return [...sections, contentCorpus.containers, contentCorpus.atoms, contentCorpus.alert, "End of stream"].join("\n\n");
}
