import { createBrowserClockAndIds, StudioClientImpl, submitPromptWithImages } from "@omp-studio/client";
import type {
  ClientContextScope, ClientTransport, CommandInput, CommandName, CommandRequestId, CommandResult, ConversationSubmission,
  OutboxControl, OutboxEntry, PromptTextInput, QueryInput, SessionId, WorkspaceId,
} from "@omp-studio/client-contract";
import { threadIdFor } from "@omp-studio/host-client-api";
import { desktopText, getDesktopLanguage } from "./desktop-language-shared.js";

type Job = {
  owner: object;
  input: ConversationSubmission;
  prompt: PromptTextInput;
  entry: OutboxEntry;
};
type Lane = {
  jobs: Job[];
  workspaceId: WorkspaceId;
  sessionId?: SessionId;
  busy: boolean;
  paused: boolean;
  policy?: "check" | "ask" | "continueHere" | "createWorktree";
  wake?: () => void;
  steer?: boolean;
};
type Upload = { owner: object; data: string; final: boolean; timer: ReturnType<typeof setTimeout> };

class UnknownOutcome extends Error {}

async function command<K extends CommandName>(client: StudioClientImpl, name: K, input: CommandInput<K>, id?: CommandRequestId): Promise<CommandResult<K>> {
  const { requestId } = await client.command(name, input, id ? { requestId: id } : undefined);
  return new Promise((resolve, reject) => {
    const check = () => {
      const receipt = client.getState().commands[requestId];
      switch (receipt?.status) {
        case "completed": off(); resolve(receipt.result as CommandResult<K>); break;
        case "failed": off(); reject(new Error(receipt.error.message)); break;
        case "rejected": off(); reject(new Error(receipt.reason)); break;
        case "outcome_unknown": off(); reject(new UnknownOutcome(desktopText("发送结果未知，请核对对话", "Delivery uncertain. Check the conversation."))); break;
      }
    };
    const off = client.onState(check);
    check();
  });
}

