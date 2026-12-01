export type CanvasAssetKind = "image" | "video" | "audio";
export type CanvasGenKind = "gen.image" | "gen.video" | "gen.speech" | "gen.transcribe";
export type CanvasNodeKind = CanvasAssetKind | "text" | CanvasGenKind;
/** 输入端口；"result" 表示生成节点 → 结果节点的派生连线，不参与请求构造 */
export type CanvasPort =
  | "prompt"
  | "inputs"
  | "firstFrame"
  | "lastFrame"
  | "references"
  | "audio"
  | "text"
  | "result";

export interface CanvasRunState {
  readonly jobId: string;
  readonly state:
    | "submitting"
    | "queued"
    | "running"
    | "waiting"
    | "paused"
    | "completed"
    | "cancelled"
    | "failed"
    | "interrupted"
    | "lost";
  readonly startedAt: number;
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
