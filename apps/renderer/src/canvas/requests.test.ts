import { describe, expect, it } from "vitest";
import type { CanvasDocument, CanvasNode } from "@omp-studio/studio-protocol";
import { buildMediaRequest } from "./requests";
import { connectionError } from "./ports";

const node = (id: string, kind: CanvasNode["kind"], fields: Partial<CanvasNode> = {}): CanvasNode => ({
  id,
  kind,
  x: 0,
  y: 0,
  ...fields,
});
const draft = (nodes: CanvasNode[], edges: CanvasDocument["edges"] = []): CanvasDocument => ({
  schemaVersion: 1,
  revision: 0,
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes,
  edges,
});
describe("canvas generation inputs", () => {
  it("composes prompts by vertical position and uses library identities for image inputs", () => {
    const gen = node("gen", "gen.image", { params: { prompt: "cover", count: 2 } });
    const doc = draft(
      [
        gen,
        node("second", "text", { y: 20, text: "light" }),
        node("first", "text", { text: "forest" }),
        node("image", "image", { artifactId: "library-id" }),
      ],
      [
        { id: "a", source: "second", target: "gen", targetPort: "prompt" },
        { id: "b", source: "first", target: "gen", targetPort: "prompt" },
        { id: "c", source: "image", target: "gen", targetPort: "inputs" },
      ],
    );
    expect(buildMediaRequest(gen, doc)).toEqual({
      request: { type: "image", prompt: "forest\n\nlight\n\ncover", inputArtifacts: ["library-id"], count: 2 },
    });
    for (const [kind, error] of [
      ["gen.image", "needPrompt"],
      ["gen.speech", "needPrompt"],
      ["gen.video", "needModel"],
      ["gen.transcribe", "needAudio"],
    ] as const)
      expect(buildMediaRequest(node("g", kind), draft([]))).toEqual({ error: `canvas.${error}` });
  });
  it("allows only compatible ports and includes both frames in the video reference budget", () => {
    const photos = Array.from({ length: 9 }, (_, i) => node(`p${i}`, "image"));
    const doc = draft(
      [...photos, node("clip", "gen.video"), node("sound", "audio")],
      photos
        .slice(0, 8)
        .map((p, i) => ({
          id: `e${i}`,
          source: p.id,
          target: "clip",
          targetPort: i === 0 ? "firstFrame" : i === 1 ? "lastFrame" : "references",
        })),
    );
    expect(connectionError(doc, "sound", "clip", "firstFrame")).toBe("canvas.portType");
    expect(connectionError(doc, "p8", "clip", "references")).toBe("canvas.portLimit");
    expect(
      connectionError({ ...doc, edges: doc.edges.slice(0, 7) }, "p8", "clip", "references"),
    ).toBeUndefined();
    expect(
      connectionError(
        { ...doc, edges: [{ id: "out", source: "clip", target: "p8", targetPort: "result" }] },
        "p8",
        "clip",
        "firstFrame",
      ),
    ).toBe("canvas.cycle");
  });
});
