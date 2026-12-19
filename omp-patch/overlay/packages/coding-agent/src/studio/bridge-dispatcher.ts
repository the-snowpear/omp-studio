import { changedSessionBranch } from "./generated/contracts/transcript-projection";
import { preparePromptAudio } from "./services/prompt-audio";
import { isRuntimeViewKind, type RuntimeViewOperation } from "./runtime-views-protocol";
import {
	MODEL_SERVICES_COMMAND_KINDS,
	isModelServicesKind,
	type ModelServicesOperation,
} from "./model-services-protocol";
import { isContextViewKind, type ContextViewOperation } from "./context-view-protocol";
import {
	isWorkbenchOperationKind,
	WORKBENCH_OPERATION_KINDS,
	WORKBENCH_READ_KINDS,
	type WorkbenchOperation,
} from "./workbench-protocol";
import { isUpgradeOperationKind, UPGRADE_OPERATION_KINDS, type UpgradeOperation } from "./runtime-upgrade-protocol";
import { isEvaluationOperationKind } from "./evaluation-validation";
import type { EvaluationOperation } from "./evaluation-protocol";
import * as crypto from "node:crypto";
import type { StudioEventEnvelope, StudioProtocolError, StudioReceipt, StudioRequest } from "./bridge-protocol";
import { StudioRuntimeCommandArbiter, StudioRuntimeCommandError } from "./command-arbiter";
import { StudioRemoteInteractionPort } from "./services/interaction-port";
import { StudioPauseError } from "./services/pause-service";
import { StudioPermissionControlService } from "./services/permission-control-service";
import { captureStudioSessionInput, SessionControlService } from "./services/session-control-service";
import { parseSessionTranscriptReadBlockInput } from "./conversation-protocol";
import { StudioSessionTranscriptService } from "./services/session-transcript-service";
import { expandSkillPrompts } from "./services/skill-prompt-expansion";
import type { StudioStateProjector } from "./state-projector";
import type { UserMessageSubmission } from "@oh-my-pi/pi-ai";
import { submitOnce } from "./services/turn-submissions";
import type { StudioHostRuntime } from "./studio-host-mode";
import { StudioDomainError } from "./domain-error";
import { STUDIO_REPLY_LIMITS } from "./generated/contracts/protocol";
import { runtimeText } from "./locale";
import { isRecord } from "@oh-my-pi/pi-utils";

export type StudioBridgeSend = (
	frameId: string,
	body: StudioReceipt | ReturnType<StudioStateProjector["response"]> | StudioEventEnvelope,
) => void;

interface RememberedReceipt {
	operation: string;
	commandId?: string;
	stateVersion: number;
	receipt?: string;
}

const SESSION_CONTROL_OPERATION_KINDS = new Set<string>([
	...MODEL_SERVICES_COMMAND_KINDS,
	"runtime.shutdown",
	...WORKBENCH_OPERATION_KINDS,
	...UPGRADE_OPERATION_KINDS,
	"runtime.settings.get",
	"runtime.settings.set",
	"live.start",
	"live.stop",
	"queue.enqueue",
	"session.clearContext",
	"session.drop",
	"turn.retry",
	"core.continue",
	"session.execute",
	"turn.submit",
	"core.prompt",
	"core.steer",
	"core.followUp",
	"core.abort",
	"loop.enable",
	"loop.pause",
	"loop.disable",
	"mode.plan.enter",
	"mode.plan.exit",
	"mode.plan.review.open",
	"mode.plan.review.saveAndQuit",
	"mode.plan.review.respond",
	"mode.precise.enter",
	"mode.vibe.enter",
	"mode.precise.exit",
	"mode.vibe.exit",
	"goal.create",
	"goal.replace",
	"goal.show",
	"goal.setBudget",
	"goal.pause",
	"goal.resume",
	"goal.drop",
	"goal.guided.start",
	"btw.ask",
	"btw.abort",
	"btw.branch",
	"tan.start",
	"omfg.generate",
	"omfg.amend",
	"omfg.commit",
	"agent.list",
	"agent.get",
	"agent.spawn",
	"agent.send",
	"agent.kill",
	"agent.revive",
	"agent.release",
	"agent.transcript.read",
	"agent.subscribe",
	"job.list",
	"job.get",
	"job.cancel",
	"job.subscribe",
	"session.tree.get",
	"session.tree.navigate",
	"session.fork",
	"session.rewind.execute",
	"session.rewind.undo",
	"session.handoff",
	"session.fast.set",
	"session.prewalk.arm",
	"session.prewalk.disarm",
	"session.prewalk.restart",
	"session.model.set",
	"session.thinking.set",
	"session.taskModel.set",
	"operator.manifest.get",
	"operator.invoke",
	"permissions.mode.set",
]);

function operationSignature(request: StudioRequest): string {
	// Compare requests without pinning inline images, prompts, or credentials in the replay window.
	return crypto.createHash("sha256").update(JSON.stringify(request.operation)).digest("hex");
}

function protocolError(error: unknown): StudioProtocolError {
	if (error instanceof StudioDomainError) return error.toProtocolError();
	return { code: "INTERNAL_ERROR", message: "Runtime command failed", retryable: false };
}

/** Minimal Runtime dispatcher. It advertises and executes only truthful services. */
export class StudioBridgeDispatcher {
	readonly #arbiter: StudioRuntimeCommandArbiter;
	readonly #sessionControl: SessionControlService;
	readonly #transcript: StudioSessionTranscriptService;
	readonly #interactions: StudioRemoteInteractionPort;
	readonly #unsubscribeBtw: () => void;
	readonly #permissions: StudioPermissionControlService;
	readonly #byRequestId = new Map<string, RememberedReceipt>();
	readonly #byIdempotencyKey = new Map<string, RememberedReceipt>();
	readonly #largeReplies = new Map<RememberedReceipt, number>();
	#largeReplyBytes = 0;
	#quiescing = false;

