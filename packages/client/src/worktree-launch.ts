import type { CommandInput, DraftWorktreeIntent, StudioClient, WorktreeLaunchState, WorkspaceId } from "@omp-studio/client-contract";
import type { OperatorStateSnapshot, SessionWorktreeResultMap, WorktreeCreateStatus } from "@omp-studio/studio-protocol";
import type { ClientState } from "./reducer.js";
import { createBrowserClockAndIds } from "./clock.js";

export type DraftWorktreeChoice = { onChoice(value: "create" | "current"): void } | {
  state: WorktreeLaunchState;
  onCancel?: () => void;
  onContinueHere?: () => void;
  onRetry?: () => void;
  onProceed?: () => void;
};
export class WorktreeCancelled extends Error {}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

export type WorktreeLaunchOptions = {
  client: StudioClient & { getState?: () => ClientState };
  sourceId: WorkspaceId | undefined;
  project: string | undefined;
  intent: DraftWorktreeIntent | undefined;
  create(): Promise<OperatorStateSnapshot>;
  open(workspaceId: WorkspaceId): Promise<void>;
  invoke<K extends keyof SessionWorktreeResultMap>(kind: K, input: CommandInput<K>): Promise<SessionWorktreeResultMap[K]>;
  apply?(snapshot: OperatorStateSnapshot): Promise<void>;
  invalidateSource?(): void;
  current(): boolean;
  zh(): boolean;
  publish(value: DraftWorktreeChoice | undefined): void;
  retained(): void;
  signal: AbortSignal;
};
const message = (cause: unknown, fallback: string) => cause instanceof Error && cause.message ? cause.message : fallback;

/** One launch belongs to one cold draft. The source worker is never a send target
 * until the startup decision and any requested checkout switch have settled. */
