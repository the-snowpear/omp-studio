import { StudioDomainError } from "../domain-error";
import { cfgPlanEnabled } from "../../plan-mode/settings";
import { cfgGoalEnabled } from "../../goals/settings";
import { constants as fsConstants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname } from "node:path";
import { AgentBusyError } from "@oh-my-pi/pi-agent-core";
import { CompactionCancelledError } from "@oh-my-pi/pi-agent-core/compaction";
import type { Model } from "@oh-my-pi/pi-ai";
import { modelsAreEqual } from "@oh-my-pi/pi-catalog/models";
import { logger, prompt } from "@oh-my-pi/pi-utils";
import { cfgCycleOrder, cfgModelRoles } from "../../config/model-settings";
import type { PlanReviewChoice, PlanReviewRequestedEvent } from "../../extensibility/extensions/types";
import type { NativePlanReview, NativePlanReviewOperation } from "../plan-review-protocol";
import type { DeferredContentRef } from "../conversation-protocol";
import { readPlanFile, resolvePlanFilePath } from "../../plan-mode/plan-files";
import { sessionLocalProtocolOptions } from "../../internal-urls/context";
import { writeFileAtomically } from "../../utils/atomic-file";
import { runtimeText } from "../locale";
import type { StudioInteractionGateway } from "./interaction-port";
import type { PlanApprovalDetails } from "../../plan-mode/approved-plan";
import { autosaveApprovedPlan } from "../../plan-mode/plan-autosave";
import { resolvePlanModelTransition } from "../../plan-mode/model-transition";
import guidedGoalInterviewPrompt from "../../prompts/goals/guided-goal-interview.md" with { type: "text" };
import planModeApprovedPrompt from "../../prompts/system/plan-mode-approved.md" with { type: "text" };
import planModeCompactInstructionsPrompt from "../../prompts/system/plan-mode-compact-instructions.md" with { type: "text" };
import type { AgentSession } from "../../session/agent-session";
import type { ConfiguredThinkingLevel } from "../../utils/render-utils";
import { confineToWorkspace, formatPathRelativeToCwd, normalizePathLikeInput } from "../../tools/path-utils";
import { PROPOSE_COMMAND_NAME } from "../../tools/details/resolve";
import { toolCommandDispatches } from "../../tools/tool-commands";
import { type VibeOwnerScope, type VibeParentSession, VibeSessionRegistry } from "../../vibe/runtime";

export class StudioModeError extends StudioDomainError {
	constructor(
		readonly code: "INVALID_ARGUMENT" | "COMMAND_BLOCKED" | "MODE_CONFLICT" | "INTERACTION_REQUIRED",
		message: string,
	) {
		super(code, message);
		this.name = "StudioModeError";
	}
}

export interface StudioModeState {
	plan?: {
		status: "active" | "paused" | "off" | "review";
		planFilePath?: string;
		title?: string;
		body?: string;
		reviewHidden?: true;
	};
	goal?: {
		status: "active" | "paused" | "complete" | "off";
		objective?: string;
		tokenBudget?: number;
		tokensUsed?: number;
	};
	vibe?: { enabled: boolean; workerAgentIds: string[] };
	precise?: { enabled: boolean };
}

export type StudioModeChangeListener = (state: StudioModeState) => void;

export type StudioPlanReviewDecision = "execute" | "compact" | "keep" | "approve" | "refine" | "dismiss";

type PlanApprovalKind = "execute" | "compact" | "keep";
type PlanCompactionOutcome = "ok" | "cancelled" | "failed";

type PendingSessionMode =
	| { kind: "normal" }
	| { kind: "plan"; initialPrompt?: string }
	| { kind: "goal"; objective: string; tokenBudget?: number }
	| { kind: "vibe"; initialPrompt?: string }
	| { kind: "precise"; initialPrompt?: string };

const DEFAULT_PLAN_FILE = "local://PLAN.md";

// O_NOFOLLOW protects the final path component on platforms that expose it.
// Parent-directory swaps remain a cross-platform limitation: closing that race
// needs an openat/dirfd walk, which Node/Bun do not provide consistently.
const PLAN_WRITE_OPEN_FLAGS =
	fsConstants.O_WRONLY | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

async function writePlanFileSafely(absolutePath: string, body: string): Promise<void> {
	await mkdir(dirname(absolutePath), { recursive: true });
	const handle = await open(absolutePath, PLAN_WRITE_OPEN_FLAGS, 0o600);
	try {
		const stat = await handle.stat();
		if (!stat.isFile()) throw new Error("Plan save target is not a regular file");
		if (stat.nlink > 1) throw new Error("Plan save target has multiple hard links");
		await handle.truncate(0);
		await handle.writeFile(body);
	} finally {
		await handle.close();
	}
}

export async function resolveStudioPlanSavePath(
	input: string,
	cwd: string,
): Promise<{ absolutePath: string; relativePath: string }> {
	if (
		typeof input !== "string" ||
		input !== input.trim() ||
		(input.startsWith('"') && input.endsWith('"')) ||
		(input.startsWith("'") && input.endsWith("'"))
	) {
		throw new StudioModeError("INVALID_ARGUMENT", "Plan save path must be a workspace-relative file path");
	}
	const normalized = normalizePathLikeInput(input).replaceAll("\\", "/");
	const segments = normalized.split("/");
	if (
		!normalized ||
		normalized.includes("\0") ||
		normalized.length > 1024 ||
		normalized.startsWith("/") ||
		/^[A-Za-z]:/.test(normalized) ||
		normalized.endsWith("/") ||
		segments.some(segment => segment === ".." || segment.includes(":"))
	) {
		throw new StudioModeError("INVALID_ARGUMENT", "Plan save path must be a workspace-relative file path");
	}
	const relativeInput = segments.filter(segment => segment.length > 0 && segment !== ".").join("/");
	if (!relativeInput) {
		throw new StudioModeError("INVALID_ARGUMENT", "Plan save path must name a file");
	}
	const absolutePath = await confineToWorkspace(relativeInput, cwd);
	if (!absolutePath) {
		throw new StudioModeError("INVALID_ARGUMENT", "Plan save path must stay inside the workspace");
	}
	const relativePath = formatPathRelativeToCwd(absolutePath, cwd).replaceAll("\\", "/");
	if (!relativePath || relativePath === "." || relativePath.startsWith("../") || relativePath.includes("/../")) {
		throw new StudioModeError("INVALID_ARGUMENT", "Plan save path must stay inside the workspace");
	}
	return { absolutePath, relativePath };
}