	constructor(
		private readonly runtime: StudioHostRuntime,
		private readonly projector: StudioStateProjector,
		private readonly send: StudioBridgeSend,
	) {
		this.#arbiter = new StudioRuntimeCommandArbiter(
			() => ({
				runtimeEpoch: runtime.runtimeEpoch,
				stateVersion: projector.stateVersion,
				isStreaming: runtime.session.isStreaming,
				isCompacting: runtime.session.isCompacting,
			}),
			[
				...SESSION_CONTROL_OPERATION_KINDS,
				"runtime.pause",
				"runtime.resume",
				"browser.evaluate",
				"computer.evaluate",
				"image.read",
				"terminal.image",
				"video.metadata",
				"video.frame",
				"eval.agent.start",
				"eval.agent.status",
				"eval.agent.wait",
				"eval.agent.cancel",
				"eval.completion.start",
				"eval.completion.status",
				"eval.completion.wait",
				"eval.completion.cancel",
				"eval.workpool.status",
			],
		);
		this.#permissions = runtime.services.permissions ?? new StudioPermissionControlService(runtime.session);
		this.#sessionControl = new SessionControlService(runtime.session, {
			prepareAudio: richText => preparePromptAudio(runtime.session, richText),
			beforeQueuedUserTurn: async () => {
				await this.runtime.services.models.applyPending();
				await this.runtime.services.modes.applyPending();
				await this.#permissions.applyPending();
			},
		});
		runtime.services.workbench.secrets.bindControl(this.#sessionControl);
		this.#transcript =
			runtime.services.transcript ??
			new StudioSessionTranscriptService(() => ({
				runtimeEpoch: runtime.runtimeEpoch,
				sessionId: runtime.sessionId,
				sessionManager: runtime.sessionManager,
			}));
		this.#interactions = new StudioRemoteInteractionPort(
			this.#arbiter,
			(pending, event) => {
				this.projector.setPendingInteraction(pending);
				this.projector.emitInteractionRequired(event);
			},
			event => {
				this.projector.setPendingInteraction(undefined);
				this.projector.emitInteractionResolved(event);
			},
		);
		runtime.services.interaction.bind(this.#interactions, notice => {
			if (notice.closedPending || notice.interactionId === undefined || notice.leaseGeneration === undefined) return;
			this.projector.emitInteractionResolved({
				kind: "interaction.resolved",
				interactionId: notice.interactionId,
				commandId: notice.commandId,
				leaseGeneration: notice.leaseGeneration,
				outcome: "submitted",
				resolutionSource: "extension",
				toolCallId: notice.toolCallId,
				...(notice.parentToolCallId === undefined ? {} : { parentToolCallId: notice.parentToolCallId }),
				...(notice.toolName === undefined ? {} : { toolName: notice.toolName }),
				approved: notice.approved,
			});
		});
		this.#unsubscribeBtw = runtime.services.btw.onChange(snapshot => this.projector.emitBtwChanged(snapshot));
	}

	dispose(): void {
		this.#unsubscribeBtw();
		this.runtime.services.tree.cancelReanswer("Interaction bridge closed");
		this.runtime.services.workbench.views.cancelClose();
		this.#interactions.cancel("Interaction bridge closed");
		this.runtime.services.interaction.unbind(this.#interactions);
	}

	async dispatch(request: StudioRequest, send: StudioBridgeSend = this.send): Promise<void> {
		const operation = request.operation;
		if (
			operation.kind !== "runtime.shutdown" &&
			operation.kind !== "runtime.close.confirm" &&
			operation.kind !== "tokens.count" &&
			operation.kind !== "session.owner.update"
		) {
			try {
				await this.runtime.ensureWorkerLive?.();
			} catch (error) {
				const workerState = this.runtime.workerResidency?.() ?? "active";
				this.#reject(
					request,
					{
						code: "COMMAND_BLOCKED",
						message: error instanceof Error ? error.message : "Main Worker revival failed",
						retryable: true,
						details: { workerState, workerGeneration: this.runtime.workerGeneration?.() ?? 0 },
					},
					send,
					false,
				);
				return;
			}
		}
		if (operation.kind === "session.owner.update") {
			if (request.runtimeEpoch === this.runtime.runtimeEpoch && operation.sessionId === this.runtime.sessionId)
				this.runtime.services.idleMaintenance.update(operation.state);
			send(`owner:${request.requestId}`, {
				type: "studio.receipt",
				requestId: request.requestId,
				commandId: crypto.randomUUID(),
				runtimeEpoch: this.runtime.runtimeEpoch,
				stateVersion: this.projector.stateVersion,
				status: "completed",
				result: { updated: true },
			});
			return;
		}
		if (operation.kind === "runtime.snapshot") {
			send(`snapshot-result:${request.requestId}`, this.projector.response(request.requestId));
			return;
		}
		if (operation.kind === "diagnostics.perf.read" || isRuntimeViewKind(operation.kind)) {
			const read =
				operation.kind === "diagnostics.perf.read"
					? this.runtime.services.workbench.execute(operation)
					: operation.kind === "runtime.views.workbenchRead"
						? this.#readWorkbench(operation)
						: this.runtime.services.workbench.views.execute(operation as RuntimeViewOperation);
			void Promise.resolve(read).then(
				result => {
					send(`view:${request.requestId}`, {
						type: "studio.receipt",
						requestId: request.requestId,
						commandId: crypto.randomUUID(),
						runtimeEpoch: this.runtime.runtimeEpoch,
						stateVersion: this.projector.stateVersion,
						status: "completed",
						result,
					});
				},
				error => this.#reject(request, protocolError(error), send, false),
			);
			return;
		}
		if (isContextViewKind(operation.kind)) {
			try {
				const result = this.runtime.services.workbench.contextView.execute(operation as ContextViewOperation);
				send(`context:${request.requestId}`, {
					type: "studio.receipt",
					requestId: request.requestId,
					commandId: crypto.randomUUID(),
					runtimeEpoch: this.runtime.runtimeEpoch,
					stateVersion: this.projector.stateVersion,
					status: "completed",
					result,
				});
			} catch (error) {
				this.#reject(request, protocolError(error), send, false);
			}
			return;
		}
		if (
			operation.kind === "session.transcript.read" ||
			operation.kind === "session.transcript.readBlock" ||
			operation.kind === "agent.conversation.read"
		) {
			void this.#dispatchTranscriptRead(request, send);
			return;
		}
		if (operation.kind === "interaction.respond") {
			this.#dispatchInteractionResponse(request, send);
			return;
		}
		if (operation.kind === "tui.transfer") {
			this.#dispatchInteractionTransfer(request, send);
			return;
		}

		const replay = this.#lookupReplay(request, send);
		if (replay === null) return;
		if (replay !== undefined) {
			send(`receipt-replay:${request.requestId}`, { ...replay, requestId: request.requestId });
			return;
		}

		if (this.#quiescing && operation.kind !== "runtime.shutdown") {
			this.#reject(
				request,
				{
					code: "COMMAND_BLOCKED",
					message: "Runtime is shutting down",
					retryable: false,
				},
				send,
			);
			return;
		}

		if (
			operation.kind !== "runtime.pause" &&
			operation.kind !== "runtime.resume" &&
			!SESSION_CONTROL_OPERATION_KINDS.has(operation.kind) &&
			!isEvaluationOperationKind(operation.kind)
		) {
			this.#reject(
				request,
				{
					code: "COMMAND_UNKNOWN",
					message: "Operation is not implemented by this Runtime",
					retryable: false,
				},
				send,
			);
			return;
		}

		const commandId = crypto.randomUUID();
		let accepted = false;
		try {
			await this.#arbiter.run(request, commandId, "gui", async () => {
				const isPauseOperation = operation.kind === "runtime.pause" || operation.kind === "runtime.resume";
				const isShutdownOperation = operation.kind === "runtime.shutdown";
				if (isPauseOperation) this.#assertPausePreconditions(operation);
				accepted = true;
				send(`receipt-accepted:${commandId}`, {
					type: "studio.receipt",
					requestId: request.requestId,
					commandId,
					runtimeEpoch: this.runtime.runtimeEpoch,
					stateVersion: this.projector.stateVersion,
					status: "accepted",
				});
				if (
					["session.clearContext", "session.tree.navigate", "session.handoff.local.commit"].includes(
						operation.kind,
					)
				)
					await Promise.all([
						this.runtime.services.btw.settle(),
						this.runtime.services.workbench.agentBtw.settle(),
					]);
				const result = await this.#executeOperation(operation, commandId);
				if (
					!isPauseOperation &&
					operation.kind !== "runtime.settings.get" &&
					!(WORKBENCH_READ_KINDS as readonly string[]).includes(operation.kind) &&
					![
						"btw.history.list",
						"btw.history.read",
						"btw.images.resolve",
						"session.models.mentions",
						"session.import.list",
						"session.import.preview",
						"runtime.auth.get",
					].includes(operation.kind)
				)
					this.projector.commitStateChange();
				// Manual /compact, /clear, and handoff rewrite the context without
				// a following conversation turn, so no conversation event will
				// recompute telemetry. Refresh it now or the GUI context meter
				// keeps showing pre-mutation numbers until the next turn.
				if (
					changedSessionBranch(operation.kind, result) ||
					(this.#mutatesContextInPlace(operation) &&
						!(isRecord(result) && (result.cancelled === true || result.aborted === true)))
				) {
					this.projector.refreshTelemetry();
					this.runtime.services.conversation?.resetBranch(this.runtime.sessionManager.getLeafId());
				}
				const completed: StudioReceipt = {
					type: "studio.receipt",
					requestId: request.requestId,
					commandId,
					runtimeEpoch: this.runtime.runtimeEpoch,
					stateVersion: this.projector.stateVersion,
					status: "completed",
					result,
				};
				this.#remember(request, completed);
				this.projector.recordTerminalReceipt(completed);
				send(`receipt-completed:${commandId}`, completed);
				if (
					(operation.kind === "session.tree.navigate" || operation.kind === "session.rewind.execute") &&
					isRecord(result) &&
					result.askReanswerCommitted === true &&
					result.cancelled !== true &&
					result.aborted !== true
				)
					this.runtime.services.tree.resumeAfterReanswer();
				if (isShutdownOperation) {
					this.projector.emitRuntimeShutdownComplete();
					queueMicrotask(() => this.runtime.requestShutdown());
				}
			});
		} catch (error) {
			if (operation.kind === "runtime.shutdown") this.#quiescing = false;
			const receipt: StudioReceipt = {
				type: "studio.receipt",
				requestId: request.requestId,
				commandId,
				runtimeEpoch: this.runtime.runtimeEpoch,
				stateVersion: this.projector.stateVersion,
				status: accepted ? "failed" : "rejected",
				error: protocolError(error),
			};
			this.#remember(request, receipt);
			this.projector.recordTerminalReceipt(receipt);
			send(`receipt-${receipt.status}:${commandId}`, receipt);
		}
	}

	async #readWorkbench(operation: Extract<RuntimeViewOperation, { kind: "runtime.views.workbenchRead" }>) {
		if (operation.sessionId !== this.runtime.sessionId)
			throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "The Runtime view belongs to another session");
		return this.#executeOperation(operation.read as StudioRequest["operation"], crypto.randomUUID());
	}

	async #withLoopPrompt(text: string, submit: () => Promise<{ started: boolean }>): Promise<{ started: boolean }> {
		const loop = this.runtime.services.loop;
		const held = !this.runtime.session.isStreaming && loop.state() !== undefined ? loop.holdPrompt() : undefined;
		try {
			const result = await submit();
			if (result.started) held?.capture(text);
			return result;
		} finally {
			held?.release();
		}
	}

	async #executeOperation(
		operation: StudioRequest["operation"],
		commandId: string,
		submission?: UserMessageSubmission,
	): Promise<unknown> {
		if (
			!submission &&
			(operation.kind === "turn.submit" ||
				operation.kind === "core.prompt" ||
				operation.kind === "core.steer" ||
				operation.kind === "richText.submit") &&
			operation.clientSubmissionId
		) {
			const { clientSubmissionId } = operation;
			const resolved = operation.images?.some(image => isRecord(image) && image.type === "stagedImage")
				? {
						...operation,
						images: this.runtime.services.workbench.views.promptImages.take(
							this.runtime.sessionId,
							operation.images,
						),
					}
				: operation;
			return submitOnce(this.runtime, clientSubmissionId, resolved, stamp =>
				this.#executeOperation(resolved, commandId, stamp),
			);
		}
		if (operation.kind === "turn.submit") {
			const { sessionId, text, images, richText, mode, model, thinking, manual } = operation;
			const { session, services } = this.runtime;
			if (sessionId !== this.runtime.sessionId || session.isStreaming || session.isRunActive || session.isCompacting)
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "The target session is no longer idle");
			const checkInput = captureStudioSessionInput(session);
			await services.modes.prepareTurn(
				mode,
				text,
				async configured => {
					await services.models.applyForTurn(
						model ?? configured,
						thinking,
						!manual && Boolean(model || configured),
					);
				},
				{ manual, setGoal: operation.setGoal },
			);
			checkInput();
			const payload = {
				text,
				...(images && { images }),
				...(submission && { clientSubmissionId: submission.clientSubmissionId }),
			};
			operation =
				operation.literal || richText?.some(part => typeof part !== "string")
					? ({
							...payload,
							kind: "richText.submit",
							sessionId,
							mode: "prompt",
							richText: richText ?? [text],
							...(operation.literal && { literal: true }),
						} as WorkbenchOperation)
					: { ...payload, kind: "core.prompt" };
		}
		// Keep replay signatures on the compact request. Only the executing session sees the bytes.
		if (
			(operation.kind === "richText.submit" ||
				operation.kind === "core.prompt" ||
				operation.kind === "core.followUp" ||
				operation.kind === "core.steer" ||
				operation.kind === "btw.ask" ||
				operation.kind === "btw.followUp" ||
				operation.kind === "agent.send") &&
			operation.images?.some(image => isRecord(image) && image.type === "stagedImage")
		) {
			const images = this.runtime.services.workbench.views.promptImages.take(
				this.runtime.sessionId,
				operation.images,
			);
			operation = { ...operation, images };
		}
		if (isModelServicesKind(operation.kind))
			return this.runtime.services.workbench.executeModelServices(operation as ModelServicesOperation);
		if (operation.kind === "richText.submit" && submission) {
			const submit = () =>
				this.runtime.services.workbench.secrets.execute(operation, submission) as Promise<{ started: boolean }>;
			return operation.mode === "prompt" ? this.#withLoopPrompt(operation.text, submit) : submit();
		}
		if (operation.kind === "richText.submit" && operation.mode === "prompt")
			return this.#withLoopPrompt(
				operation.text,
				() => this.runtime.services.workbench.execute(operation) as Promise<{ started: boolean }>,
			);
		if (isWorkbenchOperationKind(operation.kind))
			return this.runtime.services.workbench.execute(operation as WorkbenchOperation);
		if (isUpgradeOperationKind(operation.kind))
			return this.runtime.services.upgrade.execute(operation as UpgradeOperation);
		if (isEvaluationOperationKind(operation.kind))
			return this.runtime.services.evaluation.execute(operation as EvaluationOperation);
		switch (operation.kind) {
			case "runtime.shutdown":
				return this.#executeShutdownOperation(operation);
			case "live.start":
			case "live.stop":
				return this.#executeLiveOperation(operation);
			case "runtime.pause":
			case "runtime.resume":
				return this.#executePauseOperation(operation);
			case "session.fork":
				return this.runtime.services.fork.fork(operation);
			case "session.rewind.execute":
				return this.runtime.services.rewind.execute(operation, commandId);
			case "session.rewind.undo":
				return this.runtime.services.rewind.undo(operation);
			case "session.handoff":
				return this.runtime.services.handoff.handoff(operation.customInstructions);
			case "permissions.mode.set":
				return this.#executePermissionOperation(operation);
		}
		if (operation.kind.startsWith("loop.")) return this.#executeLoopOperation(operation);
		if (operation.kind.startsWith("mode.") || operation.kind.startsWith("goal."))
			return this.#executeModeOperation(operation);
		if (operation.kind.startsWith("session.tree.")) return this.#executeTreeOperation(operation, commandId);
		if (operation.kind.startsWith("operator.")) return this.#executeOperatorOperation(operation);
		if (operation.kind.startsWith("btw.")) return this.#executeBtwOperation(operation);
		if (operation.kind.startsWith("omfg.")) return this.#executeOmfgOperation(operation, commandId);
		if (operation.kind.startsWith("tan.")) return this.#executeTanOperation(operation);
		if (operation.kind.startsWith("agent.")) return this.#executeAgentOperation(operation);
		if (operation.kind.startsWith("job.")) return this.#executeJobOperation(operation);
		return this.#executeSessionOperation(operation, commandId, submission);
	}

	async #dispatchTranscriptRead(request: StudioRequest, send: StudioBridgeSend): Promise<void> {
		const operation = request.operation;
		try {
			if (request.runtimeEpoch !== this.runtime.runtimeEpoch) {
				throw new StudioRuntimeCommandError("RUNTIME_EPOCH_STALE", "Runtime epoch is stale");
			}
			let result;
			if (operation.kind === "session.transcript.readBlock") {
				const input = parseSessionTranscriptReadBlockInput(operation);
				result = input.agentId
					? await this.runtime.services.agentConversation.readBlock(input)
					: this.#transcript.readBlock(input);
			} else if (operation.kind === "agent.conversation.read") {
				result = await this.runtime.services.agentConversation.read(operation);
			} else if (operation.kind === "session.transcript.read") {
				result = this.#transcript.read(operation);
			} else return;
			const commandId = crypto.randomUUID();
			send(`receipt-completed:${commandId}`, {
				type: "studio.receipt",
				requestId: request.requestId,
				commandId,
				runtimeEpoch: this.runtime.runtimeEpoch,
				stateVersion: this.projector.stateVersion,
				status: "completed",
				result,
			});
		} catch (error) {
			this.#reject(request, protocolError(error), send, false);
		}
	}

	#dispatchInteractionResponse(request: StudioRequest, send: StudioBridgeSend): void {
		const operation = request.operation;
		if (operation.kind !== "interaction.respond") return;
		const responseCommandId = crypto.randomUUID();
		try {
			if (request.runtimeEpoch !== this.runtime.runtimeEpoch) {
				throw new StudioRuntimeCommandError("RUNTIME_EPOCH_STALE", "Runtime epoch is stale");
			}
			this.#interactions.respond(operation, "gui");
			send(`receipt-completed:${responseCommandId}`, {
				type: "studio.receipt",
				requestId: request.requestId,
				commandId: responseCommandId,
				runtimeEpoch: this.runtime.runtimeEpoch,
				stateVersion: this.projector.stateVersion,
				status: "completed",
				result: { responded: true },
			});
		} catch (error) {
			this.#reject(request, protocolError(error), send, false);
		}
	}

	#dispatchInteractionTransfer(request: StudioRequest, send: StudioBridgeSend): void {
		const operation = request.operation;
		if (operation.kind !== "tui.transfer") return;
		const responseCommandId = crypto.randomUUID();
		try {
			if (request.runtimeEpoch !== this.runtime.runtimeEpoch) {
				throw new StudioRuntimeCommandError("RUNTIME_EPOCH_STALE", "Runtime epoch is stale");
			}
			const interaction = this.#interactions.transfer(operation.interactionId, operation.commandId, "gui", "tui");
			send(`receipt-completed:${responseCommandId}`, {
				type: "studio.receipt",
				requestId: request.requestId,
				commandId: responseCommandId,
				runtimeEpoch: this.runtime.runtimeEpoch,
				stateVersion: this.projector.stateVersion,
				status: "completed",
				result: { transferred: true, interaction },
			});
		} catch (error) {
			this.#reject(request, protocolError(error), send, false);
		}
	}

	#assertPausePreconditions(
		operation: { kind: "runtime.pause" } | { kind: "runtime.resume"; expectedPauseEpoch: number },
	): void {
		const pauseState = this.runtime.services.pause.state();
		if (operation.kind === "runtime.pause" && pauseState.paused) {
			throw new StudioPauseError("ALREADY_PAUSED", "Runtime is already paused");
		}
		if (operation.kind === "runtime.resume" && !pauseState.paused) {
			throw new StudioPauseError("NOT_PAUSED", "Runtime is not paused");
		}
		if (operation.kind === "runtime.resume" && operation.expectedPauseEpoch !== pauseState.pauseEpoch) {
			throw new StudioPauseError("STALE_PAUSE_EPOCH", "Pause epoch is stale");
		}
	}

	#executePauseOperation(
		operation: { kind: "runtime.pause" } | { kind: "runtime.resume"; expectedPauseEpoch: number },
	) {
		return operation.kind === "runtime.pause"
			? this.runtime.services.pause.pause()
			: this.runtime.services.pause.resume(operation.expectedPauseEpoch);
	}

	async #executeShutdownOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		if (operation.kind !== "runtime.shutdown" || operation.drain !== true) {
			throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Invalid Runtime shutdown request");
		}
		// A forced stop takes ownership from any reversible native close dialog.
		this.runtime.services.tree.cancelReanswer("Runtime is shutting down");
		this.runtime.services.workbench.modelAuth.dispose();
		this.runtime.services.workbench.views.cancelClose();
		// Quiesce before the settle wait (worst case ~10s) so no new command is
		// accepted into the drain window.
		this.#quiescing = true;
		await Promise.all([this.runtime.services.btw.settle(), this.runtime.services.workbench.agentBtw.settle()]);
		this.runtime.services.loop.disable();
		await this.runtime.services.live.stop();
		this.projector.emitRuntimeQuiescing();
		await this.runtime.session.waitForIdle();
		if (this.runtime.session.asyncJobManager !== undefined) {
			await this.runtime.session.asyncJobManager.waitForAll();
			await this.runtime.session.asyncJobManager.drainDeliveries({ timeoutMs: 5_000 });
		}
		await this.runtime.services.workbench.worktrees.cleanupOnShutdown();
		return { drained: true };
	}

	async #executeLiveOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		switch (operation.kind) {
			case "live.start":
				return { state: await this.runtime.services.live.start(operation.deviceId) };
			case "live.stop":
				return await this.runtime.services.live.stop();
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Live operation is not registered");
		}
	}

	async #executeSessionOperation(
		operation: StudioRequest["operation"],
		commandId: string,
		submission?: UserMessageSubmission,
	): Promise<unknown> {
		switch (operation.kind) {
			case "session.execute": {
				const { session } = this.runtime;
				const language = operation.language === "bash" ? "Bash" : "Python";
				const assertReady = () => {
					if (operation.sessionId !== this.runtime.sessionId || session.isStreaming || session.isRunActive)
						throw new StudioRuntimeCommandError(
							"COMMAND_BLOCKED",
							runtimeText("请在原会话空闲时执行。", "Run this in the original session when idle."),
						);
				};
				assertReady();
				const approved = await this.#interactions.confirm({
					commandId,
					title: runtimeText(`在会话中执行 ${language}？`, `Run ${language} in this session?`),
					message: `${this.runtime.sessionManager.getCwd()}\n\n${operation.code}`,
					destructive: true,
				});
				if (!approved)
					throw new StudioRuntimeCommandError(
						"COMMAND_BLOCKED",
						runtimeText("已取消执行。", "Execution cancelled."),
					);
				assertReady();
				const options = { excludeFromContext: operation.excludeFromContext };
				if (operation.language === "bash")
					await session.executeBash(operation.code, undefined, { ...options, useUserShell: true });
				else await session.executePython(operation.code, undefined, options);
				return;
			}
			case "queue.enqueue":
				return await this.#sessionControl.enqueue(operation.text);
			case "runtime.settings.get":
				return operation.checkHindsight
					? {
							...this.runtime.services.settings.get(operation.keys),
							hindsightStatus: await this.runtime.services.settings.checkHindsight(),
						}
					: this.runtime.services.settings.get(operation.keys);
			case "runtime.settings.set":
				return await this.runtime.services.settings.set(
					operation.key,
					operation.value,
					operation.persist,
					operation.providerId,
				);
			case "session.clearContext":
				return await this.#sessionControl.clearContext();
			case "session.drop": {
				const approved = await this.#interactions.confirm({
					commandId,
					title: "Drop session",
					message: "Permanently delete the current session transcript and start a new session?",
					destructive: true,
				});
				if (approved)
					await Promise.all([
						this.runtime.services.btw.settle(),
						this.runtime.services.workbench.agentBtw.settle(),
					]);
				return await this.#sessionControl.drop(approved);
			}
			case "turn.retry":
				return await this.#sessionControl.retry();
			case "core.continue":
				// The projection owns the tail reading, so the command and the button
				// that triggers it can never disagree about what "interrupted" means.
				return await this.#sessionControl.continueTurn({
					interrupted: this.projector.lastTurnOutcome === "interrupted",
				});
			case "session.model.set":
				return await this.runtime.services.models.setModel(operation.selector, operation.thinking);
			case "session.thinking.set":
				return this.runtime.services.models.setThinking(operation.level);
			case "session.taskModel.set":
				return await this.runtime.services.models.setTaskModel(operation.selector);
			case "session.fast.set":
				return this.runtime.services.fastPrewalk.setFast(operation.enabled);
			case "session.prewalk.arm":
				return this.runtime.services.fastPrewalk.arm(operation.target);
			case "session.prewalk.disarm":
				return this.runtime.services.fastPrewalk.disarm();
			case "session.prewalk.restart":
				return await this.runtime.services.fastPrewalk.restart();
			case "core.prompt":
				return this.#withLoopPrompt(operation.text, async () => {
					const checkInput = captureStudioSessionInput(this.runtime.session);
					const { preludes } = await expandSkillPrompts(this.runtime.session, operation.text);
					checkInput();
					return this.#sessionControl.prompt(
						operation.text,
						operation.images,
						preludes,
						undefined,
						false,
						submission,
					);
				});
			case "core.steer": {
				const checkInput = captureStudioSessionInput(this.runtime.session);
				const { preludes } = await expandSkillPrompts(this.runtime.session, operation.text);
				checkInput();
				return await this.#sessionControl.steer(operation.text, operation.images, preludes, undefined, submission);
			}
			case "core.followUp": {
				const checkInput = captureStudioSessionInput(this.runtime.session);
				const { preludes } = await expandSkillPrompts(this.runtime.session, operation.text);
				checkInput();
				return await this.#sessionControl.followUp(operation.text, operation.images, preludes);
			}
			case "core.abort":
				this.runtime.services.tree.cancelReanswer("Tree re-answer aborted");
				if (this.runtime.services.loop.state() !== undefined) this.runtime.services.loop.pause();
				if (operation.withdraw) {
					return this.runtime.services.tree.interrupt(commandId, operation.withdraw, () =>
						this.#sessionControl.abort(),
					);
				}
				return await this.#sessionControl.abort();
			default:
				throw new StudioRuntimeCommandError(
					"COMMAND_BLOCKED",
					"Operation is not registered with the Runtime arbiter",
				);
		}
	}

	async #executePermissionOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		if (operation.kind !== "permissions.mode.set") {
			throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Operation is not registered with the Runtime arbiter");
		}
		return await this.#permissions.setMode(operation.mode, operation.persist);
	}

	async #executeLoopOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		switch (operation.kind) {
			case "loop.enable": {
				if (operation.prompt !== undefined && this.runtime.session.isStreaming) {
					throw new StudioRuntimeCommandError("BUSY_STREAMING", "Runtime is streaming");
				}
				if (this.runtime.services.loop.state()) {
					if (operation.condition !== undefined || operation.prompt !== undefined) {
						throw new StudioRuntimeCommandError(
							"COMMAND_BLOCKED",
							"Disable the loop before replacing its prompt or condition",
						);
					}
					return this.runtime.services.loop.setLimit(operation.limit);
				}
				const result = this.runtime.services.loop.enable(operation.prompt, operation.limit, operation.condition);
				if (result.initialPrompt !== undefined) {
					try {
						await this.runtime.session.prompt(result.initialPrompt);
					} catch (error) {
						this.runtime.services.loop.disable();
						throw error;
					}
				}
				return result.state;
			}
			case "loop.pause":
				return this.runtime.services.loop.pause();
			case "loop.disable":
				return this.runtime.services.loop.disable();
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Loop operation is not registered");
		}
	}

	async #executeModeOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		switch (operation.kind) {
			case "mode.plan.enter":
				return await this.runtime.services.modes.enterPlan(operation.initialPrompt);
			case "mode.plan.exit":
				return await this.runtime.services.modes.exitPlan(operation.discardDraft === true);
			case "mode.plan.review.open":
				return await this.runtime.services.modes.openPlanReview();
			case "mode.plan.review.saveAndQuit":
				return await this.runtime.services.modes.savePlanAndQuit(operation.path);
			case "mode.plan.review.respond":
				return await this.runtime.services.modes.respondPlanReview(operation.decision, operation.feedback);
			case "mode.precise.enter":
				return await this.runtime.services.modes.setPrecise(true, operation.initialPrompt);
			case "mode.precise.exit":
				return await this.runtime.services.modes.setPrecise(false);
			case "mode.vibe.enter":
				return await this.runtime.services.modes.enterVibe(operation.initialPrompt);
			case "mode.vibe.exit":
				return await this.runtime.services.modes.exitVibe();
			case "goal.create":
				return await this.runtime.services.modes.createGoal(operation.objective, operation.tokenBudget);
			case "goal.replace":
				return await this.runtime.services.modes.replaceGoal(operation.objective, operation.tokenBudget);
			case "goal.show":
				return this.runtime.services.modes.state().goal ?? { status: "off" };
			case "goal.setBudget":
				return await this.runtime.services.modes.setGoalBudget(operation.tokenBudget);
			case "goal.pause":
				return await this.runtime.services.modes.pauseGoal();
			case "goal.resume":
				return await this.runtime.services.modes.resumeGoal();
			case "goal.drop":
				return await this.runtime.services.modes.dropGoal();
			case "goal.guided.start":
				return await this.runtime.services.modes.startGuidedGoal(operation.initial);
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Mode operation is not registered");
		}
	}

	async #executeTreeOperation(operation: StudioRequest["operation"], commandId: string): Promise<unknown> {
		switch (operation.kind) {
			case "session.tree.get":
				return this.runtime.services.tree.getTree();
			case "session.tree.navigate":
				return await this.runtime.services.tree.navigate(commandId, operation);
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Tree operation is not registered");
		}
	}

	async #executeOperatorOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		switch (operation.kind) {
			case "operator.manifest.get":
				return this.runtime.services.commands.manifest();
			case "operator.invoke": {
				const { commandId, arguments: args, prompt } = operation;
				const { session, services } = this.runtime;
				if (!prompt) return services.commands.invoke(commandId, args);
				if (prompt.sessionId !== session.sessionId || !services.commands.acceptsPrompt(commandId))
					throw new StudioRuntimeCommandError(
						"COMMAND_BLOCKED",
						runtimeText(
							"命令或会话已变更，请刷新后重试。",
							"The command or session changed. Refresh and try again.",
						),
					);
				const checkOwner = captureStudioSessionInput(session);
				await services.workbench.secrets.authorizePrompt(prompt.richText);
				checkOwner();
				const images = prompt.images?.some(image => isRecord(image) && image.type === "stagedImage")
					? services.workbench.views.promptImages.take(prompt.sessionId, prompt.images)
					: prompt.images;
				const document = await this.#sessionControl.prepareCommandInput(prompt.richText, images);
				checkOwner();
				return services.commands.invoke(commandId, args, {
					...document,
					streamingBehavior: prompt.streamingBehavior,
				});
			}
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Operator operation is not registered");
		}
	}

	/** Operations that rewrite the conversation context in place and finish
	 *  without a conversation turn whose events would refresh telemetry. */
	#mutatesContextInPlace(operation: StudioRequest["operation"]): boolean {
		if (
			["session.clearContext", "session.execute", "session.handoff", "session.handoff.local.commit"].includes(
				operation.kind,
			)
		)
			return true;
		return (
			operation.kind === "operator.invoke" &&
			(operation.commandId === "builtin.compact" || operation.commandId === "builtin.handoff")
		);
	}

	async #executeBtwOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		switch (operation.kind) {
			case "btw.ask": {
				if (operation.working)
					return this.runtime.services.btw.askWhileWorking(operation.question, operation.images);
				const side = operation.command
					? this.runtime.services.commands.sideCommand(operation.command.name, operation.command.arguments)
					: undefined;
				return this.runtime.services.btw.ask(side?.question ?? operation.question, operation.images, side?.title);
			}
			case "btw.abort":
				return this.runtime.services.btw.abort(operation.ephemeralId);
			case "btw.branch":
				return await this.runtime.services.btw.branchCurrent(operation.branchToken);
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "BTW operation is not registered");
		}
	}

	async #executeOmfgOperation(operation: StudioRequest["operation"], commandId: string): Promise<unknown> {
		switch (operation.kind) {
			case "omfg.generate":
				return await this.runtime.services.omfg.generate(operation.complaint);
			case "omfg.amend":
				return await this.runtime.services.omfg.amend(operation.candidateId, operation.feedback);
			case "omfg.commit":
				return await this.runtime.services.omfg.commit(
					operation.candidateId,
					operation.scope,
					operation.overwrite,
					commandId,
				);
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "OMFG operation is not registered");
		}
	}

	async #executeTanOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		if (operation.kind !== "tan.start") {
			throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "TAN operation is not registered");
		}
		return await this.runtime.services.tan.start(operation.work, operation.name);
	}

	async #executeAgentOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		const callerAgentId = this.runtime.session.getAgentId() ?? "Main";
		switch (operation.kind) {
			case "agent.list":
				return this.runtime.services.agents.list({
					...(operation.includeTerminal === undefined ? {} : { includeTerminal: operation.includeTerminal }),
					...(operation.includePersisted === undefined ? {} : { includePersisted: operation.includePersisted }),
				});
			case "agent.get":
				return this.runtime.services.agents.get(operation.agentId);
			case "agent.spawn":
				return await this.runtime.services.agents.spawn({
					definition: operation.definition,
					...(operation.model === undefined ? {} : { model: operation.model }),
					assignment: operation.assignment,
					...(operation.steps === undefined ? {} : { steps: operation.steps }),
					...(operation.solutionSpace !== undefined ? { solutionSpace: operation.solutionSpace } : {}),
					...(operation.context === undefined ? {} : { context: operation.context }),
					...(operation.async === undefined ? {} : { async: operation.async }),
					...(operation.isolation === undefined ? {} : { isolation: operation.isolation }),
					...(operation.effort === undefined ? {} : { effort: operation.effort }),
					callerAgentId,
				});
			case "agent.send":
				return await this.runtime.services.agents.send({ ...operation, callerAgentId });
			case "agent.kill":
				return await this.runtime.services.agents.kill({ ...operation, callerAgentId });
			case "agent.revive":
				return await this.runtime.services.agents.revive({ ...operation, callerAgentId });
			case "agent.release":
				return await this.runtime.services.agents.release({ ...operation, callerAgentId });
			case "agent.transcript.read":
				return await this.runtime.services.agents.readTranscript({
					agentId: operation.agentId,
					...(operation.cursor === undefined ? {} : { cursor: operation.cursor }),
					...(operation.limit === undefined ? {} : { limit: operation.limit }),
				});
			case "agent.subscribe":
				return { subscribed: true, level: operation.level };
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Agent operation is not registered");
		}
	}

	async #executeJobOperation(operation: StudioRequest["operation"]): Promise<unknown> {
		const callerAgentId = this.runtime.session.getAgentId() ?? "Main";
		switch (operation.kind) {
			case "job.list":
				return this.runtime.services.jobs.list({
					callerAgentId,
					...(operation.ownerAgentId === undefined ? {} : { ownerAgentId: operation.ownerAgentId }),
					...(operation.includeRecent === undefined ? {} : { includeRecent: operation.includeRecent }),
				});
			case "job.get":
				return this.runtime.services.jobs.get(operation.jobId);
			case "job.cancel":
				return await this.runtime.services.jobs.cancel({
					jobId: operation.jobId,
					expectedGeneration: operation.expectedGeneration,
					callerAgentId,
				});
			case "job.subscribe":
				return { subscribed: true };
			default:
				throw new StudioRuntimeCommandError("COMMAND_BLOCKED", "Job operation is not registered");
		}
	}

	#lookupReplay(request: StudioRequest, send: StudioBridgeSend): StudioReceipt | null | undefined {
		const byRequest = this.#byRequestId.get(request.requestId);
		const byKey =
			request.idempotencyKey === undefined ? undefined : this.#byIdempotencyKey.get(request.idempotencyKey);
		const remembered = byRequest ?? byKey;
		if (remembered === undefined) return undefined;
		if (remembered.operation !== operationSignature(request)) {
			this.#reject(
				request,
				{
					code: "INVALID_ARGUMENT",
					message: "Idempotency identity was reused for a different operation",
					retryable: false,
					details: { reason: "IDEMPOTENCY_CONFLICT" },
				},
				send,
				false,
			);
			return null;
		}
		if (remembered.receipt) return JSON.parse(remembered.receipt) as StudioReceipt;
		return {
			type: "studio.receipt",
			requestId: request.requestId,
			commandId: remembered.commandId,
			runtimeEpoch: request.runtimeEpoch,
			stateVersion: remembered.stateVersion,
			status: "outcome_unknown",
			error: {
				code: "OUTCOME_UNKNOWN",
				retryable: false,
				message: runtimeText(
					"原回执已过期，操作未重复执行。请检查会话状态。",
					"The original reply expired. The operation was not repeated. Check the session.",
				),
			},
		};
	}

	#remember(request: StudioRequest, receipt: StudioReceipt): void {
		const encoded = JSON.stringify(receipt);
		const remembered: RememberedReceipt = {
			operation: operationSignature(request),
			receipt: encoded,
			commandId: receipt.commandId,
			stateVersion: receipt.stateVersion,
		};
		const bytes = Buffer.byteLength(encoded);
		// A count bound alone would pin hundreds of multi-megabyte attachments. Keep the
		// idempotency fence even when a previous result has to give up its image bytes.
		if (bytes > STUDIO_REPLY_LIMITS.partBytes) {
			this.#largeReplies.set(remembered, bytes);
			this.#largeReplyBytes += bytes;
			for (const [oldest, size] of this.#largeReplies) {
				if (this.#largeReplyBytes <= STUDIO_REPLY_LIMITS.maxBytes) break;
				delete oldest.receipt;
				this.#largeReplies.delete(oldest);
				this.#largeReplyBytes -= size;
			}
		}
		this.#boundedSet(this.#byRequestId, request.requestId, remembered);
		if (request.idempotencyKey !== undefined)
			this.#boundedSet(this.#byIdempotencyKey, request.idempotencyKey, remembered);
	}

	#boundedSet(map: Map<string, RememberedReceipt>, key: string, value: RememberedReceipt): void {
		const previous = map.get(key);
		map.delete(key);
		map.set(key, value);
		if (map.size > 512) {
			const oldestKey = map.keys().next().value as string;
			const evicted = map.get(oldestKey);
			map.delete(oldestKey);
			if (evicted !== undefined) this.#releaseLargeReplyIfUnreferenced(evicted);
		}
		if (previous !== undefined && previous !== value) this.#releaseLargeReplyIfUnreferenced(previous);
	}

	#releaseLargeReplyIfUnreferenced(entry: RememberedReceipt): void {
		const size = this.#largeReplies.get(entry);
		if (size === undefined) return;
		for (const current of this.#byRequestId.values()) {
			if (current === entry) return;
		}
		for (const current of this.#byIdempotencyKey.values()) {
			if (current === entry) return;
		}
		this.#largeReplies.delete(entry);
		this.#largeReplyBytes -= size;
	}

	#reject(request: StudioRequest, error: StudioProtocolError, send: StudioBridgeSend, remember = true): void {
		const receipt: StudioReceipt = {
			type: "studio.receipt",
			requestId: request.requestId,
			runtimeEpoch: this.runtime.runtimeEpoch,
			stateVersion: this.projector.stateVersion,
			status: "rejected",
			error,
		};
		if (remember) {
			this.#remember(request, receipt);
			this.projector.recordTerminalReceipt(receipt);
		}
		send(`receipt-rejected:${request.requestId}`, receipt);
	}
}
