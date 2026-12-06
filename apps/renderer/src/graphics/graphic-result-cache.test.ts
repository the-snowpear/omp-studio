import { expect, it, vi } from "vitest";
import { graphicResultCache } from "./graphic-result-cache";
import type { GraphicResult } from "./graphic-types";

it("keeps a scene image alive until every distinct viewer has released its lease", () => {
  const close = vi.fn();
  const image = { width: 1, height: 1, close } as unknown as ImageBitmap;
  const result: GraphicResult = { kind: "scene", meshes: [], images: [image], warnings: [] };
  const first = graphicResultCache.store("leased-scene", "scene-source", result);
  const second = graphicResultCache.read("leased-scene", "scene-source")!;
  first.release();
  first.release();
  for (let index = 0; index < 13; index++) {
    const pressure: GraphicResult = { kind: "scene", meshes: [], images: [], warnings: [] };
    graphicResultCache.store(`pressure-${index}`, "", pressure).release();
  }
  expect(close).not.toHaveBeenCalled();
  second.release();
  for (let index = 0; index < 13; index++) {
    const pressure: GraphicResult = { kind: "scene", meshes: [], images: [], warnings: [] };
    graphicResultCache.store(`final-pressure-${index}`, "", pressure).release();
  }
  expect(close).toHaveBeenCalledTimes(1);
});
