import type { MediaJob } from "./media.js";

export type CanvasAssetKind = "image" | "video" | "audio";
export type CanvasGenKind = "gen.image" | "gen.video" | "gen.speech" | "gen.transcribe";
export type CanvasToolKind = "compare";
export type CanvasNodeKind = CanvasAssetKind | "text" | CanvasGenKind | CanvasToolKind;
/** 输入端口；"result" 表示生成节点 → 结果节点的派生连线，不参与请求构造 */
export type CanvasPort =
  | "prompt"
  | "inputs"
  | "firstFrame"
  | "lastFrame"
  | "references"
  | "audio"
  | "text"
  | "imageA"
  | "imageB"
  | "result";

export interface CanvasRunState {
  readonly jobId: string;
  readonly state: MediaJob["state"] | "submitting" | "lost";
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly error?: string;
  readonly cost?: number;
  readonly canResume?: boolean;
  /** Outputs already placed on the canvas; preserved while a video resumes. */
  readonly collected?: readonly string[];
}
/** Host-owned reservation, persisted before sending a billable request. */
export interface CanvasRunBinding {
  readonly node: CanvasNode;
  readonly run: CanvasRunState;
}
export interface CanvasNode {
  readonly id: string; // ≤64 字符，文档内唯一
  readonly kind: CanvasNodeKind;
  readonly x: number;
  readonly y: number;
  readonly w?: number;
  readonly h?: number;
  readonly title?: string; // ≤200
  // 素材节点
  readonly artifactId?: string;
  readonly name?: string;
  readonly mimeType?: string;
  // 文本节点
  readonly text?: string; // ≤20000
  /** This text is an excerpt; artifactId references the complete transcript. */
  readonly textTruncated?: boolean;
  // 生成节点
  readonly model?: string; // MediaModelChoice.selector
  readonly params?: Readonly<Record<string, unknown>>; // 对应 MediaRequest 字段（prompt/aspectRatio/duration/voice/format/...）
  readonly run?: CanvasRunState;
}
export interface CanvasEdge {
  readonly id: string;
  readonly source: string; // node id
  readonly target: string; // node id
  readonly targetPort: CanvasPort;
}
export interface CanvasDocument {
  readonly schemaVersion: 1;
  readonly revision: number; // 由 Host 在每次保存时 +1
  readonly viewport: { readonly x: number; readonly y: number; readonly zoom: number };
  readonly nodes: readonly CanvasNode[];
  readonly edges: readonly CanvasEdge[];
}
export interface CanvasProject {
  readonly projectId: string;
  readonly name: string; // 1..80
  readonly createdAt: string; // ISO
  readonly updatedAt: string;
  readonly workspaceId: string; // 隐藏 workspace
  readonly sessionId?: string;
  readonly coverArtifactId?: string; // Host 在 save 时从文档第一个 image 节点派生
  readonly nodeCount: number;
}
export const canvasRunActive = (state?: CanvasRunState["state"]) =>
  state === "submitting" || state === "queued" || state === "running" || state === "waiting";

export const canvasRunResumable = (run?: CanvasRunState) => !!run?.canResume && !canvasRunActive(run.state);

export function canvasRunFromJob(job: MediaJob, collected?: readonly string[]): CanvasRunState {
  return {
    jobId: job.id,
    state: job.state,
    startedAt: job.createdAt,
    ...(!canvasRunActive(job.state) && Number.isFinite(job.updatedAt) ? { finishedAt: job.updatedAt } : {}),
    canResume: job.canResume,
    ...(job.error ? { error: job.error } : {}),
    ...(job.cost !== undefined ? { cost: job.cost } : {}),
    ...(collected !== undefined ? { collected } : {}),
  };
}

/** Restore reserved owners without replacing edits or newer collected results. */
export function mergeCanvasRuns(document: CanvasDocument, bindings: readonly CanvasRunBinding[]): CanvasDocument {
  const nodes = [...document.nodes];
  let changed = false;
  for (const { node, run } of bindings) {
    const index = nodes.findIndex(item => item.id === node.id);
    const current = nodes[index];
    if (current?.run?.jobId !== run.jobId ||
      (current.run.state === "submitting" && run.state !== "submitting")) {
      if (current) nodes[index] = { ...current, run };
      else nodes.push({ ...node, run });
      changed = true;
    }
  }
  return changed ? { ...document, nodes } : document;
}
