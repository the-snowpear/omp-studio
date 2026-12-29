import { randomUUID } from "node:crypto";
import { DeliveryJournal, submissionDigest, type DeliveryRecord, type Destination } from "./delivery-journal.js";
import { createBrowserClockAndIds, launchDraftWorktree, StudioClientImpl, submitPromptWithImages, WorktreeCancelled, type DraftWorktreeChoice } from "@omp-studio/client";
import type {
  ClientContextScope, ClientTransport, CommandInput, CommandName, CommandRequestId, CommandResult, ConversationSubmission,
  OutboxControl, OutboxEntry, PromptTextInput, QueryInput, SessionId, WorkspaceId, WorktreeLaunchAction,
} from "@omp-studio/client-contract";
import type { SessionWorktreeResultMap } from "@omp-studio/studio-protocol";
import { threadIdFor } from "@omp-studio/host-client-api";
import { desktopText, getDesktopLanguage } from "./desktop-language-shared.js";

type Job = {
  owner: object;
  input: ConversationSubmission;
  prompt: PromptTextInput;
  entry: OutboxEntry;
  record: DeliveryRecord;
  approvalRevision: number | undefined;
  controlGeneration: number;
  readonly cancellation: AbortController;
};
export type DeliveryIdentity = { workspaceId: string; sessionId: string; clientSubmissionId: string };
export type DeliveryConfirmation = DeliveryIdentity & { itemId: string };
type Lane = {
  jobs: Job[];
  workspaceId: WorkspaceId;
  sessionId?: SessionId;
  busy: boolean;
  paused: boolean;
  launch?: DraftWorktreeChoice;
  wake?: () => void;
  steer?: boolean;
};
type Upload = { owner: object; data: string; final: boolean; timer: ReturnType<typeof setTimeout> };

class UnknownOutcome extends Error {}
class NotWritten extends Error {}
type Lookup = (destination: Destination, id: string) => Promise<{ itemId?: string } | undefined>;
const terminal = (phase: OutboxEntry["phase"]) => phase === "submitted" || phase === "removed" || phase === "cancelled";
const uncertain = () => desktopText("发送结果未知，请核对对话。不会自动重发。", "Delivery is uncertain. Check the conversation. Nothing will be resent automatically.");