/** Runtime-owned mode transitions shared by Bridge and presentation adapters. */
interface NativeReviewRecord {
	request: PlanReviewRequestedEvent;
	bodyRef?: DeferredContentRef & { reviewId: string };
	claimed: boolean;
	announced: boolean;
	emitted: Promise<void>;
}

export class StudioModeControlService {
	#review: NativeReviewRecord | undefined;
	#releaseReviewActions: (() => void) | undefined;
	interaction: StudioInteractionGateway | undefined;
	readonly #listeners = new Set<StudioModeChangeListener>();
	#planPreviousTools: string[] | undefined;
	#goalPreviousTools: string[] | undefined;
	#vibePreviousTools: string[] | undefined;
	#vibeOwnerScope: VibeOwnerScope | undefined;
	// Closing the deck retains only the exact file identity. Refining or leaving
	// plan mode retires the proposal, even if the next draft uses the same path.
	#proposal:
		| ({ sessionId: string; planFilePath: string; title: string } & (
				| { hidden: true }
				| { hidden?: false; body: string }
		  ))
		| undefined;
	#pendingSession: PendingSessionMode | undefined;
	#committing = false;
	#planReviewAbortPending = false;
	#turnOwnsModel = false;
	#planPreviousModelState: { model: Model; thinkingLevel?: ConfiguredThinkingLevel } | undefined;
	#pendingModelSwitch: { model: Model; thinkingLevel?: ConfiguredThinkingLevel } | undefined;
	readonly #unsubscribeSession: () => void;
	#unsubscribeModelRoles: () => void = () => {};

