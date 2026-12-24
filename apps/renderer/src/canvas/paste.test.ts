import { describe, expect, it } from "vitest";
import {
  LONG_TEXT_WIDTH,
  MAX_PASTE_MEDIA_BYTES,
  buildPastedNodes,
  classifyPastedFile,
  extractClipboardFiles,
} from "./paste";

describe("canvas paste helpers", () => {
  it("classifies images, videos, audio, and text files including extension fallback when MIME is empty", () => {
    const mov = classifyPastedFile(new File(["video"], "scene.mov", { type: "" }));
    expect(mov.category).toBe("media");
    if (mov.category === "media") {
      expect(mov.kind).toBe("video");
      expect(mov.file.type).toBe("video/quicktime");
    }

    const webp = classifyPastedFile(new File(["img"], "ref.webp", { type: "" }));
    expect(webp.category).toBe("media");
    if (webp.category === "media") expect(webp.kind).toBe("image");

    const md = classifyPastedFile(new File(["# Prompt"], "notes.md", { type: "" }));
    expect(md.category).toBe("text");

    const zip = classifyPastedFile(new File(["pk"], "bundle.zip", { type: "application/zip" }));
    expect(zip.category).toBe("unsupported");

    const big = new File(["x"], "huge.mp4", { type: "video/mp4" });
    Object.defineProperty(big, "size", { value: MAX_PASTE_MEDIA_BYTES + 1 });
    expect(classifyPastedFile(big).category).toBe("oversize");
  });

  it("deduplicates files appearing in both DataTransfer.files and DataTransfer.items", () => {
    const png = new File(["png"], "shot.png", { type: "image/png", lastModified: 100 });
    const data = {
      files: [png],
      items: [{ kind: "file", getAsFile: () => png }],
    } as unknown as DataTransfer;
    expect(extractClipboardFiles(data)).toEqual([png]);
  });

  it("lays out multi-file pastes in a 3-column grid and widens long pasted text cards", () => {
    const longText = "A".repeat(260);
    const created = buildPastedNodes(
      [
        { kind: "image", artifactId: "a1", name: "a.png", mimeType: "image/png" },
        { kind: "video", artifactId: "v1", name: "b.mp4", mimeType: "video/mp4" },
        { kind: "text", text: longText },
        { kind: "text", text: "short" },
      ],
      { x: 100, y: 100 },
      (pt) => pt,
    );
    expect(created.map((n) => n.kind)).toEqual(["image", "video", "text", "text"]);
    expect(created[2]!.w).toBe(LONG_TEXT_WIDTH);
    expect(created[3]!.w).toBeUndefined();
    // 4th card wraps onto second row (col 0, row 1).
    expect(created[3]!.x).toBe(created[0]!.x);
    expect(created[3]!.y).toBeGreaterThan(created[0]!.y);
  });
});
