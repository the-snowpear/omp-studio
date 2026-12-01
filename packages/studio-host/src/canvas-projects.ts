import { randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { CanvasAssetKind, CanvasDocument, CanvasProject, CanvasRunBinding, MediaJob, MediaRequest } from "@omp-studio/studio-protocol";
import { StudioHostError } from "./command-arbiter.js";
import { hostText } from "./locale.js";

export interface CanvasProjectPorts {
  registerWorkspace(dir: string, name: string): Promise<string>;
  removeWorkspace(id: string): Promise<void>;
  workspaceCwd(id: string): Promise<string | undefined>;
  openSession(workspaceId: string, sessionId?: string): Promise<{
    sessionId: string;
    /** Only a Worker started by this call may be released if binding persistence fails. */
    rollback?: () => Promise<void>;
  }>;
  deleteSessions(cwd: string, retainForWorkspace: string): Promise<{ deleted: number; warnings: number }>;
  deleteArtifacts(workspaceId: string): Promise<void>;
  startMedia?(project: CanvasProject, submissionId: string, request: MediaRequest): Promise<MediaJob>;
  now?(): Date;
}

type Seed = { artifactId: string; kind: CanvasAssetKind; name: string; mimeType: string };
type Reservation = CanvasRunBinding & { request: MediaRequest };
const empty = (): CanvasDocument => ({
  schemaVersion: 1,
  revision: 0,
  viewport: { x: 0, y: 0, zoom: 1 },
  nodes: [],
  edges: [],
});
const kinds = new Set([
  "image",
  "audio",
  "video",
  "text",
  "gen.image",
  "gen.video",
  "gen.speech",
  "gen.transcribe",
]);
const ports = new Set(["prompt", "inputs", "firstFrame", "lastFrame", "references", "audio", "text", "result"]);
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
const invalid = () =>
  new Error(hostText("画布格式无效或超出大小限制", "Invalid canvas document or size limit exceeded"));
const short = (s: unknown, max: number) => typeof s === "string" && s.length <= max;

function checkDocument(d: CanvasDocument) {
  if (
    d?.schemaVersion !== 1 ||
    !Number.isSafeInteger(d.revision) ||
    d.revision < 0 ||
    !d.viewport ||
    ![d.viewport.x, d.viewport.y, d.viewport.zoom].every(Number.isFinite) ||
    !Array.isArray(d.nodes) ||
    d.nodes.length > 2000 ||
    !Array.isArray(d.edges) ||
    d.edges.length > 4000 ||
    Buffer.byteLength(JSON.stringify(d)) > 4 * 1024 * 1024
  )
    throw invalid();
  const nodes = new Set<string>();
  const edges = new Set<string>();
  for (const n of d.nodes) {
    if (
      !n?.id ||
      !short(n.id, 64) ||
      nodes.has(n.id) ||
      !kinds.has(n.kind) ||
      ![n.x, n.y].every(Number.isFinite) ||
      [n.w, n.h].some((v) => v !== undefined && !Number.isFinite(v)) ||
      (n.text !== undefined && !short(n.text, 20000)) ||
      (n.title !== undefined && !short(n.title, 200))
    )
      throw invalid();
    nodes.add(n.id);
  }
  for (const e of d.edges) {
    if (
      !e?.id ||
      !short(e.id, 64) ||
      edges.has(e.id) ||
      !nodes.has(e.source) ||
      !nodes.has(e.target) ||
      !ports.has(e.targetPort)
    )
      throw invalid();
    edges.add(e.id);
  }
}

function projectName(value: string) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.length > 80)
    throw new Error(hostText("画布名称需要 1 到 80 个字符", "Use 1 to 80 characters for the canvas name"));
  return name;
}

async function writeJson(path: string, value: unknown) {
  const tmp = `${path}.${randomUUID()}.tmp`;
  const file = await open(tmp, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => undefined);
    throw error;
  }
}

function summary(document: CanvasDocument) {
  const coverArtifactId = document.nodes.find((n) => n.kind === "image" && n.artifactId)?.artifactId;
  return { nodeCount: document.nodes.length, ...(coverArtifactId ? { coverArtifactId } : {}) };
}

