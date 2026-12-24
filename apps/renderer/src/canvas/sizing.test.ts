import { describe, expect, it } from "vitest";
import { NODE_BOUNDS, computeResize } from "./sizing";

describe("canvas card sizing", () => {
  const start = { x: 100, y: 200, width: 300, height: 240, fixedHeight: false };
  const textBounds = NODE_BOUNDS.text;

  it("resizes horizontally from the east edge while preserving auto-height", () => {
    const res = computeResize(start, "e", 120, 80, textBounds);
    expect(res).toMatchObject({ x: 100, y: 200, w: 420, h: undefined, setsW: true, setsH: false });
  });

  it("anchors the right edge when dragging the west edge and clamping to minWidth", () => {
    const res = computeResize(start, "w", 250, 0, textBounds);
    expect(res.w).toBe(textBounds.minWidth);
    expect(res.x).toBe(100 + (300 - textBounds.minWidth));
    expect(res.x + res.w!).toBe(400);
    expect(res.h).toBeUndefined();
  });

  it("anchors the bottom edge when dragging the north edge and clamping to minHeight", () => {
    const res = computeResize(start, "n", 0, 200, textBounds);
    expect(res.h).toBe(textBounds.minHeight);
    expect(res.y).toBe(200 + (240 - textBounds.minHeight));
    expect(res.y + res.h!).toBe(440);
    expect(res.setsW).toBe(false);
    expect(res.setsH).toBe(true);
  });

  it("resizes freely on corners without Shift", () => {
    const res = computeResize(start, "se", 150, 210, NODE_BOUNDS.image);
    expect(res).toMatchObject({ x: 100, y: 200, w: 450, h: 450, setsW: true, setsH: true });
  });

  it("preserves aspect ratio on corners when keepAspectRatio is active and anchors nw drag", () => {
    const res = computeResize(
      { x: 200, y: 200, width: 400, height: 200, fixedHeight: true },
      "nw",
      -100,
      -20,
      NODE_BOUNDS.image,
      { keepAspectRatio: true, aspectRatio: 2 },
    );
    expect(res.w).toBe(500);
    expect(res.h).toBe(250);
    expect(res.x).toBe(100);
    expect(res.y).toBe(150);
  });
});
