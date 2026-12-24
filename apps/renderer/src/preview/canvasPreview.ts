import type {
  ArtifactRecord,
  CanvasDocument,
  CanvasNode,
  CanvasProject,
  MediaOutput,
} from "@omp-studio/studio-protocol";
import type { CanvasRepository } from "../canvas/useCanvasProjects";
import { PREVIEW_MEDIA_INPUTS, getPreviewMediaDetails } from "./mediaWorkbenchPreview";
import { PREVIEW_ARTIFACTS } from "./mediaPreview";
import { previewMediaUrl } from "./mediaFixtureUrls";
import clipUrl from "./assets/canvas-landscape.webm?url";
import altImageUrl from "./assets/landscape.svg?url";

export function canvasPreviewUrl(kind: string, artifactId?: string) {
  if (kind === "video") return clipUrl;
  if (kind === "image" && artifactId && artifactId !== PREVIEW_MEDIA_INPUTS[1]?.artifactId) {
    return altImageUrl;
  }
  return previewMediaUrl(kind);
}

const entries = new Map<string, { project: CanvasProject; document: CanvasDocument }>();
const now = () => new Date().toISOString();
const library = new Map<string, ArtifactRecord>(PREVIEW_ARTIFACTS.map((a) => [a.artifactId, a]));
for (const a of PREVIEW_MEDIA_INPUTS)
  library.set(a.artifactId, { ...a, workspaceId: a.kind === "audio" ? "demo-storyboard" : "demo-poster" });
export function canvasPreviewLibrary(workspaceId?: string) {
  return [...library.values()].filter((a) => !workspaceId || a.workspaceId === workspaceId);
}
export function promotePreviewOutputs(projectId: string, outputs: readonly MediaOutput[]) {
  for (const a of outputs)
    if (!library.has(a.artifactId))
      library.set(a.artifactId, { ...a, workspaceId: `demo-${projectId}`, createdAt: now() });
}
function add(id: string, name: string, nodes: CanvasNode[], edges: CanvasDocument["edges"] = []) {
  const cover = nodes.find((n) => n.kind === "image")?.artifactId;
  const project = {
    projectId: id,
    name,
    workspaceId: `demo-${id}`,
    createdAt: now(),
    updatedAt: now(),
    nodeCount: nodes.length,
    ...(cover ? { coverArtifactId: cover } : {}),
  };
  entries.set(id, {
    project,
    document: { schemaVersion: 1, revision: 0, viewport: { x: 50, y: 85, zoom: 0.85 }, nodes, edges },
  });
  return project;
}
const picture: CanvasNode = {
  id: "reference",
  kind: "image",
  artifactId: PREVIEW_MEDIA_INPUTS[1]!.artifactId,
  name: "workspace-reference.png",
  x: 0,
  y: 0,
};
add(
  "poster",
  "@poster",
  [
    picture,
    { id: "prompt", kind: "text", text: "Alpine light · 4:5", x: 0, y: 250 },
    {
      id: "generate",
      kind: "gen.image",
      params: { aspectRatio: "4:5" },
      run: {
        jobId: "demo-poster-run",
        state: "completed",
        startedAt: Date.parse("2026-10-07T06:00:00Z"),
        finishedAt: Date.parse("2026-10-07T06:00:12Z"),
        cost: 0.02,
        collected: [],
      },
      x: 352,
      y: 48,
    },
  ],
  [
    { id: "source", source: "reference", target: "generate", targetPort: "inputs" },
    { id: "copy", source: "prompt", target: "generate", targetPort: "prompt" },
  ],
);
add(
  "storyboard",
  "@storyboard",
  [
    picture,
    {
      id: "sound",
      kind: "audio",
      artifactId: PREVIEW_MEDIA_INPUTS[0]!.artifactId,
      name: "review-notes.wav",
      x: 0,
      y: 250,
    },
    { id: "shot", kind: "gen.video", model: "google/veo-3", x: 352, y: 32 },
  ],
  [
    { id: "frame", source: "reference", target: "shot", targetPort: "firstFrame" },
    { id: "audio", source: "sound", target: "shot", targetPort: "references" },
  ],
);

export const previewCanvases: CanvasRepository = {
  async list() {
    return [...entries.values()].map((e) => e.project).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  },
  async read(id) {
    return structuredClone(entries.get(id)!);
  },
  async create(name, seeds = []) {
    const nodes: CanvasNode[] = [];
    for (const id of seeds) {
      const a = [...library.values(), ...getPreviewMediaDetails(false).flatMap((d) => d.outputs)].find(
        (r) => r.artifactId === id,
      );
      if (a && (a.kind === "image" || a.kind === "video" || a.kind === "audio"))
        nodes.push({
          id: crypto.randomUUID(),
          artifactId: id,
          kind: a.kind,
          name: a.name,
          mimeType: a.mimeType,
          x: nodes.length * 288,
          y: 0,
        });
    }
    return add(crypto.randomUUID(), name, nodes);
  },
  async rename(id, name) {
    const e = entries.get(id)!;
    return (e.project = { ...e.project, name, updatedAt: now() });
  },
  async delete(id, deleteArtifacts) {
    if (deleteArtifacts) for (const a of canvasPreviewLibrary(`demo-${id}`)) library.delete(a.artifactId);
    entries.delete(id);
  },
  async save(id, doc, base) {
    const e = entries.get(id)!;
    if (e.document.revision !== base) throw { code: "STATE_VERSION_CONFLICT" };
    e.document = { ...doc, revision: base + 1 };
    const { coverArtifactId: _old, ...p } = e.project;
    const cover = doc.nodes.find((n) => n.kind === "image" && n.artifactId)?.artifactId;
    e.project = {
      ...p,
      updatedAt: now(),
      nodeCount: doc.nodes.length,
      ...(cover ? { coverArtifactId: cover } : {}),
    };
    return { project: e.project, revision: base + 1 };
  },
};
