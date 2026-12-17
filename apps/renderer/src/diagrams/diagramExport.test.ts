import { expect, it } from "vitest";
import { diagramDocument, pngSize } from "./diagramExport";

it("retains the viewBox, injects valid namespaces, and rejects non-local content before export", async () => {
  const source = '<svg viewBox="0 0 8000 2000"><rect fill="var(--accent)" width="40" height="10"/></svg>';
  const prepared = diagramDocument(source, document);
  expect([prepared.width, prepared.height]).toEqual([8000, 2000]);
  const text = await new Promise<string>(resolve => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(prepared.blob);
  });
  expect(text).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(text).toContain('viewBox="0 0 8000 2000"');
  expect(text).not.toContain("var(--");
  expect(() => diagramDocument('<svg><image href="https://example.org/image"/></svg>', document)).toThrow();
  expect(() => diagramDocument('<svg><set attributeName="href" to="https://example.org/"/></svg>', document)).toThrow();
});

it("exports at 2× until either dimension or the total pixel budget would overflow", () => {
  expect(pngSize(110, 70)).toEqual({ width: 220, height: 140 });
  expect(pngSize(8000, 2000)).toEqual({ width: 4096, height: 1024 });
  expect(pngSize(8192, 8192)).toEqual({ width: 4096, height: 4096 });
  expect(pngSize(1, 100000)).toEqual({ width: 1, height: 4096 });
});