	constructor(
		readonly session: AgentSession,
		readonly referencePlan?: (reviewId: string, body: string) => DeferredContentRef,
	) {
		this.#unsubscribeSession = session.subscribe(event => {
			if (event.type === "goal_updated") this.#notify();
			if (event.type === "tool_execution_end" && this.#planReviewAbortPending && !event.isError) {
				if (
					event.toolName === PROPOSE_COMMAND_NAME ||
					toolCommandDispatches(event.toolName, event.result).some(
						dispatch => dispatch.tool === PROPOSE_COMMAND_NAME && dispatch.mode === "execute",
					)
				) {
					this.#planReviewAbortPending = false;
					queueMicrotask(() => {
						void this.#abortPlanReviewTurn();
					});
				}
			}
			if (event.type === "agent_end") {
				queueMicrotask(() => {
					void (async () => {
						await this.flushPendingModelSwitch();
						this.#announceReview();
						if (this.session.isStreaming || this.session.isCompacting) return;
						try {
							await this.applyPending();
						} catch (error) {
							logger.warn("Failed to apply a deferred session mode", { error: String(error) });
						}
					})();
				});
			}
		});
		this.rebindSettings();
	}

	/** Restore from this branch without appending a second mode change. */
	restorePrecise(): void {
		const last = this.session.sessionManager.getBranchView?.().findLast(entry => entry.type === "mode_change");
		const active = !this.session.isChatMode && last?.mode === "precise";
		if (active !== (this.session.getPreciseModeState()?.enabled === true))
			this.session.setPreciseModeState(active ? { enabled: true } : undefined);
	}

	rebindSettings(): void {
		this.restorePrecise();
		this.#bindReviewActions();
		this.#unsubscribeModelRoles();
		this.#unsubscribeModelRoles = cfgModelRoles.listen(this.session.settings, () => {
			if (!this.#turnOwnsModel && this.session.getPlanModeState()?.enabled) void this.#applyPlanModel();
		});
	}

	get #pendingPlan() {
		const plan = this.#proposal;
		return plan && !plan.hidden && plan.sessionId === this.session.sessionId ? plan : undefined;
	}

	/** The approval owns its text. Only its signed handle is retained, until save or resolution. */
	get reviewDocument() {
		const pending = this.#pendingPlan;
		const review = this.#review;
		if (!pending || !review || !this.referencePlan) return;
		const { reviewId } = review.request;
		const ref = (review.bodyRef ??= { ...this.referencePlan(reviewId, pending.body), reviewId });
		return { ref, text: pending.body };
	}

	state(): StudioModeState {
		return this.#projectPending(this.#committedState());
	}

	onChange(listener: StudioModeChangeListener): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#reviewTiers() {
		return this.session.getRoleModelCycle?.(cfgCycleOrder.get(this.session.settings))?.models ?? [];
	}
	reviewDetails(role?: string): NativePlanReview {
		const review = this.#review;
		if (!review || !this.#pendingPlan || review.request.sessionId !== this.session.sessionId)
			return { available: false, tiers: [] };
		const tiers = this.#reviewTiers()
			.slice(0, 32)
			.map(entry => ({
				role: entry.role,
				provider: entry.model.provider,
				model: entry.model.id,
				name: entry.model.name || entry.model.id,
				contextWindow: entry.model.contextWindow ?? undefined,
				...(entry.explicitThinkingLevel && entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
			}));
		const selected =
			tiers.find(tier => tier.role === role) ?? tiers.find(tier => tier.role === "default") ?? tiers[0];
		const usage = this.#executionContext(role ?? (tiers.length > 1 ? selected?.role : undefined));
		return {
			available: !review.claimed,
			reviewId: review.request.reviewId,
			tiers,
			selectedRole: selected?.role,
			contextRatio: usage === undefined ? undefined : usage.percent / 100,
			options: [...this.#reviewOptions(usage)],
		};
	}
	async executeReview(operation: NativePlanReviewOperation): Promise<unknown> {
		if (operation.sessionId !== this.session.sessionId)
			throw new StudioModeError("COMMAND_BLOCKED", "Plan session changed");
		if (operation.kind === "mode.plan.review.details") return this.reviewDetails(operation.role);
		if (!this.#review || this.#review.request.reviewId !== operation.reviewId)
			throw new StudioModeError("COMMAND_BLOCKED", "Plan review was replaced; reopen the review");
		if (operation.kind === "mode.plan.review.save") return this.#saveReview(this.#review, operation.markdown);
		if (operation.decision === "save") {
			await this.#saveReview(this.#review, this.#pendingPlan?.body ?? "");
			return { resolved: true };
		}
		await this.respondPlanReview(operation.decision, operation.feedback, operation.role);
		return { resolved: true };
	}
	#executionContext(role?: string) {
		const model =
			this.#reviewTiers().find(entry => entry.role === role)?.model ??
			this.#planPreviousModelState?.model ??
			this.session.model;
		const window = model?.contextWindow;
		return this.session.getContextUsage?.(typeof window === "number" ? { contextWindow: window } : undefined);
	}

	#reviewOptions(usage: ReturnType<AgentSession["getContextUsage"]>) {
		const disabled = usage !== undefined && usage.percent > 95;
		return [
			{ kind: "execute", label: runtimeText("批准并执行", "Approve and execute") },
			{ kind: "compact", label: runtimeText("批准并压缩上下文", "Approve and compact context") },
			{
				kind: "keep",
				label: runtimeText("批准并保留上下文", "Approve and keep context"),
				disabled,
				description: disabled
					? runtimeText("目标模型的上下文已超过 95%", "The execution model's context is over 95% full")
					: undefined,
			},
			{ kind: "refine", label: runtimeText("修改计划", "Refine plan") },
			{ kind: "save", label: runtimeText("保存计划", "Save plan") },
		] as const;
	}

	async #saveReview(review: NativeReviewRecord, markdown: string): Promise<{ saved: true }> {
		const plan = this.#pendingPlan;
		if (!plan || review.claimed) throw new StudioModeError("COMMAND_BLOCKED", "There is no editable plan review");
		review.claimed = true;
		try {
			const cwd = this.session.sessionManager.getCwd();
			const filename = plan.planFilePath.startsWith("local://")
				? resolvePlanFilePath(plan.planFilePath, {
						cwd,
						localProtocolOptions: sessionLocalProtocolOptions(this.session.sessionManager),
					})
				: (await resolveStudioPlanSavePath(plan.planFilePath, cwd)).absolutePath;
			await mkdir(dirname(filename), { recursive: true });
			await writeFileAtomically(filename, markdown);
			if (this.#review === review) {
				plan.body = markdown;
				review.request.planContent = markdown;
				delete review.bodyRef;
				this.#notify();
			}
			return { saved: true };
		} finally {
			review.claimed = false;
		}
	}

	#bindReviewActions(): void {
		this.#releaseReviewActions?.();
		this.#releaseReviewActions = this.session.extensionRunner?.bindPlanReviewActions({
			getPendingPlanReview: () =>
				this.#review && !this.#review.claimed && this.#review.request.sessionId === this.session.sessionId
					? structuredClone(this.#review.request)
					: undefined,
			openPlanReview: async () => {
				if (this.session.isStreaming || this.session.isCompacting || !this.session.getPlanModeState()?.enabled)
					return false;
				if (!this.#review || !this.#pendingPlan) await this.openPlanReview();
				return true;
			},
			resolvePlanReview: (id, choice, input) => {
				const review = this.#review;
				if (
					!review ||
					review.request.reviewId !== id ||
					review.claimed ||
					review.request.sessionId !== this.session.sessionId ||
					this.session.isStreaming ||
					this.session.isCompacting
				)
					return false;
				if (choice === "refine" && !input?.feedback?.trim()) return false;
				if (
					input?.role &&
					(!["execute", "compact", "keep"].includes(choice) ||
						!this.#reviewTiers().some(entry => entry.role === input.role))
				)
					return false;
				review.claimed = true;
				void review.emitted
					.then(async () => {
						if (this.#review !== review) return;
						if (choice === "save") {
							review.claimed = false;
							await this.#saveReview(review, this.#pendingPlan?.body ?? "");
						} else await this.#runReview(review, choice, input?.feedback, input?.role, "extension");
					})
					.catch(error => {
						if (this.#review === review) review.claimed = false;
						this.session.emitNotice(
							"error",
							error instanceof Error ? error.message : String(error),
							"plan-review",
						);
					});
				return true;
			},
		});
	}
	#announceReview(): void {
		const review = this.#review;
		if (!review || review.announced || this.session.isStreaming || this.session.isCompacting) return;
		review.announced = true;
		const done = Promise.withResolvers<void>();
		review.emitted = done.promise;
		void Promise.resolve(this.session.extensionRunner?.emit(structuredClone(review.request)))
			.catch(error => logger.warn("Plan review extension event failed", { error: String(error) }))
			.finally(() => done.resolve());
	}
	#finishReview(review: NativeReviewRecord, choice: PlanReviewChoice | undefined, by: "local" | "extension"): void {
		if (this.#review !== review) return;
		this.#review = undefined;
		void review.emitted
			.then(() =>
				this.session.extensionRunner?.emit({
					type: "plan_review_resolved",
					reviewId: review.request.reviewId,
					sessionId: review.request.sessionId,
					choice,
					by,
				}),
			)
			.catch(error => logger.warn("Plan review resolution event failed", { error: String(error) }));
	}
	async respondPlanReview(decision: StudioPlanReviewDecision, feedback?: string, role?: string): Promise<unknown> {
		const review = this.#review;
		if (!review) return this.#respondPlanReview(decision, feedback);
		if (review.claimed || review.request.sessionId !== this.session.sessionId)
			throw new StudioModeError("COMMAND_BLOCKED", "Plan review is already being resolved");
		review.claimed = true;
		return this.#runReview(review, decision, feedback, role, "local");
	}
	async #runReview(
		review: NativeReviewRecord,
		decision: StudioPlanReviewDecision,
		feedback: string | undefined,
		role: string | undefined,
		by: "local" | "extension",
	): Promise<unknown> {
		const previous = this.#planPreviousModelState;
		try {
			if (role !== undefined) {
				if (!["execute", "compact", "keep", "approve"].includes(decision))
					throw new StudioModeError("INVALID_ARGUMENT", "Execution tier requires approval");
				const entry = this.#reviewTiers().find(entry => entry.role === role);
				if (!entry) throw new StudioModeError("COMMAND_BLOCKED", "Execution tier is no longer available");
				this.#planPreviousModelState = {
					model: entry.model,
					...(entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
				};
			}
			if (
				(decision === "keep" || decision === "approve") &&
				this.#reviewOptions(this.#executionContext(role)).some(option => option.kind === "keep" && option.disabled)
			)
				throw new StudioModeError(
					"COMMAND_BLOCKED",
					runtimeText("目标模型的上下文已满，请先压缩", "Compact the context before approving with this model"),
				);
			const result = await this.#respondPlanReview(decision, feedback);
			this.#finishReview(
				review,
				decision === "dismiss" ? undefined : decision === "approve" ? "keep" : decision,
				by,
			);
			return result;
		} catch (error) {
			if (this.#review === review) review.claimed = false;
			if (this.#pendingPlan) this.#planPreviousModelState = previous;
			throw error;
		}
	}

	#assertAgentMode(): void {
		if (this.session.isChatMode) {
			throw new StudioModeError(
				"COMMAND_BLOCKED",
				runtimeText(
					"纯对话不支持 Plan、Goal、Vibe 或 Precise 模式。",
					"Plan, Goal, Vibe and Precise modes are unavailable in Chat.",
				),
			);
		}
	}

	/** Resolve the frozen selection at the user-turn boundary, never on menu interaction. */
	async prepareTurn(
		mode: "plan" | "goal" | "vibe" | "precise" | undefined,
		text: string,
		applyModel: (configured?: string) => Promise<void>,
		{ manual, setGoal }: { manual?: boolean; setGoal?: boolean } = {},
	) {
		const active = this.#committedKind();
		if (mode && (mode !== active || setGoal)) this.#assertNoOtherMode(mode);
		const goal = setGoal ? this.session.getGoalModeState() : undefined;
		if (goal && !goal.enabled && goal.goal.status !== "complete")
			throw new StudioModeError(
				"COMMAND_BLOCKED",
				runtimeText("目标已暂停，请先恢复或放弃原目标。", "Resume or drop the paused goal first."),
			);
		const previous = this.session.model;
		const thinkingLevel = this.session.configuredThinkingLevel();
		// A cold Composer may send before the model catalog arrives. Read only an explicit role.
		const role = mode ?? active;
		const configured = !manual && role === "plan" ? cfgModelRoles.get(this.session.settings).plan?.trim() : undefined;
		await applyModel(configured || undefined);
		this.#turnOwnsModel = true;
		this.#clearPendingModelSwitch();
		if (mode === "plan" && active !== "plan") {
			await this.enterPlan(undefined, true);
			if (!manual && previous) this.#planPreviousModelState = { model: previous, thinkingLevel };
		} else if (mode === "goal" && (active !== "goal" || goal?.goal.status === "complete"))
			await this.createGoal(text);
		else if (mode === "goal" && setGoal) await this.replaceGoal(text);
		else if (mode === "vibe" && active !== "vibe") await this.enterVibe();
		else if (mode === "precise" && active !== "precise") await this.setPrecise(true);
		if (manual && this.session.getPlanModeState()?.enabled) this.#planPreviousModelState = undefined;
	}

	async enterPlan(initialPrompt?: string, turnOwnsModel = false): Promise<StudioModeState> {
		this.#assertAgentMode();
		if (!cfgPlanEnabled.get(this.session.settings)) {
			throw new StudioModeError("COMMAND_BLOCKED", "Plan mode is disabled in settings");
		}
		if (this.#shouldDefer()) {
			return this.#queuePending(initialPrompt === undefined ? { kind: "plan" } : { kind: "plan", initialPrompt });
		}
		this.#pendingSession = undefined;
		this.#assertNoOtherMode("plan");
		if (this.session.getPlanModeState()?.enabled) {
			throw new StudioModeError("COMMAND_BLOCKED", "Plan mode is already active");
		}
		const previousTools = this.session.getEnabledToolNames();
		const previousModel = this.session.model;
		this.#planPreviousModelState = previousModel
			? { model: previousModel, thinkingLevel: this.session.configuredThinkingLevel() }
			: undefined;
		const tools = [...previousTools];
		if (this.session.hasBuiltInTool("write") && !tools.includes("write")) tools.push("write");
		const planFilePath = this.session.getPlanReferencePath() || DEFAULT_PLAN_FILE;
		await this.session.setActiveToolsByName(tools);
		this.#planPreviousTools = previousTools;
		this.#proposal = undefined;
		this.session.setPlanModeState({ enabled: true, planFilePath, workflow: "parallel" });
		this.session.setPlanProposalHandler(async title => {
			const result = await this.session.preparePlanForReview(title);
			if (result.details !== undefined) {
				this.#armPendingPlan(result.details);
				this.#planReviewAbortPending = true;
			}
			return result;
		});
		this.#turnOwnsModel = turnOwnsModel;
		if (!turnOwnsModel) await this.#applyPlanModel();
		this.session.sessionManager.appendModeChange("plan", { planFilePath });
		if (this.session.isStreaming) await this.session.sendPlanModeContext({ deliverAs: "steer" });
		this.#notify();
		if (initialPrompt !== undefined) await this.#submit(initialPrompt);
		return this.state();
	}

	async exitPlan(
		discardDraft = false,
		options?: { deferModelRestore?: boolean; claimedReviewId?: string; approvedPlanFilePath?: string },
	): Promise<StudioModeState> {
		if (this.#review?.claimed && options?.claimedReviewId !== this.#review.request.reviewId)
			throw new StudioModeError("COMMAND_BLOCKED", "Plan review is being resolved");
		if (this.#shouldDefer()) {
			if (this.#pendingSession?.kind === "plan") return this.#queuePending(undefined);
			if (this.#committedKind() === "plan") return this.#queuePending({ kind: "normal" });
			return this.state();
		}
		this.#pendingSession = undefined;
		const current = this.session.getPlanModeState();
		if (!current) return this.state();
		if (!discardDraft && current.enabled) {
			throw new StudioModeError("INTERACTION_REQUIRED", "Confirm discarding the active plan draft");
		}
		const previousModel = this.#planPreviousModelState;
		const planTools = this.session.getEnabledToolNames();
		const planModel = this.session.model
			? { model: this.session.model, thinkingLevel: this.session.configuredThinkingLevel() }
			: undefined;
		this.#clearPendingModelSwitch();
		this.session.setPlanModeState(undefined);
		try {
			if (this.#planPreviousTools !== undefined) await this.session.setActiveToolsByName(this.#planPreviousTools);
			if (previousModel !== undefined && options?.deferModelRestore !== true) {
				await this.#restorePreviousModel(previousModel);
			}
		} catch (error) {
			this.#clearPendingModelSwitch();
			this.session.setPlanModeState(current);
			try {
				await this.session.setActiveToolsByName(planTools);
				if (planModel !== undefined) await this.#restorePreviousModel(planModel);
			} catch (rollbackError) {
				logger.warn("Failed to roll back Plan mode exit", { error: String(rollbackError) });
			}
			throw new StudioModeError(
				"COMMAND_BLOCKED",
				`Failed to exit Plan mode: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		this.session.setPlanProposalHandler(null);
		this.#planPreviousTools = undefined;
		if (options?.deferModelRestore !== true) this.#planPreviousModelState = undefined;
		this.#proposal = undefined;
		this.#planReviewAbortPending = false;
		if (this.#review && options?.claimedReviewId === undefined) {
			this.#finishReview(this.#review, undefined, "local");
		}
		this.session.sessionManager.appendModeChange(
			"none",
			options?.approvedPlanFilePath ? { approvedPlanFilePath: options.approvedPlanFilePath } : undefined,
		);
		this.#notify();
		return this.state();
	}

	async openPlanReview(): Promise<{ planFilePath: string; title: string; planExists: boolean }> {
		if (this.#review?.claimed) throw new StudioModeError("COMMAND_BLOCKED", "Plan review is being resolved");
		if (!this.session.getPlanModeState()?.enabled) {
			throw new StudioModeError("COMMAND_BLOCKED", "Plan mode is not active");
		}
		const previous = this.#proposal;
		const sessionId = this.session.sessionId;
		let details: PlanApprovalDetails | undefined;
		if (previous?.hidden && previous.sessionId === sessionId) {
			const { title, planFilePath } = previous;
			const planContent = await readPlanFile(planFilePath, {
				cwd: this.session.sessionManager.getCwd(),
				localProtocolOptions: sessionLocalProtocolOptions(this.session.sessionManager),
			});
			if (planContent !== null) details = { title, planFilePath, planContent, planExists: true };
		} else {
			details = (await this.session.preparePlanForReview("")).details;
		}
		if (
			previous !== this.#proposal ||
			sessionId !== this.session.sessionId ||
			!this.session.getPlanModeState()?.enabled
		) {
			throw new StudioModeError("COMMAND_BLOCKED", "Plan review changed while opening");
		}
		if (details === undefined) throw new StudioModeError("COMMAND_BLOCKED", "Plan review details are unavailable");
		this.#armPendingPlan(details);
		return { planFilePath: details.planFilePath, title: details.title, planExists: details.planExists };
	}

	async savePlanAndQuit(rawPath: string, alreadyClaimed = false) {
		const review = this.#review;
		if (review?.claimed && !alreadyClaimed)
			throw new StudioModeError("COMMAND_BLOCKED", "Plan review is already being resolved");
		if (review) review.claimed = true;
		try {
			return await this.#savePlanAndQuit(rawPath, alreadyClaimed);
		} catch (error) {
			if (review && this.#review === review) review.claimed = false;
			throw error;
		}
	}
	async #savePlanAndQuit(
		rawPath: string,
		alreadyClaimed = false,
	): Promise<{
		saved: true;
		path: string;
		exitedPlan: true;
		newSession: "started" | "cancelled" | "failed";
		sessionId?: string;
	}> {
		const review = this.#review;
		const pending = this.#pendingPlan;
		if (!pending) throw new StudioModeError("COMMAND_BLOCKED", "No plan review is open");
		if (this.session.isStreaming || this.session.isCompacting) {
			throw new StudioModeError("COMMAND_BLOCKED", "Cannot save a plan while the Runtime is busy");
		}
		const { absolutePath, relativePath } = await resolveStudioPlanSavePath(
			rawPath,
			this.session.sessionManager.getCwd(),
		);
		try {
			await writePlanFileSafely(absolutePath, pending.body);
		} catch (error) {
			throw new StudioModeError(
				"COMMAND_BLOCKED",
				`Failed to save the plan: ${error instanceof Error ? error.message : "unknown error"}`,
			);
		}
		if (review && review.request.sessionId !== this.session.sessionId)
			throw new StudioModeError("COMMAND_BLOCKED", "Session changed after saving the plan");
		await this.exitPlan(true, { claimedReviewId: review?.request.reviewId });
		if (review) this.#finishReview(review, "save", alreadyClaimed ? "extension" : "local");
		let started: boolean;
		try {
			started = await this.session.newSession();
		} catch {
			// The file write and Plan exit are already committed. Do not pretend the
			// operation failed atomically or retry it; report the partial outcome.
			return { saved: true, path: relativePath, exitedPlan: true, newSession: "failed" };
		}
		if (!started) return { saved: true, path: relativePath, exitedPlan: true, newSession: "cancelled" };
		return {
			saved: true,
			path: relativePath,
			exitedPlan: true,
			newSession: "started",
			sessionId: this.session.sessionManager.getSessionId(),
		};
	}

	async #respondPlanReview(decision: StudioPlanReviewDecision, feedback?: string): Promise<unknown> {
		const pending = this.#pendingPlan;
		if (!pending) throw new StudioModeError("COMMAND_BLOCKED", "No plan review is open");
		if (decision === "dismiss") {
			const { sessionId, planFilePath, title } = pending;
			this.#proposal = { hidden: true, sessionId, planFilePath, title };
			this.#planReviewAbortPending = false;
			this.#notify();
			return { decision };
		}
		if (decision === "refine") {
			const normalized = feedback?.trim();
			// With no inline annotations the user will write feedback in the composer.
			this.#proposal = undefined;
			this.#planReviewAbortPending = false;
			this.#notify();
			if (normalized) await this.#submit(normalized);
			return { decision };
		}
		if (this.session.isStreaming || this.session.isCompacting) {
			throw new StudioModeError("COMMAND_BLOCKED", "Cannot approve a plan while the Runtime is busy");
		}
		const approval: PlanApprovalKind = decision === "execute" || decision === "compact" ? decision : "keep";
		const compactBeforeExecute = approval === "compact";
		const preserveContext = approval !== "execute";
		let compactOutcome: PlanCompactionOutcome | undefined;
		if (compactBeforeExecute) this.session.markPlanInternalAbortPending();
		try {
			await this.exitPlan(true, {
				deferModelRestore: compactBeforeExecute,
				claimedReviewId: this.#review?.request.reviewId,
				approvedPlanFilePath: pending.planFilePath,
			});
			this.session.setPlanReferencePath(pending.planFilePath);
			await this.#ensureReadTool();
			if (!preserveContext) {
				const reset = await this.session.resetSessionContext();
				if (reset === undefined) {
					throw new StudioModeError("COMMAND_BLOCKED", "Cannot clear context while the session is busy");
				}
			} else if (compactBeforeExecute) {
				compactOutcome = await this.#compactForPlanApproval(pending.planFilePath);
			}
		} finally {
			this.session.clearPlanInternalAbortPending();
		}
		if (compactBeforeExecute) await this.#restoreDeferredPlanModel();
		if (compactOutcome === "cancelled") {
			return { decision: approval, dispatched: false, reason: "compaction_cancelled" };
		}
		this.session.markPlanReferenceSent();
		try {
			const saved = await autosaveApprovedPlan({
				settings: this.session.settings,
				cwd: this.session.sessionManager.getCwd(),
				title: pending.title,
				planContent: pending.body,
			});
			if (saved)
				this.session.emitNotice(
					"info",
					"Plan saved: " + formatPathRelativeToCwd(saved, this.session.sessionManager.getCwd()),
					"plan-autosave",
				);
		} catch (error) {
			logger.warn("Failed to autosave approved plan", { error: String(error) });
			this.session.emitNotice("warning", "Plan autosave failed; execution can continue", "plan-autosave");
		}
		const executionPrompt = prompt.render(planModeApprovedPrompt, {
			planFilePath: pending.planFilePath,
			planContent: pending.body,
			contextPreserved: preserveContext,
		});
		await this.#submit(executionPrompt, true);
		return {
			decision: approval,
			planFilePath: pending.planFilePath,
			title: pending.title,
			dispatched: true,
		};
	}

	async createGoal(objective: string, tokenBudget?: number): Promise<StudioModeState> {
		this.#assertAgentMode();
		if (this.#shouldDefer()) {
			return this.#queuePending(
				tokenBudget === undefined ? { kind: "goal", objective } : { kind: "goal", objective, tokenBudget },
			);
		}
		this.#pendingSession = undefined;
		this.#assertNoOtherMode("goal");
		this.#goalPreviousTools = this.session.getEnabledToolNames().filter(name => name !== "goal");
		await this.session.setActiveToolsByName([...new Set([...this.#goalPreviousTools, "goal"])]);
		await this.session.goalRuntime.createGoal({ objective, tokenBudget });
		this.#notify();
		return this.state();
	}

	async replaceGoal(objective: string, tokenBudget?: number): Promise<StudioModeState> {
		this.#assertAgentMode();
		await this.session.goalRuntime.replaceGoal({ objective, tokenBudget });
		this.#notify();
		return this.state();
	}

	async setGoalBudget(tokenBudget?: number): Promise<StudioModeState> {
		this.#assertAgentMode();
		await this.session.goalRuntime.onBudgetMutated(tokenBudget);
		this.#notify();
		return this.state();
	}

	async pauseGoal(): Promise<StudioModeState> {
		await this.session.goalRuntime.pauseGoal();
		await this.#restoreGoalTools();
		this.#notify();
		return this.state();
	}

	async resumeGoal(): Promise<StudioModeState> {
		this.#assertAgentMode();
		this.#assertNoOtherMode("goal");
		this.#goalPreviousTools = this.session.getEnabledToolNames().filter(name => name !== "goal");
		await this.session.setActiveToolsByName([...new Set([...this.#goalPreviousTools, "goal"])]);
		await this.session.goalRuntime.resumeGoal();
		this.#notify();
		return this.state();
	}

	async dropGoal(): Promise<StudioModeState> {
		if (this.#shouldDefer()) {
			if (this.#pendingSession?.kind === "goal") return this.#queuePending(undefined);
			if (this.#committedKind() === "goal") return this.#queuePending({ kind: "normal" });
			return this.state();
		}
		this.#pendingSession = undefined;
		await this.session.goalRuntime.dropGoal();
		await this.#restoreGoalTools();
		this.#notify();
		return this.state();
	}

	async startGuidedGoal(initial?: string): Promise<{ started: true }> {
		this.#assertAgentMode();
		this.#assertNoOtherMode("goal");
		const enabled = this.session.getEnabledToolNames();
		this.#goalPreviousTools = enabled.filter(name => name !== "goal");
		if (!enabled.includes("goal")) await this.session.setActiveToolsByName([...enabled, "goal"]);
		await this.#submit(prompt.render(guidedGoalInterviewPrompt, { initial: initial?.trim() || undefined }), true);
		return { started: true };
	}

	/** OMP owns the judgment and correction loop. Studio only changes the session mode. */
	async setPrecise(enabled: boolean, initialPrompt?: string): Promise<StudioModeState> {
		this.#assertAgentMode();
		if (enabled) this.#assertNoOtherMode("precise");
		const active = this.session.getPreciseModeState()?.enabled === true;
		if (this.#shouldDefer()) {
			if (enabled) return this.#queuePending({ kind: "precise", initialPrompt });
			if (this.#pendingSession?.kind === "precise") return this.#queuePending(undefined);
			return active ? this.#queuePending({ kind: "normal" }) : this.state();
		}
		this.#pendingSession = undefined;
		if (active !== enabled) {
			this.session.sessionManager.appendModeChange(enabled ? "precise" : "none");
			this.session.setPreciseModeState(enabled ? { enabled: true } : undefined);
			this.#notify();
		}
		if (enabled && initialPrompt !== undefined) await this.#submit(initialPrompt);
		return this.state();
	}

	async enterVibe(initialPrompt?: string): Promise<StudioModeState> {
		this.#assertAgentMode();
		if (this.#vibeEntering) throw new StudioModeError("COMMAND_BLOCKED", "Vibe mode is still activating");
		if (this.#shouldDefer()) {
			return this.#queuePending(initialPrompt === undefined ? { kind: "vibe" } : { kind: "vibe", initialPrompt });
		}
		this.#pendingSession = undefined;
		this.#assertNoOtherMode("vibe");
		if (this.session.getVibeModeState()?.enabled) {
			throw new StudioModeError("COMMAND_BLOCKED", "Vibe mode is already active");
		}
		const parent = this.#vibeParent();
		const registry = VibeSessionRegistry.global();
		const scope = registry.ownerScope(parent);
		registry.activateScope(scope);
		const previousTools = this.session.getEnabledToolNames();
		const baseTools = ["read"];
		if (this.session.hasBuiltInTool("todo")) baseTools.push("todo");
		this.#vibeEntering = true;
		try {
			await this.session.activateVibeTools(baseTools);
		} finally {
			this.#vibeEntering = false;
		}
		this.#vibePreviousTools = previousTools;
		this.#vibeOwnerScope = scope;
		this.session.setVibeModeState({ enabled: true });
		this.session.sessionManager.appendModeChange("vibe");
		if (this.session.isStreaming) await this.session.sendVibeModeContext({ deliverAs: "steer" });
		this.#notify();
		if (initialPrompt !== undefined) await this.#submit(initialPrompt);
		return this.state();
	}

	#vibeEntering = false;

	get vibeTransitionPending(): boolean {
		return this.#vibeEntering || this.#pendingSession?.kind === "vibe";
	}

	async exitVibe(): Promise<{ killed: number; state: StudioModeState }> {
		if (this.#shouldDefer()) {
			if (this.#pendingSession?.kind === "vibe") {
				return { killed: 0, state: this.#queuePending(undefined) };
			}
			if (this.#committedKind() === "vibe") {
				return { killed: 0, state: this.#queuePending({ kind: "normal" }) };
			}
			return { killed: 0, state: this.state() };
		}
		this.#pendingSession = undefined;
		if (!this.session.getVibeModeState()?.enabled) return { killed: 0, state: this.state() };
		const parent = this.#vibeParent();
		const killed = await VibeSessionRegistry.global().killAll(parent, this.#vibeOwnerScope);
		await this.session.deactivateVibeTools(this.#vibePreviousTools ?? []);
		this.session.setVibeModeState(undefined);
		this.session.sessionManager.appendModeChange("none");
		this.#vibePreviousTools = undefined;
		this.#vibeOwnerScope = undefined;
		this.#notify();
		return { killed, state: this.state() };
	}

	/**
	 * Apply a deferred session mode switch. Safe to call when idle or just
	 * before the next user steer/follow-up; no-ops when nothing is queued.
	 */
	async applyPending(): Promise<void> {
		const pending = this.#pendingSession;
		if (pending === undefined) return;
		this.#pendingSession = undefined;
		try {
			await this.#commitPending(pending);
		} catch (error) {
			this.#pendingSession = pending;
			throw error;
		}
	}

	dispose(): void {
		if (this.#review) this.#finishReview(this.#review, undefined, "local");
		this.#releaseReviewActions?.();
		this.#pendingSession = undefined;
		this.#clearPendingModelSwitch();
		this.#unsubscribeSession();
		this.#unsubscribeModelRoles();
		this.#listeners.clear();
	}

	#committedState(): StudioModeState {
		const plan = this.session.getPlanModeState();
		const goal = this.session.getGoalModeState();
		const vibe = this.session.getVibeModeState();
		const proposal = this.#proposal?.sessionId === this.session.sessionId ? this.#proposal : undefined;
		return {
			...(plan === undefined
				? {}
				: {
						plan: {
							status: this.#pendingPlan
								? ("review" as const)
								: plan.enabled
									? ("active" as const)
									: ("paused" as const),
							planFilePath: proposal?.planFilePath ?? plan.planFilePath,
							...(proposal?.title ? { title: proposal.title } : {}),
							...(proposal?.hidden
								? { reviewHidden: true as const }
								: proposal?.body
									? { body: proposal.body }
									: {}),
						},
					}),
			...(goal === undefined
				? {}
				: {
						goal: {
							status:
								goal.goal.status === "complete"
									? ("complete" as const)
									: goal.enabled
										? ("active" as const)
										: ("paused" as const),
							objective: goal.goal.objective,
							tokenBudget: goal.goal.tokenBudget,
							tokensUsed: goal.goal.tokensUsed,
						},
					}),
			...(this.session.getPreciseModeState()?.enabled && { precise: { enabled: true } }),
			...(vibe === undefined
				? {}
				: {
						vibe: {
							enabled: vibe.enabled,
							workerAgentIds:
								vibe.enabled && this.session.studioToolSession
									? VibeSessionRegistry.global()
											.screens(this.session.studioToolSession)
											.filter(worker => worker.state !== "dead")
											.map(worker => worker.id)
									: [],
						},
					}),
		};
	}

	#projectPending(committed: StudioModeState): StudioModeState {
		const pending = this.#pendingSession;
		if (pending === undefined) return committed;
		if (pending.kind === "normal") return {};
		if (pending.kind === "plan") {
			return {
				plan: {
					status: "active",
					planFilePath: committed.plan?.planFilePath ?? DEFAULT_PLAN_FILE,
				},
			};
		}
		if (pending.kind === "precise") return { precise: { enabled: true } };
		if (pending.kind === "vibe") {
			return {
				vibe: {
					enabled: true,
					workerAgentIds: committed.vibe?.workerAgentIds ?? [],
				},
			};
		}
		return {
			goal: {
				status: "active",
				objective: pending.objective,
				...(pending.tokenBudget === undefined ? {} : { tokenBudget: pending.tokenBudget }),
				...(committed.goal?.tokensUsed === undefined ? {} : { tokensUsed: committed.goal.tokensUsed }),
			},
		};
	}

	#committedKind(): "normal" | "plan" | "goal" | "vibe" | "precise" {
		if (this.session.getGoalModeState() !== undefined) return "goal";
		if (this.session.getPlanModeState() !== undefined) return "plan";
		if (this.session.getVibeModeState()?.enabled) return "vibe";
		if (this.session.getPreciseModeState()?.enabled) return "precise";
		return "normal";
	}

	#shouldDefer(): boolean {
		return !this.#committing && (this.session.isStreaming || this.session.isCompacting);
	}

	#queuePending(pending: PendingSessionMode | undefined): StudioModeState {
		this.#pendingSession = pending;
		this.#notify();
		return this.state();
	}

	async #commitPending(pending: PendingSessionMode): Promise<void> {
		this.#committing = true;
		try {
			const committed = this.#committedKind();
			if (committed === pending.kind) return;
			if (committed === "plan") await this.exitPlan(true);
			else if (committed === "vibe") await this.exitVibe();
			else if (committed === "precise") await this.setPrecise(false);
			else if (committed === "goal") await this.dropGoal();
			if (pending.kind === "normal") return;
			if (pending.kind === "plan") {
				await (pending.initialPrompt === undefined ? this.enterPlan() : this.enterPlan(pending.initialPrompt));
			} else if (pending.kind === "precise") {
				await this.setPrecise(true, pending.initialPrompt);
			} else if (pending.kind === "vibe") {
				await (pending.initialPrompt === undefined ? this.enterVibe() : this.enterVibe(pending.initialPrompt));
			} else if (pending.tokenBudget === undefined) {
				await this.createGoal(pending.objective);
			} else {
				await this.createGoal(pending.objective, pending.tokenBudget);
			}
		} finally {
			this.#committing = false;
		}
	}

	async #applyPlanModel(): Promise<void> {
		const resolved = this.session.resolveRoleModelWithThinking("plan");
		if (!resolved.model) {
			this.#clearPendingModelSwitch();
			return;
		}
		const transition = resolvePlanModelTransition(this.session.model, resolved, this.session.isStreaming);
		switch (transition.kind) {
			case "none":
				return;
			case "thinking":
				this.session.setThinkingLevel(transition.thinkingLevel);
				return;
			case "apply":
				if (transition.deferred) {
					this.#pendingModelSwitch = { model: transition.model, thinkingLevel: transition.thinkingLevel };
					return;
				}
				try {
					await this.session.setModelTemporary(transition.model, transition.thinkingLevel, { ephemeral: true });
				} catch (error) {
					logger.warn("Failed to switch to the Plan role model", { error: String(error) });
				}
		}
	}

	async #restorePreviousModel(previous: { model: Model; thinkingLevel?: ConfiguredThinkingLevel }): Promise<void> {
		if (modelsAreEqual(this.session.model, previous.model)) {
			this.session.setThinkingLevel(previous.thinkingLevel);
			return;
		}
		if (this.session.isStreaming) {
			this.#pendingModelSwitch = { model: previous.model, thinkingLevel: previous.thinkingLevel };
			return;
		}
		await this.session.setModelTemporary(previous.model, previous.thinkingLevel, { ephemeral: true });
	}

	#clearPendingModelSwitch(): void {
		this.#pendingModelSwitch = undefined;
	}

	async flushPendingModelSwitch(): Promise<void> {
		const pending = this.#pendingModelSwitch;
		if (pending === undefined || this.session.isStreaming) return;
		this.#pendingModelSwitch = undefined;
		try {
			await this.session.setModelTemporary(pending.model, pending.thinkingLevel, { ephemeral: true });
		} catch (error) {
			logger.warn("Failed to apply a deferred Plan model transition", { error: String(error) });
		}
	}

	async #restoreGoalTools(): Promise<void> {
		if (this.#goalPreviousTools !== undefined) await this.session.setActiveToolsByName(this.#goalPreviousTools);
		this.#goalPreviousTools = undefined;
	}

	#assertNoOtherMode(target: "plan" | "goal" | "vibe" | "precise"): void {
		if (target === "goal" && !cfgGoalEnabled.get(this.session.settings)) {
			throw new StudioModeError("COMMAND_BLOCKED", "Goal mode is disabled in settings");
		}
		if (target !== "plan" && this.session.getPlanModeState() !== undefined) {
			throw new StudioModeError("MODE_CONFLICT", "Exit plan mode first");
		}
		if (target !== "goal" && this.session.getGoalModeState() !== undefined) {
			throw new StudioModeError("MODE_CONFLICT", "Exit goal mode first");
		}
		if (target !== "precise" && this.session.getPreciseModeState()?.enabled) {
			throw new StudioModeError("MODE_CONFLICT", runtimeText("请先退出精确模式。", "Exit Precise mode first."));
		}
		if (target !== "vibe" && this.session.getVibeModeState()?.enabled) {
			throw new StudioModeError("MODE_CONFLICT", "Exit vibe mode first");
		}
	}

	async #submit(text: string, synthetic = false): Promise<void> {
		const normalized = text.trim();
		if (!normalized) throw new StudioModeError("INVALID_ARGUMENT", "Prompt must not be empty");
		if (this.session.isStreaming) {
			await this.session.followUp(normalized, undefined, { synthetic });
			return;
		}
		try {
			await this.session.prompt(normalized, { synthetic });
		} catch (error) {
			if (!(error instanceof AgentBusyError)) throw error;
			await this.session.followUp(normalized, undefined, { synthetic });
		}
	}

	async #ensureReadTool(): Promise<void> {
		const tools = this.session.getEnabledToolNames();
		if (tools.includes("read") || !this.session.hasBuiltInTool("read")) return;
		await this.session.setActiveToolsByName([...tools, "read"]);
	}

	async #compactForPlanApproval(planFilePath: string): Promise<PlanCompactionOutcome> {
		const internalGuidance = prompt.render(planModeCompactInstructionsPrompt, { planFilePath });
		try {
			await this.session.compact(undefined, { internalGuidance });
			return "ok";
		} catch (error) {
			if (error instanceof CompactionCancelledError) return "cancelled";
			logger.warn("Plan approval compaction failed; executing best-effort", { error: String(error) });
			return "failed";
		}
	}

	async #restoreDeferredPlanModel(): Promise<void> {
		const previous = this.#planPreviousModelState;
		this.#planPreviousModelState = undefined;
		if (previous === undefined) return;
		try {
			await this.#restorePreviousModel(previous);
		} catch (error) {
			logger.warn("Failed to restore the execution model after Plan compaction", { error: String(error) });
		}
	}

	#vibeParent(): VibeParentSession {
		return {
			getAgentId: () => this.session.getAgentId() ?? null,
			getSessionId: () => this.session.sessionManager.getSessionId(),
			getSessionFile: () => this.session.sessionManager.getSessionFile() ?? null,
			sessionManager: this.session.sessionManager,
			asyncJobManager: this.session.asyncJobManager,
			settings: this.session.settings,
		};
	}

	#armPendingPlan(details: PlanApprovalDetails): void {
		this.#proposal = {
			sessionId: this.session.sessionId,
			planFilePath: details.planFilePath,
			title: details.title,
			body: details.planContent ?? "",
		};
		if (this.#review) this.#finishReview(this.#review, undefined, "local");
		const tiers = this.#reviewTiers()
			.slice(0, 32)
			.map(entry => ({
				role: entry.role,
				provider: entry.model.provider,
				model: entry.model.id,
				...(entry.explicitThinkingLevel && entry.thinkingLevel ? { thinkingLevel: entry.thinkingLevel } : {}),
			}));
		this.#review = {
			claimed: false,
			announced: false,
			emitted: Promise.resolve(),
			request: {
				type: "plan_review_requested",
				reviewId: crypto.randomUUID(),
				sessionId: this.session.sessionId,
				title: details.title,
				planFilePath: details.planFilePath,
				planContent: details.planContent ?? "",
				options: this.#reviewOptions(
					this.#executionContext(tiers.length > 1 ? tiers.find(tier => tier.role === "default")?.role : undefined),
				).map(option => ({
					id: option.kind as PlanReviewChoice,
					label: option.label,
					disabled: "disabled" in option && option.disabled,
				})),
				...(tiers.length > 1 ? { tiers } : {}),
			},
		};
		this.#announceReview();
		this.#notify();
	}

	async #abortPlanReviewTurn(): Promise<void> {
		this.session.markPlanInternalAbortPending();
		try {
			await this.session.abort();
		} finally {
			this.session.clearPlanInternalAbortPending();
			this.#announceReview();
		}
	}

	#notify(): void {
		const state = this.state();
		for (const listener of this.#listeners) listener(structuredClone(state));
	}
}
