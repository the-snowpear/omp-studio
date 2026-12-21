import { vi } from "vitest";

/** jsdom has no 2D implementation. Each canvas keeps its own drawing history. */
function annotationContext() {
  return {
    save: vi.fn(), restore: vi.fn(), setTransform: vi.fn(), clearRect: vi.fn(), drawImage: vi.fn(),
    beginPath: vi.fn(), closePath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
    arc: vi.fn(), stroke: vi.fn(), fill: vi.fn(), strokeRect: vi.fn(), strokeText: vi.fn(), fillText: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

export function stubAnnotationCanvas() {
  const contexts = new WeakMap<HTMLCanvasElement, CanvasRenderingContext2D>();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    if (kind !== "2d") return null;
    let context = contexts.get(this);
    if (!context) {
      context = annotationContext();
      contexts.set(this, context);
    }
    return context;
  });
}