export async function launchDraftWorktree(options: WorktreeLaunchOptions): Promise<OperatorStateSnapshot & { worktreeWorkspaceId?: WorkspaceId }> {
  const { client, invoke, open, sourceId, intent, create, current, zh, signal, publish } = options;
  const explicit = intent?.mode === "create" ? intent : undefined;
  const operationId = createBrowserClockAndIds().newRequestId();
  let state: WorktreeLaunchState = {
    startedAt: Date.now(), phase: "preparing", phases: ["preparing"],
    ...(options.project && { project: options.project }),
    ...(explicit && { base: explicit.base, keepChanges: explicit.keepChanges, ...(explicit.branch && { branch: explicit.branch }) }),
  };
  let source: OperatorStateSnapshot | undefined;
  let switched = false;
  let stopped: "cancel" | "current" | undefined;
  let interrupt: (() => void) | undefined;
  let wake: (() => void) | undefined;
  let worktreeId: string | undefined;
  let targetId: WorkspaceId | undefined;
  let finished = false;
  const text = (cn: string, en: string) => zh() ? cn : en;
  const check = () => {
    if (stopped || signal.aborted || !current()) throw new WorktreeCancelled();
  };
  function stop(action: "cancel" | "current") {
    if (finished || stopped) return;
    stopped = action;
    if (current()) publish({ state: { ...state, phase: "cancelling" } });
    interrupt?.();
    wake?.();
  }
  function show(phase: WorktreeLaunchState["phase"], details?: Partial<WorktreeLaunchState>, resume?: () => void) {
    check();
    const { error: _, completed: _completed, total: _total, ...previous } = state;
    state = { ...previous, ...details, phase, phases: phase === state.phase ? state.phases : [...state.phases, phase] };
    publish({ state, onCancel: () => stop("cancel"),
      ...(state.sourceBranch && { onContinueHere: () => stop("current") }),
      ...(resume && (phase === "failed" ? { onRetry: resume } : { onProceed: resume })),
    });
  }
  async function pause(phase: "warning" | "failed", details: Partial<WorktreeLaunchState>) {
    const next = deferred<void>();
    wake = next.resolve;
    show(phase, details, next.resolve);
    await next.promise;
    wake = undefined;
    check();
  }
  async function branch() {
    if (!sourceId) return;
    options.invalidateSource?.();
    const repo = await client.query("git.repository.head", { workspaceId: sourceId });
    if (!repo.detached) return repo.branch;
    const detached = await client.query("git.repository.summary", { workspaceId: sourceId });
    return detached.detached ? detached.headOid?.slice(0, 10) : detached.branch;
  }
  async function prepare() {
    if (explicit) show("preparing");
    source = await create();
    check();
    const { sessionId } = source;
    const selected = client.getState?.()?.connection.selected?.workspaceId;
    if (intent && sourceId && selected && sourceId !== selected) throw Error(text("源项目已切换，请重新选择。", "The source project changed. Select it again."));
    const manifest = await client.query("capabilities.get", {});
    check();
    const has = (kind: string) => manifest.capabilities.some(row => row.id === kind && row.grade !== "unavailable");
    const progress = has("worktrees.session.create.status") && has("worktrees.session.create.cancel");
    if (explicit && !(progress && has("worktrees.session.create") && has("worktrees.session.startPolicy"))) {
      throw Error(text("请升级 Runtime 后再从所选基准创建工作树。", "Upgrade the Runtime to create a worktree from this base."));
    }
    if (!has("worktrees.session.startPolicy")) return source;
    const policy = await invoke("worktrees.session.startPolicy", { sessionId });
    check();
    if (!policy.eligible) {
      if (explicit) throw Error(text("只能在主 Git 工作区的新会话中创建工作树。", "A new session in the primary Git checkout is required."));
      return source;
    }
    let decision = intent?.mode ?? policy.policy;
    if (decision === "ask") {
      const choice = deferred<"create" | "current">();
      wake = () => choice.reject(new WorktreeCancelled());
      publish({ onChoice: choice.resolve });
      decision = await choice.promise;
      wake = undefined;
      check();
      publish(undefined);
    }
    if (decision === "current") await invoke("worktrees.session.continueHere", { sessionId });
    if (decision !== "create") return source;
    show("preparing");
    const sourceBranch = await branch().catch(() => undefined);
    show("preparing", sourceBranch ? { sourceBranch } : {});
    const identity = { operationId, sessionId };
    const status = () => has("runtime.views.workbenchRead")
      ? client.query("worktrees.session.create.status", identity)
      : invoke("worktrees.session.create.status", identity);
    const update = (snapshot: WorktreeCreateStatus) => {
      if (stopped || !current() || snapshot.operationId !== operationId || snapshot.phase === "unknown") return;
      worktreeId = snapshot.worktreeId ?? worktreeId;
      if (snapshot.phase === "failed" || snapshot.phase === "cancelled") return;
      show(snapshot.phase === "created" ? "registering" : snapshot.phase, {
        ...(snapshot.branch && { branch: snapshot.branch }), ...(snapshot.hook && { hook: snapshot.hook }),
        ...(snapshot.total !== undefined && snapshot.completed !== undefined && { total: snapshot.total, completed: snapshot.completed }),
      });
    };
    const pending = invoke("worktrees.session.create", {
      sessionId, freshOnly: true, keepChanges: explicit?.keepChanges ?? false,
      ...(progress && { operationId }), ...(explicit && { base: explicit.base }), ...(explicit?.branch && { branch: explicit.branch }),
    });
    if (progress) interrupt = () => { void invoke("worktrees.session.create.cancel", identity).catch(() => {}); };
    const stopWatching = progress ? watchStatus(status, update, signal) : undefined;
    let failure: unknown;
    try {
      const result = await pending;
      targetId = result.workspaceId as WorkspaceId | undefined;
      worktreeId = result.worktree.id;
      show("registering", { branch: result.worktree.branch, directory: result.worktree.directory, ...(result.hook && { hook: result.hook }) });
    } catch (error) { failure = error; }
    finally { stopWatching?.(); interrupt = undefined; }
    if (stopped && progress && !worktreeId && current()) worktreeId = (await status().catch(() => undefined))?.worktreeId;
    check();
    if (failure || !targetId) {
      if (!progress) throw failure ?? Error(text("未能登记工作树。", "Could not register the worktree."));
      // The create may have succeeded even when its receipt was lost. Recovery
      // is read/open only, never a second create for this submission.
      let result = await status().catch(() => undefined);
      while (!result || result.phase === "unknown" || !["created", "failed", "cancelled"].includes(result.phase)) {
        await pause("failed", { error: text("创建结果未知，请检查后重试查询。", "Creation outcome unknown. Check the worktrees and retry the lookup.") });
        result = await status().catch(() => undefined);
      }
      check();
      update(result);
      if (result.phase === "cancelled") throw new WorktreeCancelled();
      if (!worktreeId) throw failure ?? Error(text("未能创建工作树。", "Could not create the worktree."));
      await pause("failed", { error: message(failure, text("未能登记工作树。", "Could not register the worktree.")) });
    }
    if (state.hook ? state.hook.state !== "succeeded" : failure !== undefined) {
      await pause("warning", state.hook ? {} : { error: text("初始化结果未知。", "Initialization outcome unknown.") });
    }
    for (;;) {
      check();
      try {
        if (!targetId) {
          show("registering");
          const opened = await invoke("worktrees.session.open", { sessionId, id: worktreeId! });
          targetId = opened.workspaceId as WorkspaceId;
        }
        show("opening-session");
        switched = true;
        await open(targetId);
        check();
        return await create();
      } catch (error) {
        await pause("failed", { error: message(error, text("打开工作树失败。", "Could not open the worktree.")) });
      }
    }
  }
  const abort = () => stop("cancel");
  signal.addEventListener("abort", abort);
  try {
    check();
    const created = await prepare();
    check();
    try { await options.apply?.(created); }
    catch (error) {
      check();
      throw Object.assign(new Error(message(error, text("应用会话预设失败", "Failed to apply session preferences"))), {
        createdSessionId: created.sessionId, worktreeWorkspaceId: targetId,
      });
    }
    check();
    if (!targetId) return created;
    finished = true;
    publish({ state: { ...state, phase: "ready", phases: [...state.phases, "ready"] } });
    return { ...created, worktreeWorkspaceId: targetId };
  } catch (error) {
    if (!stopped || !current() || signal.aborted) throw error;
    if (worktreeId) options.retained();
    if (switched) {
      if (!sourceId) throw Error(text("无法恢复原工作区。", "Cannot restore the original workspace."));
      await open(sourceId);
    }
    if (stopped === "current" && source && current() && state.sourceBranch) {
      const here = switched ? await create() : source;
      if (await branch() !== state.sourceBranch || !current()) throw Error(text("原分支已变化，请重新确认。", "The source branch changed. Confirm it again before sending."));
      await invoke("worktrees.session.continueHere", { sessionId: here.sessionId });
      await options.apply?.(here);
      return here;
    }
    throw new WorktreeCancelled();
  } finally {
    signal.removeEventListener("abort", abort);
    if (!finished && current()) publish(undefined);
    finished = true;
  }
}

function watchStatus(read: () => Promise<WorktreeCreateStatus>, update: (status: WorktreeCreateStatus) => void, signal: AbortSignal) {
  let active = true, pending = false;
  async function poll() {
    if (!active || pending) return;
    pending = true;
    const result = await read().catch(() => undefined);
    pending = false;
    if (active && result) update(result);
  }
  const timer = setInterval(poll, 750);
  function stop() {
    active = false;
    clearInterval(timer);
    signal.removeEventListener("abort", stop);
  }
  signal.addEventListener("abort", stop);
  void poll();
  return stop;
}