export class CanvasProjectStore {
  #tail: Promise<unknown> = Promise.resolve();
  #starting = new Map<string, Promise<void>>();
  constructor(
    private readonly root: string,
    private readonly ports: CanvasProjectPorts,
  ) {}
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(work);
    this.#tail = next.catch(() => undefined);
    return next;
  }
  #time() {
    return (this.ports.now?.() ?? new Date()).toISOString();
  }
  async #projects(): Promise<CanvasProject[]> {
    try {
      return JSON.parse(await readFile(join(this.root, "projects.json"), "utf8")).projects;
    } catch (e) {
      if (missing(e)) return [];
      throw e;
    }
  }
  #index(projects: CanvasProject[]) {
    return writeJson(join(this.root, "projects.json"), { schemaVersion: 1, projects });
  }
  async #locate(id: string, allowMissingDirectory = false) {
    const projects = await this.#projects();
    const project = projects.find((p) => p.projectId === id);
    if (!project || !/^[\w-]{22}$/u.test(id))
      throw new Error(hostText("画布项目不存在", "Canvas project does not exist"));
    const dir = join(this.root, id);
    const metadata = await lstat(dir).catch((error: unknown) => {
      if (allowMissingDirectory && missing(error)) return undefined;
      throw error;
    });
    if (metadata && (!metadata.isDirectory() || metadata.isSymbolicLink())) throw invalid();
    return { projects, project, dir };
  }
  async #document(dir: string) {
    const path = join(dir, "canvas.json");
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (e) {
      if (missing(e)) return empty();
      throw e;
    }
    try {
      const doc = JSON.parse(raw) as CanvasDocument;
      checkDocument(doc);
      return doc;
    } catch {
      await rename(path, `${path}.corrupt-${Date.now()}`);
      return empty();
    }
  }
  async #reservations(dir: string): Promise<Reservation[]> {
    try { return JSON.parse(await readFile(join(dir, "runs.json"), "utf8")) as Reservation[]; }
    catch (error) { if (missing(error)) return []; throw error; }
  }
  #writeRuns(dir: string, runs: Reservation[]) {
    return writeJson(join(dir, "runs.json"), runs);
  }
  #withRuns(document: CanvasDocument, runs: Reservation[]): CanvasDocument {
    const nodes = [...document.nodes];
    for (const binding of runs) {
      const index = nodes.findIndex(node => node.id === binding.node.id);
      if (index < 0) nodes.push({ ...binding.node, run: binding.run });
      else if (nodes[index]!.run?.jobId !== binding.run.jobId ||
        (nodes[index]!.run?.state === "submitting" && binding.run.state !== "submitting"))
        nodes[index] = { ...nodes[index]!, run: binding.run };
    }
    return { ...document, nodes };
  }
  #launch(project: CanvasProject, binding: Reservation) {
    if (this.#starting.has(binding.run.jobId) || binding.run.state !== "submitting") return;
    const work = (async () => {
      try {
        const job = await this.ports.startMedia!(project, binding.run.jobId, binding.request);
        await this.#serial(async () => {
          const { dir } = await this.#locate(project.projectId);
          const runs = await this.#reservations(dir);
          await this.#writeRuns(dir, runs.map(row => row.run.jobId === binding.run.jobId ? {
            ...row, run: { jobId: job.id, state: job.state, startedAt: job.createdAt, canResume: job.canResume, collected: [],
              ...(job.error ? { error: job.error } : {}), ...(job.cost !== undefined ? { cost: job.cost } : {}) },
          } : row));
        });
      } catch (error) {
        // Keep the durable reservation on ambiguous transport or disk failures.
        // Reading runs retries the same Runtime identity, never a new generation.
        if (error instanceof StudioHostError && ["INVALID_ARGUMENT", "COMMAND_BLOCKED", "CAPABILITY_UNAVAILABLE"].includes(error.code)) {
          await this.#serial(async () => {
            const { dir } = await this.#locate(project.projectId);
            const rows = await this.#reservations(dir);
            await this.#writeRuns(dir, rows.map(row => row.run.jobId === binding.run.jobId
              ? { ...row, run: { ...row.run, state: "failed", error: error.message, canResume: false } } : row));
          }).catch(() => {});
        }
      }
    })().finally(() => { this.#starting.delete(binding.run.jobId); });
    this.#starting.set(binding.run.jobId, work);
  }
  runs(id: string) {
    return this.#serial(async () => {
      const { project, dir } = await this.#locate(id);
      const rows = await this.#reservations(dir);
      if (this.ports.startMedia) for (const row of rows) this.#launch(project, row);
      return rows.map(({ node, run }) => ({ node, run }));
    });
  }
  start(id: string, nodeId: string, baseRevision: number, request: MediaRequest) {
    return this.#serial(async () => {
      const { project, dir } = await this.#locate(id);
      if (!project.sessionId || !this.ports.startMedia)
        throw new StudioHostError("CAPABILITY_UNAVAILABLE", hostText("请先连接画布会话", "Connect the canvas session first"));
      const rows = await this.#reservations(dir);
      const previous = rows.find(row => row.node.id === nodeId);
      if (previous) {
        this.#launch(project, previous);
        return { node: previous.node, run: previous.run };
      }
      const document = await this.#document(dir);
      if (document.revision !== baseRevision)
        throw new StudioHostError("STATE_VERSION_CONFLICT", hostText("画布已在别处修改，请重新载入后确认生成", "The canvas changed elsewhere; reload it and review the generation again"));
      const node = document.nodes.find(row => row.id === nodeId);
      if (!node?.kind.startsWith("gen.")) throw invalid();
      if (node.run && (["queued", "running", "waiting", "submitting"].includes(node.run.state) || node.run.canResume))
        throw new StudioHostError("COMMAND_BLOCKED", hostText("此节点仍有未结束的生成任务", "This node still owns an unfinished generation"));
      const binding: Reservation = { node, request, run: { jobId: randomUUID(), state: "submitting", startedAt: Date.now(), collected: [] } };
      await this.#writeRuns(dir, [...rows, binding]);
      this.#launch(project, binding);
      return { node, run: binding.run };
    });
  }
  releaseRun(id: string, jobId: string) {
    return this.#serial(async () => {
      const { dir } = await this.#locate(id);
      const rows = await this.#reservations(dir);
      if (!rows.some(row => row.run.jobId === jobId)) return;
      const owner = (await this.#document(dir)).nodes.find(node => node.run?.jobId === jobId);
      if (!owner?.run || ["submitting", "queued", "running", "waiting"].includes(owner.run.state) || owner.run.canResume)
        throw new StudioHostError("COMMAND_BLOCKED", hostText("请先保存任务结果", "Save the job results first"));
      await this.#writeRuns(dir, rows.filter(row => row.run.jobId !== jobId));
    });
  }
  list() {
    return this.#serial(async () =>
      (await this.#projects()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    );
  }
  read(id: string) {
    return this.#serial(async () => {
      const { project, dir } = await this.#locate(id);
      return { project, document: this.#withRuns(await this.#document(dir), await this.#reservations(dir)) };
    });
  }
  create(input: { name: string; seedArtifacts?: Seed[] }) {
    return this.#serial(async () => {
      const name = projectName(input.name);
      const projectId = randomBytes(16).toString("base64url");
      const dir = join(this.root, projectId),
        work = join(dir, "work");
      const document = {
        ...empty(),
        nodes: (input.seedArtifacts ?? []).map((a, i) => ({ ...a, id: randomUUID(), x: i * 288, y: 0 })),
      };
      checkDocument(document);
      const projects = await this.#projects();
      await mkdir(work, { recursive: true });
      let workspaceId: string | undefined;
      try {
        workspaceId = await this.ports.registerWorkspace(work, name);
        const now = this.#time();
        const project = { projectId, workspaceId, name, createdAt: now, updatedAt: now, ...summary(document) };
        await writeJson(join(dir, "canvas.json"), document);
        await this.#index([...projects, project]);
        return project;
      } catch (error) {
        // Attempt both rollback steps even if one of them fails.
        const cleanup = await Promise.allSettled([
          ...(workspaceId ? [this.ports.removeWorkspace(workspaceId)] : []),
          rm(dir, { recursive: true, force: true }),
        ]);
        const failures = cleanup.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
        if (failures.length) throw new AggregateError([error, ...failures], hostText("创建画布失败，清理未完成", "Canvas creation failed and cleanup was incomplete"));
        throw error;
      }
    });
  }
  #update(id: string, patch: Partial<CanvasProject>) {
    return this.#serial(async () => {
      const { projects, project } = await this.#locate(id);
      const next = { ...project, ...patch, updatedAt: this.#time() };
      await this.#index(projects.map((p) => (p === project ? next : p)));
      return next;
    });
  }
  rename(id: string, name: string) {
    return this.#update(id, { name: projectName(name) });
  }
  ensureSession(id: string) {
    // Read, launch/resume and commit the binding under the same queue as delete.
    // Independent renderers therefore share one session, and deletion cannot
    // sweep the catalog before an in-flight launch has published its transcript.
    return this.#serial(async () => {
      const { projects, project } = await this.#locate(id);
      const opened = await this.ports.openSession(project.workspaceId, project.sessionId);
      if (opened.sessionId === project.sessionId) return { project, sessionId: opened.sessionId };
      const next = { ...project, sessionId: opened.sessionId, updatedAt: this.#time() };
      try {
        await this.#index(projects.map((p) => p === project ? next : p));
      } catch (error) {
        try { await opened.rollback?.(); }
        catch (cleanup) { throw new AggregateError([error, cleanup], hostText("画布会话绑定失败，Worker 清理未完成", "Canvas session binding failed and Worker cleanup was incomplete")); }
        throw error;
      }
      return { project: next, sessionId: opened.sessionId };
    });
  }
  save(id: string, input: CanvasDocument, baseRevision: number) {
    return this.#serial(async () => {
      const { projects, project, dir } = await this.#locate(id);
      const previous = await this.#document(dir);
      if (baseRevision !== previous.revision)
        throw new StudioHostError(
          "STATE_VERSION_CONFLICT",
          hostText("画布已在别处修改", "The canvas was edited elsewhere"),
        );
      const revision = baseRevision + 1,
        document = this.#withRuns({ ...input, revision }, await this.#reservations(dir));
      checkDocument(document);
      const { coverArtifactId: _cover, ...rest } = project;
      const next = { ...rest, ...summary(document), updatedAt: this.#time() };
      await writeJson(join(dir, "canvas.json"), document);
      try {
        await this.#index(projects.map((p) => (p === project ? next : p)));
      } catch (e) {
        await writeJson(join(dir, "canvas.json"), previous);
        throw e;
      }
      return { project: next, revision };
    });
  }
  delete(id: string, deleteArtifacts: boolean) {
    return this.#serial(async () => {
      const { projects, project, dir } = await this.#locate(id, true);
      const runs = await this.#reservations(dir);
      if (runs.some(row => this.#starting.has(row.run.jobId)))
        throw new StudioHostError("COMMAND_BLOCKED", hostText("生成请求正在提交，请稍后再删除画布", "A generation is being submitted; wait before deleting the canvas"));
      // The registry owns the canonical spelling used in Runtime session headers
      // (notably realpath aliases on Windows and macOS). A missing record is a
      // retry after this deletion already finished removing the workspace.
      const cwd = await this.ports.workspaceCwd(project.workspaceId);
      const { warnings } = cwd ? await this.ports.deleteSessions(cwd, project.workspaceId) : { warnings: 0 };
      if (warnings)
        throw new Error(
          hostText(
            `有 ${warnings} 条会话未清理，已保留画布。`,
            `Cleanup was incomplete for ${warnings} sessions. The canvas was kept.`,
          ),
        );
      if (deleteArtifacts === true) await this.ports.deleteArtifacts(project.workspaceId);
      // Keep the registry and index while directory removal may still fail. The
      // delete-only lookup permits ENOENT on retry after any later step fails.
      await rm(dir, { recursive: true, force: true });
      await this.ports.removeWorkspace(project.workspaceId);
      await this.#index(projects.filter((p) => p !== project));
    });
  }
}
