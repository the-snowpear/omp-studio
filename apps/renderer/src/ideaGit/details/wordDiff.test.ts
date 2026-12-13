import { expect, it } from "vitest";
import { wordChanges } from "./wordDiff";

/** 把区间套回原文，看高亮的是哪几个字。 */
const picked = (text: string, ranges: readonly (readonly [number, number])[]): string[] => ranges.map(([start, end]) => text.slice(start, end));

it("marks the words that differ on each side, leaving the common head and tail alone", () => {
  const left = "  return cache.get(source);";
  const right = "  const entry = cache.get(source);";
  const changes = wordChanges(left, right);
  expect(picked(left, changes.left)).toEqual(["return"]);
  expect(picked(right, changes.right)).toEqual(["const", "entry = "]);
});

it("gives one range per separated edit and nothing for identical lines", () => {
  const changes = wordChanges("foo(x);", "bar(x, y);");
  expect(picked("foo(x);", changes.left)).toEqual(["foo"]);
  expect(picked("bar(x, y);", changes.right)).toEqual(["bar", ", y"]);
  const same = wordChanges("  a + b", "  a + b");
  expect(same.left).toEqual([]);
  expect(same.right).toEqual([]);
  expect(wordChanges("", "added").right).toEqual([[0, 5]]);
});

it("compares Chinese text character by character", () => {
  const changes = wordChanges(" * 分摊结算子表-服务类", " * 分摊结算子项-服务类");
  expect(picked(" * 分摊结算子表-服务类", changes.left)).toEqual(["表"]);
  expect(picked(" * 分摊结算子项-服务类", changes.right)).toEqual(["项"]);
});

it("stops comparing word by word when what is left is too long, and marks the whole rest as changed", () => {
  // 两边各 600 个词，全是字母，两边没有一个词相同。
  const letters = "qwertyuiop";
  const words = (alphabet: string): string => Array.from({ length: 600 }, (_, index) => index.toString().replace(/\d/g, digit => alphabet.charAt(Number(digit)))).join(" ");
  const left = `shared ${words(letters)}`;
  const right = `shared ${words(letters.toUpperCase())}`;
  const changes = wordChanges(left, right);
  expect(changes.left).toEqual([[7, left.length]]);
  expect(changes.right).toEqual([[7, right.length]]);
});
