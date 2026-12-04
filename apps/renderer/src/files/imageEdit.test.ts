import { expect, it } from "vitest";
import { fitAspect, outputSize, resizeCrop, toFramePoint, toSourcePoint, transformCrop, transformedSize } from "./imageEdit";

const size = { width: 200, height: 100 };
const identity = { rotation: 0, flipH: false, flipV: false };

it("maps between source and frame pixels through every rotation and flip", () => {
  for (const rotation of [0, 90, 180, 270, -90, 450]) for (const flipH of [false, true]) for (const flipV of [false, true]) {
    const transform = { rotation, flipH, flipV };
    for (const point of [{ x: 0, y: 0 }, { x: 200, y: 100 }, { x: 37, y: 81 }]) {
      const frame = toFramePoint(point, size, transform);
      expect(toSourcePoint(frame.x, frame.y, size, transform)).toEqual(point);
    }
  }
});

it("puts the source corners where the rotated frame shows them", () => {
  expect(transformedSize(size, 90)).toEqual({ width: 100, height: 200 });
  expect(toFramePoint({ x: 0, y: 0 }, size, { ...identity, rotation: 90 })).toEqual({ x: 100, y: 0 });
  expect(toFramePoint({ x: 200, y: 0 }, size, { ...identity, rotation: 90 })).toEqual({ x: 100, y: 200 });
  expect(toFramePoint({ x: 0, y: 0 }, size, { ...identity, flipH: true })).toEqual({ x: 200, y: 0 });
  expect(toFramePoint({ x: 0, y: 0 }, size, { ...identity, flipV: true })).toEqual({ x: 0, y: 100 });
});

it("keeps a locked aspect while a handle drags", () => {
  const start = { x: 20, y: 10, width: 100, height: 50 };
  expect(resizeCrop(start, "se", 20, 0, size, 2)).toEqual({ x: 20, y: 10, width: 120, height: 60 });
  expect(resizeCrop(start, "nw", 20, 10, size, 2)).toEqual({ x: 40, y: 20, width: 80, height: 40 });
  expect(resizeCrop(start, "e", 40, 0, size, 2)).toEqual({ x: 20, y: 0, width: 140, height: 70 });
  expect(resizeCrop(start, "w", -500, 0, size, null)).toEqual({ x: 0, y: 10, width: 120, height: 50 });
  // The opposite corner stays fixed at the frame edge; width and height shrink together.
  expect(resizeCrop({ x: 150, y: 10, width: 50, height: 50 }, "se", 500, 500, size, 2)).toEqual({ x: 150, y: 10, width: 50, height: 25 });
});

it("fits a locked aspect inside the current selection", () => {
  expect(fitAspect({ x: 20, y: 10, width: 160, height: 80 }, size, 1)).toEqual({ x: 60, y: 10, width: 80, height: 80 });
  expect(fitAspect({ x: 20, y: 10, width: 160, height: 80 }, size, null)).toEqual({ x: 20, y: 10, width: 160, height: 80 });
});

it("carries a crop through rotation and flips", () => {
  const crop = { x: 10, y: 20, width: 50, height: 30 };
  expect(transformCrop(crop, size, { ...identity, rotation: 90 })).toEqual({ x: 50, y: 10, width: 30, height: 50 });
  expect(transformCrop(crop, size, { ...identity, flipH: true })).toEqual({ x: 140, y: 20, width: 50, height: 30 });
  // A flip acts in the old frame, so the rotation that follows sees the mirrored rectangle.
  expect(transformCrop(crop, size, { ...identity, rotation: 90, flipH: true })).toEqual({ x: 50, y: 140, width: 30, height: 50 });
});

it("reports the export size in whole pixels", () => {
  expect(outputSize(size, identity, null)).toEqual({ width: 200, height: 100 });
  expect(outputSize(size, { ...identity, rotation: 90 }, null)).toEqual({ width: 100, height: 200 });
  expect(outputSize(size, identity, { x: 10.4, y: 20.6, width: 50.2, height: 30.4 })).toEqual({ width: 50, height: 30 });
});