/** One scheduler per Host. Only its private projections may start or resume a turn. */
export class ConversationCoordinator {
  readonly #open: (scope: ClientContextScope) => Promise<ClientTransport>;
  readonly #lanes = new Map<string, Lane>();
  readonly #entries = new Map<string, OutboxEntry>();
  readonly #bindings = new Map<string, ClientContextScope>();
  readonly #uploads = new Map<string, Upload>();
  readonly #listeners = new Set<(entry: OutboxEntry) => void>();
  readonly #clients = new Set<StudioClientImpl>();
  #closed = false;
  constructor(open: (scope: ClientContextScope) => Promise<ClientTransport>) { this.#open = open; }

  subscribe(listener: (entry: OutboxEntry) => void) {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
  list() { return [...this.#entries.values()]; }
  get pending() { return [...this.#lanes.values()].some(lane => lane.busy || lane.jobs.length > 0); }

  #dropUpload(id: string) {
    clearTimeout(this.#uploads.get(id)?.timer);
    this.#uploads.delete(id);
  }
  stage(owner: object, chunk: QueryInput<"conversation.image.stage">) {
    const { uploadId, data, offset, final } = chunk;
    const previous = this.#uploads.get(uploadId);
    if (previous && previous.owner !== owner) throw new Error(desktopText("图片来自其他客户端", "Image belongs to another client"));
    if (chunk.abort) { this.#dropUpload(uploadId); return { staged: false }; }
    if (previous?.final || offset !== (previous?.data.length ?? 0) || typeof data !== "string" ||
      offset + data.length > 90_000_000 || (!previous && this.#uploads.size >= 256)) throw new Error(desktopText("图片分块无效，请重新上传", "Invalid image chunk. Upload the image again."));
    this.#dropUpload(uploadId);
    const timer = setTimeout(() => this.#dropUpload(uploadId), 120_000);
    timer.unref();
    this.#uploads.set(uploadId, { owner, data: (previous?.data ?? "") + data, final, timer });
    return { staged: final };
  }

  submit(owner: object, input: ConversationSubmission) {
    const { id, draftId, workspaceId, sessionId, prompt } = input;
    if (!id || !workspaceId || !(sessionId || draftId) || !prompt?.text) throw new Error(desktopText("缺少对话目标或消息", "Missing conversation target or message"));
    const existing = this.#entries.get(id);
    if (existing) return existing;
    const key = this.#key(workspaceId, sessionId, draftId);
    const binding = this.#bindings.get(key);
    const target = binding ?? { workspaceId, ...(sessionId && { sessionId }) };
    const lane: Lane = this.#lanes.get(key) ?? this.#lanes.get(this.#key(target.workspaceId, target.sessionId, draftId))
      ?? { ...target, jobs: [], busy: false, paused: false };
    if (lane.jobs.length >= 64) throw new Error(desktopText("待发队列已满", "Outbox is full"));
    const images = prompt.images?.map(image => {
      if (image.type !== "stagedImage") return image;
      const upload = this.#uploads.get(image.uploadId);
      if (!upload?.final || upload.owner !== owner) throw new Error(desktopText("图片传输已过期，请重试", "Image upload expired. Retry."));
      return { type: "image" as const, mimeType: image.mimeType, data: upload.data };
    });
    for (const image of prompt.images ?? []) if (image.type === "stagedImage") this.#dropUpload(image.uploadId);
    const entry: OutboxEntry = { id, workspaceId, ...(draftId && { draftId }), ...(lane.sessionId && { sessionId: lane.sessionId }), phase: lane.paused ? "paused" : "queued" };
    const job: Job = { owner, input, entry, prompt: { text: prompt.text, ...(prompt.richText && { richText: prompt.richText }), ...(images && { images }) } };
    lane.jobs.push(job);
    this.#lanes.set(key, lane);
    this.#publish(job, lane, entry.phase);
    this.#schedule(lane);
    return entry;
  }

  #key(workspaceId: string, sessionId?: string, draftId?: string) {
    return JSON.stringify([workspaceId, sessionId ? "session" : "draft", sessionId ?? draftId]);
  }
  #publish(job: Job, lane: Lane, phase: OutboxEntry["phase"], error?: string) {
    const { error: _, ...entry } = job.entry;
    job.entry = { ...entry, phase, workspaceId: lane.workspaceId, ...(lane.sessionId && { sessionId: lane.sessionId }), ...(error && { error }) };
    this.#entries.set(entry.id, job.entry);
    for (const listener of this.#listeners) listener(job.entry);
  }
  #pause(lane: Lane) {
    lane.paused = true;
    for (const job of lane.jobs) if (["queued", "preparing"].includes(job.entry.phase)) this.#publish(job, lane, "paused");
    lane.wake?.();
  }

  disconnect(owner: object) {
    for (const [id, upload] of this.#uploads) if (upload.owner === owner) this.#dropUpload(id);
    for (const lane of new Set(this.#lanes.values())) {
      if (lane.jobs.some(job => job.owner === owner && job.entry.phase !== "dispatching")) this.#pause(lane);
    }
  }

  control(owner: object, { id, action }: OutboxControl) {
    const entry = this.#entries.get(id);
    if (!entry) throw new Error(desktopText("待发消息已不存在", "Outbox item no longer exists"));
    const lane = [...this.#lanes.values()].find(row => row.jobs.some(job => job.entry.id === id));
    const job = lane?.jobs.find(item => item.entry.id === id);
    if (!lane || !job) return entry;
    if (action === "steer" && lane.wake && !lane.paused && lane.jobs[0] === job && entry.phase === "queued") {
      lane.steer = true;
      lane.wake();
    } else if (action === "remove" && entry.phase !== "dispatching" && (!lane.busy || lane.wake || lane.jobs[0] !== job)) {
      if (lane.jobs[0] === job) lane.wake?.();
      lane.jobs.splice(lane.jobs.indexOf(job), 1);
      this.#publish(job, lane, "removed");
      this.#prune(lane);
    } else if (lane.paused && lane.jobs[0] === job && entry.phase !== "unknown") {
      if (entry.phase === "worktree") {
        if (action !== "continueHere" && action !== "createWorktree") return entry;
        lane.policy = action;
      } else if (action !== "resume") return entry;
      lane.paused = false;
      for (const item of lane.jobs) {
        item.owner = owner;
        this.#publish(item, lane, "queued");
      }
      this.#schedule(lane);
    }
    return job.entry;
  }

  #prune(lane: Lane) {
    if (!lane.jobs.length) for (const [key, value] of this.#lanes) if (value === lane) this.#lanes.delete(key);
    for (const [id, entry] of this.#entries) {
      if (this.#entries.size <= 512) break;
      if (entry.phase === "submitted" || entry.phase === "removed") this.#entries.delete(id);
    }
  }
  #schedule(lane: Lane) {
    if (lane.busy || lane.paused || this.#closed || !lane.jobs.length) return;
    lane.busy = true;
    const job = lane.jobs[0]!;
    void this.#execute(lane, job).catch(error => {
      if (job.entry.phase !== "submitted") this.#publish(job, lane, error instanceof UnknownOutcome ? "unknown" : "failed", error?.message ?? String(error));
      this.#pause(lane);
    }).finally(() => {
      lane.busy = false;
      delete lane.steer;
      this.#prune(lane);
      this.#schedule(lane);
    });
  }

  async #execute(lane: Lane, job: Job) {
    this.#publish(job, lane, "preparing");
    const client = new StudioClientImpl(await this.#open({ workspaceId: lane.workspaceId, ...(lane.sessionId && { sessionId: lane.sessionId }) }));
    this.#clients.add(client);
    try {
      const boot = await client.bootstrap();
      if (lane.paused || this.#closed) return;
      const create = async () => {
        const created = await command(client, "session.create", job.input.create ?? {});
        return created.sessionId as SessionId;
      };
      if (!lane.sessionId) {
        lane.sessionId = await create();
        if (job.input.create?.sessionKind !== "chat") lane.policy = "check";
      } else if (boot.snapshot?.sessionId !== lane.sessionId) {
        const resumed = await command(client, "session.resume", { threadId: job.input.threadId ?? threadIdFor(lane.sessionId) });
        if (resumed.sessionId !== lane.sessionId) throw new Error(desktopText("会话已变更，发送已暂停", "Session changed. Sending paused."));
      }
      const manifest = await client.query("capabilities.get", {});
      const supports = (id: string) => manifest.capabilities.some(row => row.id === id && row.grade !== "unavailable");
      if (!supports("turn.submit")) throw new Error(desktopText("请升级 Runtime 后重试", "Upgrade the Runtime and retry."));
      if (lane.paused || this.#closed) return;
      if (lane.policy === "check" && supports("worktrees.session.startPolicy")) {
        const { result } = await command(client, "worktrees.session.startPolicy", { sessionId: lane.sessionId });
        if (result.eligible && result.policy !== "off") lane.policy = result.policy === "create" ? "createWorktree" : "ask";
        else delete lane.policy;
      }
      if (lane.policy === "ask") {
        this.#publish(job, lane, "worktree");
        return this.#pause(lane);
      }
      if (lane.policy === "createWorktree") {
        const { result } = await command(client, "worktrees.session.create", { sessionId: lane.sessionId, freshOnly: true, keepChanges: false });
        if (!result.workspaceId) throw new Error(desktopText("未能登记工作树", "Cannot register worktree"));
        lane.workspaceId = result.workspaceId as WorkspaceId;
        delete lane.sessionId;
        delete lane.policy;
        await command(client, "workspace.open", { workspaceId: lane.workspaceId });
        lane.sessionId = await create();
      } else if (lane.policy === "continueHere") {
        await command(client, "worktrees.session.continueHere", { sessionId: lane.sessionId });
        delete lane.policy;
      }
      const sessionId = lane.sessionId;
      this.#lanes.set(this.#key(lane.workspaceId, sessionId), lane);
      if (job.input.draftId) {
        const key = this.#key(job.input.workspaceId, undefined, job.input.draftId);
        this.#bindings.set(key, { workspaceId: lane.workspaceId, sessionId });
        if (this.#bindings.size > 512) this.#bindings.delete(this.#bindings.keys().next().value!);
      }
      for (const item of lane.jobs) this.#publish(item, lane, item.entry.phase);
      if (lane.paused || this.#closed) return;
      await new Promise<void>(resolve => {
        const check = () => {
          const { entities, interaction } = client.getState();
          if (interaction.pending) {
            this.#publish(job, lane, "approval");
            this.#pause(lane);
          }
          if (!lane.paused && !this.#closed && (entities.snapshot?.isStreaming || entities.snapshot?.isCompacting)) {
            if (job.entry.phase !== "queued") this.#publish(job, lane, "queued");
            return;
          }
          off();
          delete lane.wake;
          resolve();
        };
        const off = client.onState(check);
        lane.wake = () => { off(); delete lane.wake; resolve(); };
        check();
      });
      if (lane.paused || this.#closed || lane.jobs[0] !== job) return;
      this.#publish(job, lane, "preparing");
      const target = () => client.getState().entities.snapshot?.sessionId as string | undefined;
      await submitPromptWithImages(client, job.prompt, target, getDesktopLanguage() === "zh", async prompt => {
        if (lane.paused || this.#closed) return;
        if (target() !== sessionId) throw new Error(desktopText("会话已变更", "Session changed"));
        this.#publish(job, lane, "dispatching");
        const requestId = createBrowserClockAndIds().newRequestId();
        const commit = () => {
          if (job.entry.phase === "submitted") return;
          this.#publish(job, lane, "submitted");
          lane.jobs.shift();
        };
        // The user message can become durable before the assistant finishes or the handle returns.
        const unsubscribe = client.subscribe({ scope: "all" }, event => {
          if (event.kind !== "conversation.changed" || event.sessionId !== sessionId) return;
          if (event.update.kind !== "conversation.message.completed" || event.update.item.role !== "user") return;
          const status = client.getState().commands[requestId]?.status;
          if (status === "accepted" || status === "interaction_required") commit();
        });
        try {
          if (lane.steer) await command(client, "core.steer", prompt, requestId);
          else await command(client, "turn.submit", { ...job.input.preferences, ...prompt, sessionId }, requestId);
          commit();
        } finally { unsubscribe(); }
      });
    } finally {
      this.#clients.delete(client);
      await client.close();
    }
  }

  async close() {
    this.#closed = true;
    for (const lane of this.#lanes.values()) lane.wake?.();
    for (const id of this.#uploads.keys()) this.#dropUpload(id);
    await Promise.allSettled([...this.#clients].map(client => client.close()));
    this.#listeners.clear();
  }
}