function launchActions(choice: Extract<DraftWorktreeChoice, { state: unknown }>) {
  return { cancelWorktree: choice.onCancel, continueHere: choice.onContinueHere,
    retryOpening: choice.onRetry, proceed: choice.onProceed };
}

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
  readonly supportsCancel = true;
  readonly supportsReconcile = true;
  readonly #restored = new Set<DeliveryRecord>();
  readonly #checking = new Map<string, Promise<OutboxEntry>>();
  readonly #published = new Map<string, OutboxEntry>();
  readonly #open: (scope: ClientContextScope, signal: AbortSignal) => Promise<ClientTransport>;
  readonly #lanes = new Map<string, Lane>();
  readonly #entries = new Map<string, OutboxEntry>();
  readonly #bindings = new Map<string, ClientContextScope>();
  readonly #uploads = new Map<string, Upload>();
  readonly #listeners = new Set<(entry: OutboxEntry) => void>();
  readonly #clients = new Set<StudioClientImpl>();
  #closed = false;
  #controlGeneration = 0;
  constructor(
    open: (scope: ClientContextScope, signal: AbortSignal) => Promise<ClientTransport>,
    readonly journal = new DeliveryJournal(),
    readonly lookup?: Lookup,
    readonly approvalRevision?: () => number,
    readonly onSettled?: (destination: Destination) => void,
  ) {
    this.#open = open;
    for (const row of journal.records.values()) {
      // Restart restores receipts, not jobs. Body and transient grants belong
      // to the author. A new process must never infer permission to replay.
      if (!terminal(row.entry.phase) && row.entry.phase !== "failed") {
        const knownSafe = row.stage === "accepted" || row.stage === "bound";
        row.entry = { ...row.entry, ...(row.entry.steering && { steering: "direct" }), phase: knownSafe ? "failed" : "unknown" };
      }
      if (!terminal(row.entry.phase)) this.#restored.add(row);
      this.#rememberBinding(row);
      this.#entries.set(row.entry.id, row.entry);
      this.#published.set(row.entry.id, row.entry);
    }
    this.#trim();
    for (const row of this.#entries.values()) {
      if (row.phase === "unknown") void this.reconcile(row.id).catch(() => {});
    }
  }

  #rememberBinding(record: DeliveryRecord) {
    const { entry, source } = record;
    if (!entry.sessionId || !source.draftId) return;
    this.#bindings.set(this.#key(source.workspaceId, undefined, source.draftId),
      { workspaceId: entry.workspaceId, sessionId: entry.sessionId });
  }

  #store(record: DeliveryRecord) {
    if (terminal(record.entry.phase)) this.#restored.delete(record);
    const entry = this.journal.save(record);
    this.#entries.set(entry.id, entry);
    const publish = () => {
      if (this.#closed || this.#entries.get(entry.id) !== entry) return;
      this.#published.set(entry.id, entry);
      for (const listener of this.#listeners) listener(entry);
      this.#trim();
    };
    if (this.journal.file) void this.journal.durable(entry.id).then(publish, () => {});
    else publish();
    return entry;
  }

  async admit(owner: object, input: ConversationSubmission) {
    const generation = this.#controlGeneration;
    if (input.retry && this.journal.records.has(input.id)) await this.reconcile(input.id);
    this.#assertWritable(generation);
    const entry = this.submit(owner, input);
    await this.journal.durable(input.id);
    return entry;
  }

  async decide(owner: object, input: OutboxControl) {
    if (input.action === "reconcile") return this.reconcile(input.id);
    const generation = this.#controlGeneration;
    if (input.action === "resume") await this.reconcile(input.id);
    this.#assertWritable(generation);
    const entry = this.control(owner, input);
    await this.journal.durable(input.id);
    return entry;
  }

  reconcile(id: string): Promise<OutboxEntry> {
    const current = this.#checking.get(id);
    if (current) return current;
    const pending = this.#check(id).finally(() => { this.#checking.delete(id); });
    this.#checking.set(id, pending);
    return pending;
  }

  async #check(id: string): Promise<OutboxEntry> {
    const record = this.journal.records.get(id);
    if (!record) throw new Error(desktopText("找不到提交凭证。", "Submission receipt not found."));
    const { entry, reservation } = record;
    if (terminal(entry.phase) || !this.lookup || !["unknown", "failed", "paused"].includes(entry.phase)) return entry;
    const destination = entry.sessionId ? { workspaceId: entry.workspaceId, sessionId: entry.sessionId } : reservation;
    if (!destination) return entry;
    const found = await this.lookup(destination, id);
    if (this.#closed || record.entry !== entry || this.journal.records.get(id) !== record || !found) return record.entry;
    // A missing row after dispatch says nothing about an interrupted model
    // request. Only a pre-dispatch reservation can be safely marked unwritten.
    const recoverable = record.stage === "creating" || record.stage === "created";
    const atDestination = destination.workspaceId === record.worktree?.workspaceId &&
      destination.workspaceId !== record.source.workspaceId;
    if (!found.itemId && !(recoverable && entry.phase === "unknown" && (!record.worktree || atDestination))) return entry;
    const lane = this.#laneOf(id);
    const job = lane?.jobs.find(item => item.entry.id === id);
    record.entry = { ...entry, ...destination, ...(found.itemId ? { phase: "submitted", itemId: found.itemId } : { phase: "failed" }) };
    record.stage = found.itemId ? "settled" : "bound";
    this.#rememberBinding(record);
    if (job && lane && found.itemId) {
      lane.jobs.splice(lane.jobs.indexOf(job), 1);
      job.entry = record.entry;
      this.#prune(lane);
    }
    const confirmed = this.#store(record);
    await this.journal.durable(id);
    if (found.itemId) this.onSettled?.(destination);
    return confirmed;
  }

  /** A steering command can return while the native queue is still busy.
   * Listen independently of the dispatching view and its connection lifetime. */
  confirm({ itemId, ...target }: DeliveryConfirmation) {
    this.#settle(target, { phase: "submitted", itemId });
  }

  confirmRemoval(target: DeliveryIdentity) {
    this.#settle(target, { phase: "removed" });
    return this.journal.durable(target.clientSubmissionId);
  }

  #settle({ workspaceId, sessionId, clientSubmissionId }: DeliveryIdentity, outcome: { phase: "submitted"; itemId: string } | { phase: "removed" }) {
    const record = this.journal.records.get(clientSubmissionId);
    if (this.#closed || !record || record.stage !== "dispatching" ||
        record.entry.sessionId !== sessionId || record.entry.workspaceId !== workspaceId ||
        (record.entry.phase !== "dispatching" && record.entry.phase !== "unknown")) return;
    const lane = this.#laneOf(clientSubmissionId);
    const job = lane?.jobs[0];
    record.stage = "settled";
    const { error: _, ...entry } = record.entry;
    record.entry = { ...entry, ...outcome };
    if (lane && job?.record === record) {
      job.entry = record.entry;
      lane.jobs.shift();
      this.#prune(lane);
    }
    this.#store(record);
    if (outcome.phase === "submitted") this.onSettled?.({ workspaceId: entry.workspaceId, sessionId: entry.sessionId! });
  }

  #laneOf(id: string) {
    return [...this.#lanes.values()].find(row => row.jobs.some(job => job.entry.id === id));
  }

  subscribe(listener: (entry: OutboxEntry) => void) {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }
  list() { return [...this.#published.values()]; }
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
    if (input.steer && (!sessionId || input.literal))
      throw new Error(desktopText("纠偏需要正在运行的会话。", "Steering requires an active conversation."));
    const prior = this.journal.records.get(id);
    if (prior && !prior.digest && prior.entry.phase === "cancelled") {
      if (prior.source.workspaceId !== workspaceId || prior.source.sessionId !== sessionId || prior.source.draftId !== draftId)
        throw new Error(desktopText("提交目标已改变。", "Submission target changed."));
      return prior.entry;
    }
    // A queued next turn can hold its lane for the entire run. A steer needs
    // the same journal and control checks, but must not wait behind that turn.
    const key = this.#key(workspaceId, sessionId, draftId, input.steer);
    const binding = this.#bindings.get(key);
    const target = binding ?? { workspaceId, ...(sessionId && { sessionId }) };
    const lane: Lane = this.#lanes.get(key) ?? this.#lanes.get(this.#key(target.workspaceId, target.sessionId, draftId, input.steer))
      ?? { ...target, jobs: [], busy: false, paused: false };
    const images = prompt.images?.map(image => {
      if (image.type !== "stagedImage") return image;
      const upload = this.#uploads.get(image.uploadId);
      if (!upload?.final || upload.owner !== owner) throw new Error(desktopText("图片传输已过期，请重试", "Image upload expired. Retry."));
      return { type: "image" as const, mimeType: image.mimeType, data: upload.data };
    });
    for (const image of prompt.images ?? []) if (image.type === "stagedImage") this.#dropUpload(image.uploadId);
    const body = { ...prompt, ...(images && { images }) } as PromptTextInput;
    const digest = submissionDigest({ ...input, prompt: body });
    if (prior && prior.digest !== digest)
      throw new Error(desktopText("内容或目标已改变，请作为新消息发送。", "Content or destination changed. Send as a new message."));
    if (prior) {
      if (!input.retry || prior.entry.phase !== "failed") return prior.entry;
      const pending = this.#laneOf(id);
      if (pending) return this.control(owner, { id, action: "resume" });
    }
    if (lane.jobs.length >= 64) throw new Error(desktopText("待发队列已满", "Outbox is full"));
    // Restored jobs have no body. Never let another Enter leapfrog the
    // unresolved head of this lane. Unrelated sessions remain writable.
    for (const record of this.#restored) {
      if (record === prior) break;
      if (Boolean(record.entry.steering) !== Boolean(input.steer)) continue;
      const source = record.source;
      const destination = record.entry.sessionId ? record.entry : record.reservation;
      const same = this.#key(source.workspaceId, source.sessionId, source.draftId, input.steer) === key ||
        (target.sessionId && destination?.workspaceId === target.workspaceId && destination.sessionId === target.sessionId);
      if (same) throw new Error(desktopText("请先核对前一条消息。", "Resolve the previous message first."));
    }
    if (prior) this.#restored.delete(prior);
    const submittedAt = prior?.entry.submittedAt ?? new Date().toISOString();
    const entry: OutboxEntry = { id, attempt: (prior?.entry.attempt ?? 0) + 1, submittedAt, sourceWorkspaceId: workspaceId,
      workspaceId: lane.workspaceId, ...(draftId && { draftId }), ...(lane.sessionId && { sessionId: lane.sessionId }),
      ...(input.steer && { steering: "direct" }), phase: lane.paused ? "paused" : "queued" };
    const source = { workspaceId, ...(sessionId && { sessionId }), ...(draftId && { draftId }) };
    const record: DeliveryRecord = { entry, source, digest, stage: lane.sessionId ? "bound" : "accepted",
      ...(prior?.reservation && { reservation: prior.reservation }),
      ...(input.worktree?.mode === "create" && { worktree: {} }) };
    const job: Job = { owner, input, entry, record, cancellation: new AbortController(), prompt: body,
      approvalRevision: this.approvalRevision?.(), controlGeneration: this.#controlGeneration };
    lane.jobs.push(job);
    this.#lanes.set(key, lane);
    this.#publish(job, lane, entry.phase);
    this.#schedule(lane);
    return job.entry;
  }

  #key(workspaceId: string, sessionId?: string, draftId?: string, steer = false) {
    return JSON.stringify([workspaceId, steer ? "steer" : sessionId ? "session" : "draft", sessionId ?? draftId]);
  }
  #publish(job: Job, lane: Lane, phase: OutboxEntry["phase"], error?: string) {
    if (this.#closed || job.entry.phase === "cancelled") return;
    const { error: _, launch: _previous, ...entry } = job.entry;
    const choice = lane.launch;
    const launch = phase === "launch" && choice && "state" in choice ? {
      state: choice.state,
      actions: Object.entries(launchActions(choice)).filter(([, callback]) => callback).map(([name]) => name as WorktreeLaunchAction),
    } : undefined;
    job.entry = { ...entry, phase, ...(launch && { launch }), workspaceId: lane.workspaceId, ...(lane.sessionId && { sessionId: lane.sessionId }), ...(error && { error }) };
    job.record.entry = job.entry;
    if (terminal(phase)) job.record.stage = "settled";
    job.entry = this.#store(job.record);
  }
  #pause(lane: Lane) {
    lane.paused = true;
    for (const job of lane.jobs) if (["queued", "preparing"].includes(job.entry.phase)) this.#publish(job, lane, "paused");
    lane.wake?.();
  }

  #assertWritable(generation: number) {
    if (this.#closed || generation !== this.#controlGeneration)
      throw new Error(desktopText("控制权已变更，发送已暂停。", "Control changed. Sending paused."));
  }

  releaseUploads(owner: object) {
    for (const [id, upload] of this.#uploads) if (upload.owner === owner) this.#dropUpload(id);
  }

  pauseForControlLoss() {
    this.#controlGeneration++;
    for (const lane of new Set(this.#lanes.values())) if (lane.jobs.length) this.#pause(lane);
  }

  disconnect(owner: object) {
    this.releaseUploads(owner);
    for (const lane of new Set(this.#lanes.values())) {
      if (lane.jobs.some(job => job.owner === owner && job.entry.phase !== "dispatching")) this.#pause(lane);
    }
  }

  control(owner: object, { id, action, target }: OutboxControl) {
    const entry = this.journal.records.get(id)?.entry;
    if (!entry && action === "cancel" && id && target?.workspaceId && (target.sessionId || target.draftId)) {
      // A priority cancel can overtake a fragmented submit. Remember the
      // decision before acknowledging it so that a late submit is harmless.
      const cancelled: OutboxEntry = { id, phase: "cancelled", workspaceId: target.workspaceId,
        ...(target.draftId && { draftId: target.draftId }), ...(target.sessionId && { sessionId: target.sessionId }) };
      const { workspaceId, draftId, sessionId } = target;
      return this.#store({ entry: cancelled, source: { workspaceId, ...(draftId && { draftId }), ...(sessionId && { sessionId }) }, stage: "settled" });
    }
    if (!entry) throw new Error(desktopText("待发消息已不存在", "Outbox item no longer exists"));
    const lane = this.#laneOf(id);
    const job = lane?.jobs.find(item => item.entry.id === id);
    if (!lane || !job) {
      if (action === "remove" && !terminal(entry.phase)) {
        const record = this.journal.records.get(id)!;
        record.stage = "settled";
        record.entry = { ...entry, phase: "removed" };
        return this.#store(record);
      }
      return entry;
    }
    if (action === "cancel") {
      if (entry.phase === "dispatching" || entry.phase === "unknown") return entry;
      const head = lane.jobs[0] === job;
      lane.jobs.splice(lane.jobs.indexOf(job), 1);
      this.#publish(job, lane, "cancelled");
      job.cancellation.abort();
      if (head) {
        lane.wake?.();
        if (lane.jobs.length) this.#pause(lane);
      }
      this.#prune(lane);
      return job.entry;
    }
    if (lane.launch && lane.jobs[0] === job) {
      const choice = lane.launch;
      const callback = "onChoice" in choice
        ? action === "createWorktree" ? () => choice.onChoice("create")
          : action === "continueHere" ? () => choice.onChoice("current") : undefined
        : entry.launch?.actions.includes(action as WorktreeLaunchAction) ? launchActions(choice)[action as WorktreeLaunchAction] : undefined;
      if (callback) {
        this.#resume(lane, owner);
        callback();
      }
      return job.entry;
    }
    if (action === "steer" && lane.wake && !lane.paused && lane.jobs[0] === job && entry.phase === "queued") {
      if (job.input.literal) throw new Error(desktopText("正文消息将按队列发送，不能用于纠偏。", "Literal messages must stay in the queue and cannot steer a turn."));
      lane.steer = true;
      lane.wake();
    } else if (action === "remove" && entry.phase !== "dispatching" && (!lane.busy || lane.wake || lane.jobs[0] !== job)) {
      if (lane.jobs[0] === job) lane.wake?.();
      lane.jobs.splice(lane.jobs.indexOf(job), 1);
      this.#publish(job, lane, "removed");
      this.#prune(lane);
    } else if (lane.paused && lane.jobs[0] === job && entry.phase !== "unknown") {
      if (action !== "resume") return entry;
      this.#resume(lane, owner);
      this.#schedule(lane);
    }
    return job.entry;
  }

  #resume(lane: Lane, owner: object) {
    lane.paused = false;
    for (const item of lane.jobs) {
      item.owner = owner;
      if (item.controlGeneration !== this.#controlGeneration || item.entry.phase === "failed") {
        item.input = { ...item.input, retry: true };
        item.entry = { ...item.entry, attempt: (item.entry.attempt ?? 1) + 1 };
      }
      item.controlGeneration = this.#controlGeneration;
      if (item.entry.phase === "paused" || item.entry.phase === "failed" || item.entry.phase === "approval")
        this.#publish(item, lane, "queued");
    }
  }

  #prune(lane: Lane) {
    if (!lane.jobs.length) for (const [key, value] of this.#lanes) if (value === lane) this.#lanes.delete(key);
    this.#trim();
  }

  #trim() {
    for (const [id, entry] of this.#entries) {
      if (this.#entries.size <= 512) break;
      if (terminal(entry.phase) && this.#published.get(id) === entry) {
        this.#entries.delete(id);
        this.#published.delete(id);
      }
    }
  }
  #schedule(lane: Lane) {
    if (lane.busy || lane.paused || this.#closed || !lane.jobs.length) return;
    lane.busy = true;
    const job = lane.jobs[0]!;
    void this.#execute(lane, job).catch(error => {
      if (job.cancellation.signal.aborted || job.record.entry.phase === "removed") return;
      if (error instanceof WorktreeCancelled) {
        this.#publish(job, lane, "cancelled", error.message || undefined);
        lane.jobs.shift();
      } else if (job.record.entry.phase !== "submitted") {
        const unknown = error instanceof UnknownOutcome || (job.record.worktree && !lane.sessionId && job.controlGeneration !== this.#controlGeneration) || (job.entry.phase === "dispatching" && !(error instanceof NotWritten));
        if (!unknown && job.entry.phase === "dispatching") job.record.stage = "bound";
        this.#publish(job, lane, unknown ? "unknown" : "failed", unknown ? uncertain() : error?.message ?? String(error));
      }
      this.#pause(lane);
    }).finally(() => {
      lane.busy = false;
      delete lane.steer;
      this.#prune(lane);
      this.#schedule(lane);
    });
  }

  async #checkpoint(job: Job, stage: DeliveryRecord["stage"]) {
    const signal = job.cancellation.signal;
    signal.throwIfAborted();
    job.record.stage = stage;
    job.record.entry = job.entry;
    job.entry = this.#store(job.record);
    await this.journal.durable(job.entry.id);
    signal.throwIfAborted();
    if (this.#closed) throw new Error("Host is closing");
  }

  async #prepareDraft(client: StudioClientImpl, lane: Lane, job: Job) {
    let workspaceId = lane.workspaceId;
    const create = async () => {
      const earlier = job.record.reservation;
      const requested = earlier?.workspaceId === workspaceId ? earlier.sessionId :
        (workspaceId === job.input.workspaceId ? job.input.create?.sessionId : undefined) ?? randomUUID();
      job.record.reservation = { workspaceId, sessionId: requested as SessionId };
      await this.#checkpoint(job, "creating");
      this.#assertWritable(job.controlGeneration);
      const { approvalMode, ...create } = job.input.create ?? {};
      const created = await command(client, "session.create", {
        ...create, sessionId: requested,
        // A restored draft cannot lower an approval policy tightened while it was away.
        ...(approvalMode && !job.input.retry && job.approvalRevision === this.approvalRevision?.() && { approvalMode }),
      });
      job.cancellation.signal.throwIfAborted();
      job.record.reservation = { workspaceId, sessionId: created.sessionId };
      await this.#checkpoint(job, "created");
      return created;
    };
    if (job.input.create?.sessionKind === "chat") return create();
    const { signal } = job.cancellation;
    let retained = false;
    try {
      return await launchDraftWorktree({
        client, create, intent: job.input.worktree, sourceId: lane.workspaceId, project: undefined,
        zh: () => getDesktopLanguage() === "zh",
        current: () => !this.#closed && !signal.aborted, signal,
        retained: () => { retained = true; },
        invoke: async <K extends keyof SessionWorktreeResultMap>(name: K, input: CommandInput<K>) => {
          if (name === "worktrees.session.create") {
            const { operationId } = input as CommandInput<"worktrees.session.create">;
            job.record.worktree = { ...(operationId && { operationId }) };
            await this.#checkpoint(job, "checkout");
          }
          if (name !== "worktrees.session.create.cancel" && name !== "worktrees.session.create.status")
            this.#assertWritable(job.controlGeneration);
          const result = (await command(client, name, input)).result as SessionWorktreeResultMap[K];
          if (name === "worktrees.session.create") {
            const created = result as SessionWorktreeResultMap["worktrees.session.create"];
            job.record.worktree = { ...job.record.worktree, worktreeId: created.worktree.id,
              ...(created.workspaceId && { workspaceId: created.workspaceId as WorkspaceId }) };
            await this.#checkpoint(job, "checkout");
          }
          return result;
        },
        open: async destination => {
          job.record.worktree = { ...job.record.worktree, workspaceId: destination };
          await this.#checkpoint(job, "switching");
          this.#assertWritable(job.controlGeneration);
          await command(client, "workspace.open", { workspaceId: destination });
          if ((await client.bootstrap()).selected.workspaceId !== destination) {
            throw new Error(desktopText("工作树目标已改变，请重试。", "The target workspace changed. Please retry."));
          }
          workspaceId = destination;
          await this.#checkpoint(job, "switching");
        },
        publish: choice => {
          if (!choice || ("state" in choice && choice.state.phase === "ready")) {
            delete lane.launch;
            return;
          }
          lane.launch = choice;
          this.#publish(job, lane, "onChoice" in choice ? "worktree" : "launch");
          if ("onChoice" in choice || choice.onRetry || choice.onProceed) this.#pause(lane);
        },
      });
    } catch (error) {
      if (error instanceof WorktreeCancelled && retained) {
        throw new WorktreeCancelled(desktopText("工作树已保留，可在工作树管理中查看。", "The worktree was kept. View it in the worktree manager."));
      }
      throw error;
    } finally {
      delete lane.launch;
    }
  }

  async #execute(lane: Lane, job: Job) {
    const { signal } = job.cancellation;
    const active = () => !this.#closed && !signal.aborted && lane.jobs[0] === job;
    this.#publish(job, lane, "preparing");
    if (!active()) return;
    if (this.journal.file) await this.journal.durable(job.entry.id);
    if (!active() || lane.paused) return;
    const client = new StudioClientImpl(await this.#open({ workspaceId: lane.workspaceId, ...(lane.sessionId && { sessionId: lane.sessionId }) }, signal));
    this.#clients.add(client);
    try {
      if (!active()) return;
      const boot = await client.bootstrap();
      if (lane.paused || !active()) return;
      if (!lane.sessionId) {
        const created = await this.#prepareDraft(client, lane, job);
        if (!active()) return;
        if ("worktreeWorkspaceId" in created && created.worktreeWorkspaceId) lane.workspaceId = created.worktreeWorkspaceId as WorkspaceId;
        lane.sessionId = created.sessionId as SessionId;
      } else if (boot.snapshot?.sessionId !== lane.sessionId) {
        const resumed = await command(client, "session.resume", { threadId: job.input.threadId ?? threadIdFor(lane.sessionId) });
        if (resumed.sessionId !== lane.sessionId) throw new Error(desktopText("会话已变更，发送已暂停", "Session changed. Sending paused."));
      }
      if (!active()) return;
      const sessionId = lane.sessionId;
      this.#lanes.set(this.#key(lane.workspaceId, sessionId, undefined, job.input.steer), lane);
      if (job.input.draftId) {
        const key = this.#key(job.input.workspaceId, undefined, job.input.draftId);
        this.#bindings.set(key, { workspaceId: lane.workspaceId, sessionId });
        job.record.reservation = { workspaceId: lane.workspaceId, sessionId };
      }
      for (const item of lane.jobs) {
        item.record.stage = "bound";
        this.#publish(item, lane, lane.paused ? "paused" : item === job ? "preparing" : item.entry.phase);
      }
      if (lane.paused || !active()) return;
      const manifest = await client.query("capabilities.get", {});
      const supports = (id: string) => manifest.capabilities.some(row => row.id === id && row.grade !== "unavailable");
      const turnVersion = manifest.capabilities.find(row => row.id === "turn.submit" && row.grade !== "unavailable")?.version;
      if (!turnVersion) throw new Error(desktopText("请升级 Runtime 后重试", "Upgrade the Runtime and retry."));
      const exact = turnVersion >= 3;
      if (job.input.preferences?.setGoal && turnVersion < 4)
        throw new Error(desktopText("当前 Runtime 不支持 /goal set。消息已保留，请升级后重试。", "Upgrade the Runtime to use /goal set. Your message is saved."));
      if (job.input.preferences?.mode === "precise" && !supports("mode.precise.enter"))
        throw new Error(desktopText("请升级 Runtime 后再进入 Precise 模式。消息已保留。", "Upgrade the Runtime to use Precise mode. Your message is saved."));
      if (job.input.steer && !supports("core.steer"))
        throw new Error(desktopText("当前会话不支持纠偏。", "This conversation does not support steering."));
      if (job.input.literal && turnVersion < 2) {
        throw new Error(desktopText("请升级 Runtime 后再作为正文发送。消息已保留。", "Upgrade the Runtime to send as text. Your message is saved."));
      }
      if (lane.paused || !active()) return;
      await new Promise<void>(resolve => {
        const check = () => {
          const { entities, interaction } = client.getState();
          if (interaction.pending) {
            this.#publish(job, lane, "approval");
            this.#pause(lane);
          }
          if (!lane.paused && active() && (entities.snapshot?.isCompacting || (entities.snapshot?.isStreaming && !job.input.steer))) {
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
      if (lane.paused || !active()) return;
      this.#publish(job, lane, "preparing");
      const target = () => active() ? client.getState().entities.snapshot?.sessionId : undefined;
      await submitPromptWithImages(client, job.prompt, target, getDesktopLanguage() === "zh", async prompt => {
        if (lane.paused || !active()) return;
        if (target() !== sessionId) throw new Error(desktopText("会话已变更", "Session changed"));
        // Persist intent first. A cancel can still win during the disk write.
        await this.#checkpoint(job, "dispatching");
        if (!active() || lane.paused) return;
        if (target() !== sessionId) throw new Error(desktopText("会话已变更", "Session changed"));
        this.#assertWritable(job.controlGeneration);
        const clientSubmissionId = job.input.id;
        const commit = (itemId: string) => {
          if (job.entry.phase === "submitted" || !active()) return;
          this.confirm({ workspaceId: lane.workspaceId, sessionId, clientSubmissionId, itemId });
        };
        const unsubscribe = client.subscribe({ scope: "all" }, event => {
          if (!exact || event.kind !== "conversation.changed" || event.sessionId !== sessionId) return;
          const update = event.update;
          if (update.kind === "conversation.message.completed" && update.item.role === "user" &&
              update.item.clientSubmissionId === clientSubmissionId) commit(update.item.itemId);
        });
        try {
          this.#publish(job, lane, "dispatching");
          const requestId = createBrowserClockAndIds().newRequestId();
          const tagged = { ...prompt, ...(exact && { clientSubmissionId }) };
          const result = lane.steer || job.input.steer
            ? await command(client, "core.steer", tagged, requestId)
            : await command(client, "turn.submit", { ...job.input.preferences, ...tagged, sessionId, ...(job.input.literal && { literal: true }) }, requestId);
          // A removal or the native user row can arrive before this command's receipt.
          if (terminal(job.entry.phase)) return;
          const receipt = result.submission;
          if (!exact || receipt?.clientSubmissionId !== clientSubmissionId) throw new UnknownOutcome(uncertain());
          if (receipt.delivery === "written" && receipt.itemId) commit(receipt.itemId);
          else if (job.input.steer && receipt.delivery === "pending") {
            // Native steering has its own FIFO. Release the lane, keeping the
            // journal unresolved until the exact user row or removal arrives.
            lane.jobs.shift();
            job.entry = { ...job.entry, steering: "admitted" };
            this.#publish(job, lane, "unknown");
          } else if (receipt.delivery === "not-written") throw new NotWritten(receipt.error ?? desktopText("消息未写入。", "Message was not written."));
          else throw new UnknownOutcome(uncertain());
        } finally { unsubscribe(); }
      });
    } finally {
      this.#clients.delete(client);
      await client.close();
    }
  }

  async close() {
    this.#closed = true;
    for (const lane of new Set(this.#lanes.values())) {
      for (const job of lane.jobs) if (job.entry.phase !== "dispatching") job.cancellation.abort();
      lane.wake?.();
    }
    for (const id of this.#uploads.keys()) this.#dropUpload(id);
    await Promise.allSettled([...this.#clients].map(client => client.close()));
    this.#listeners.clear();
    await Promise.allSettled(this.#checking.values());
    await this.journal.close();
  }
}
