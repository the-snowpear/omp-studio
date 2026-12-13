import { describe, expect, it } from "vitest";
import { blendedPrice, paretoFrontier, type FrontierPoint } from "./ModelFrontierChart";

const point = (selector: string, price: number, score: number): FrontierPoint => ({ selector, name: selector, provider: "p", price, score });

describe("model frontier", () => {
  it("blends three parts input with one part output", () => {
    expect(blendedPrice(3, 15)).toBe(6);
    expect(blendedPrice(undefined, 15)).toBeUndefined();
  });
  it("keeps only models nothing beats on price and score", () => {
    const frontier = paretoFrontier([point("a", 1, 50), point("b", 2, 45), point("c", 3, 60), point("d", 6, 58), point("e", 10, 70)]);
    expect(frontier.map(item => item.selector)).toEqual(["a", "c", "e"]);
  });
});
