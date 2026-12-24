import { describe, expect, it } from "vitest";
import type { CanvasDocument, CanvasNode } from "@omp-studio/studio-protocol";
import { buildMediaRequest } from "./requests";
import { connectionError } from "./ports";
import { consumers, openCompareSlot, portFor } from "./kinds";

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
  it("uses current prompts after editing source text or reconnecting inputs", () => {
    const image = node("image", "gen.image"), speech = node("speech", "gen.speech");
    const doc = draft([image, speech, node("text", "text", { text: "Forest" })], [
      { id: "image-copy", source: "text", target: "image", targetPort: "prompt" },
      { id: "speech-copy", source: "text", target: "speech", targetPort: "text" },
    ]);
    expect(buildMediaRequest(image, doc)).toEqual({ request: { type: "image", prompt: "Forest" } });
    expect(buildMediaRequest(speech, doc)).toEqual({ request: { type: "speech", text: "Forest", format: "mp3" } });

    const edited = { ...doc, nodes: doc.nodes.map((n) => n.id === "text" ? { ...n, text: "Alpine" } : n) };
    expect(buildMediaRequest(image, edited)).toEqual({ request: { type: "image", prompt: "Alpine" } });
    const disconnected = { ...edited, edges: edited.edges.filter((e) => e.target !== "image") };
    expect(buildMediaRequest(image, disconnected)).toEqual({ error: "canvas.needPrompt" });
    expect(buildMediaRequest(speech, disconnected)).toEqual({ request: { type: "speech", text: "Alpine", format: "mp3" } });
  });

  it("offers quick-add connections that follow the same port rules as manual connections", () => {
    const doc = draft([node("sound", "audio"), node("transcribe", "gen.transcribe"), node("image", "gen.image")]);
    expect(consumers("audio")).toContain("gen.transcribe");
    expect(portFor("gen.transcribe", "audio")).toBe("audio");
    expect(connectionError(doc, "sound", "transcribe", "audio")).toBeUndefined();
    expect(consumers("audio")).not.toContain("gen.image");
    expect(portFor("gen.image", "audio")).toBeUndefined();
    expect(connectionError(doc, "sound", "image", "inputs")).toBe("canvas.portType");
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

  it("wires image compare cards only to image sources with one image per A/B slot", () => {
    const doc = draft([node("a", "image"), node("b", "image"), node("txt", "text"), node("cmp", "compare")]);
    expect(consumers("image")).toContain("compare");
    expect(openCompareSlot(doc.edges, "cmp")).toBe("imageA");
    expect(connectionError(doc, "a", "cmp", "imageA")).toBeUndefined();
    expect(connectionError(doc, "txt", "cmp", "imageA")).toBe("canvas.portType");

    const withA = { ...doc, edges: [{ id: "ea", source: "a", target: "cmp", targetPort: "imageA" as const }] };
    expect(openCompareSlot(withA.edges, "cmp")).toBe("imageB");
    expect(connectionError(withA, "b", "cmp", "imageA")).toBe("canvas.portLimit");
    expect(connectionError(withA, "b", "cmp", "imageB")).toBeUndefined();

    const full = { ...withA, edges: [...withA.edges, { id: "eb", source: "b", target: "cmp", targetPort: "imageB" as const }] };
    expect(openCompareSlot(full.edges, "cmp")).toBeUndefined();
  });
});
