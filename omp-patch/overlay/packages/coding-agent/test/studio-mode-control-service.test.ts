import { cfgEditAutoRepairEnabled } from "../src/edit/settings";
import { cfgCompactionExperimentalContextManagement } from "../src/session/context-settings";
import { cfgPlanAutosave, cfgPlanAutosaveDir } from "../src/plan-mode/settings";
import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { constants as fsConstants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { CompactionCancelledError } from "@oh-my-pi/pi-agent-core/compaction";
import { ModelRegistry } from "@oh-my-pi/pi-coding-agent/config/model-registry";
import { resetSettingsForTest, Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { resolveLocalUrlToPath } from "@oh-my-pi/pi-coding-agent/internal-urls";
import { sessionLocalProtocolOptions } from "../src/internal-urls/context";
import { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { AuthStorage } from "@oh-my-pi/pi-coding-agent/session/auth-storage";
import { SessionManager } from "@oh-my-pi/pi-coding-agent/session/session-manager";
import { parseStudioRequest } from "@oh-my-pi/pi-coding-agent/studio/bridge-protocol";
import {
	resolveStudioPlanSavePath,
	StudioModeControlService,
	StudioModeError,
} from "@oh-my-pi/pi-coding-agent/studio/services/mode-control-service";
import { StudioRuntimeSettingsService } from "@oh-my-pi/pi-coding-agent/studio/services/runtime-settings-service";
import { StudioSessionWorktreesService } from "@oh-my-pi/pi-coding-agent/studio/services/session-worktrees-service";
import { StudioLoopService } from "@oh-my-pi/pi-coding-agent/studio/services/loop-service";
import { PROPOSE_COMMAND_NAME } from "@oh-my-pi/pi-coding-agent/tools/details/resolve";
import { TempDir } from "@oh-my-pi/pi-utils";

describe("WP-030/031/032 StudioModeControlService", () => {
	let authStorage: AuthStorage;
	let service: StudioModeControlService;
	let session: AgentSession;
	let tempDir: TempDir;

	beforeEach(async () => {
		resetSettingsForTest();
		tempDir = TempDir.createSync("@pi-studio-modes-");
		await Settings.init({ inMemory: true, cwd: tempDir.path() });
		authStorage = await AuthStorage.create(path.join(tempDir.path(), "testauth.db"));
		const modelRegistry = new ModelRegistry(authStorage);
		authStorage.keys.setRuntime("anthropic", "test-key");
		const model = modelRegistry.find("anthropic", "claude-sonnet-4-5");
		if (!model) throw new Error("Expected claude-sonnet-4-5 test model");
		session = new AgentSession({
			agent: new Agent({ initialState: { model, systemPrompt: ["Test"], tools: [], messages: [] } }),
			sessionManager: SessionManager.create(tempDir.path(), tempDir.path()),
			settings: Settings.isolated(),
			modelRegistry,
		});
		service = new StudioModeControlService(session);
	});

	afterEach(async () => {
		service.dispose();
		await session.dispose();
		authStorage.close();
		tempDir.removeSync();
		resetSettingsForTest();
	});

	async function armPlanReview(): Promise<{ planFilePath: string; body: string }> {
		const body = "# Demo plan\n\nNo-op review body.";
		const planFilePath = "local://demo-plan.md";
		await Bun.write(
			resolveLocalUrlToPath(planFilePath, {
				getArtifactsDir: () => session.sessionManager.getArtifactsDir(),
				getSessionId: () => session.sessionManager.getSessionId(),
			}),
			body,
		);
		await service.enterPlan();
		const handler = session.peekPlanProposalHandler();
		if (!handler) throw new Error("Expected Plan proposal handler");
		await handler("demo");
		expect(service.state().plan).toMatchObject({ status: "review", planFilePath, title: "demo" });
		return { planFilePath, body };
	}

	test("Precise uses the session's correction loop, survives resume and excludes other task modes", async () => {
		await service.setPrecise(true);
		expect(session.getPreciseModeState()?.enabled).toBe(true);
		expect(session.sessionManager.buildSessionContext().mode).toBe("precise");
		session.setPreciseModeState(undefined);
		service.rebindSettings();
		expect(service.state().precise?.enabled).toBe(true);
		expect(session.sessionManager.getBranchView().filter(entry => entry.type === "mode_change")).toHaveLength(1);
		await expect(service.enterPlan()).rejects.toMatchObject({ code: "MODE_CONFLICT" });
		await expect(service.enterVibe()).rejects.toMatchObject({ code: "MODE_CONFLICT" });
		await expect(service.createGoal("other")).rejects.toMatchObject({ code: "MODE_CONFLICT" });
		await service.setPrecise(false);
		expect(session.getPreciseModeState()).toBeUndefined();
		expect(session.sessionManager.buildSessionContext().mode).not.toBe("precise");
	});

	test("Plan is Runtime-owned, conflict-fenced, and requires explicit draft discard", async () => {
		const states: unknown[] = [];
		service.onChange(state => states.push(state));
		await service.enterPlan();
		expect(service.state().plan).toMatchObject({ status: "active", planFilePath: "local://PLAN.md" });
		expect(session.getPlanModeState()).toMatchObject({ enabled: true, planFilePath: "local://PLAN.md" });
		await expect(service.createGoal("conflicting goal")).rejects.toBeInstanceOf(StudioModeError);
		await expect(service.exitPlan()).rejects.toMatchObject({ code: "INTERACTION_REQUIRED" });
		await service.exitPlan(true);
		expect(service.state().plan).toBeUndefined();
		expect(states.length).toBeGreaterThanOrEqual(2);
	});

	test("shared reset loops cannot race an unfinished Vibe tool activation", async () => {
		const condition = Promise.withResolvers<{ kind: "continue" }>();
		const activation = Promise.withResolvers<void>();
		let timer: (() => void) | undefined;
		let resets = 0;
		let submissions = 0;
		const loop = new StudioLoopService({
			action: () => "reset",
			isBlocked: () => false,
			isVibeActive: () => service.vibeTransitionPending || session.getVibeModeState()?.enabled === true,
			evaluateCondition: () => condition.promise,
			submitPrompt: () => {
				submissions += 1;
			},
			reset: () => {
				resets += 1;
			},
			compact: () => {},
			nowMs: Date.now,
			setTimer: callback => {
				timer = callback;
				return callback;
			},
			clearTimer: () => {
				timer = undefined;
			},
		});
		session.activateVibeTools = mock(() => activation.promise);
		loop.enable("repeat", undefined, { command: "check", until: true });
		loop.scheduleNext();
		timer?.();
		const entering = service.enterVibe();
		try {
			condition.resolve({ kind: "continue" });
			await Bun.sleep(0);
			expect(resets).toBe(0);
			expect(submissions).toBe(0);
			expect(loop.state()).toBeUndefined();
		} finally {
			activation.resolve();
			await entering;
			loop.dispose();
		}
	});

	test("a manual turn keeps its model through Plan settings changes and exit", async () => {
		const picked = session.model!;
		session.settings.setModelRole("plan", "anthropic/claude-opus-4-6");
		await service.prepareTurn(
			"plan",
			"inspect",
			async configured => {
				expect(configured).toBeUndefined();
			},
			{ manual: true },
		);
		session.settings.setModelRole("plan", "anthropic/claude-sonnet-4-6");
		expect(session.model?.id).toBe(picked.id);
		await service.exitPlan(true);
		expect(session.model?.id).toBe(picked.id);
	});

	test("an unselected turn uses only an explicit Plan role", async () => {
		session.settings.setModelRole("plan", "anthropic/claude-opus-4-6");
		await service.prepareTurn("plan", "inspect", async configured => {
			expect(configured).toBe("anthropic/claude-opus-4-6");
		});
		expect(service.state().plan?.status).toBe("active");
	});

	test("Plan switches to the configured role model and restores the pre-Plan model", async () => {
		const previous = session.model;
		const planModel = new ModelRegistry(authStorage).find("anthropic", "claude-opus-4-6");
		if (!previous || !planModel) throw new Error("Expected bundled Plan test models");
		session.settings.setModelRole("plan", `${planModel.provider}/${planModel.id}`);
		await service.enterPlan();
		expect(session.model?.id).toBe(planModel.id);
		await service.exitPlan(true);
		expect(session.model?.id).toBe(previous.id);
	});

	test("Plan role listener follows a recreated worker's settings", async () => {
		const originalModel = session.model!;
		const slot = new Proxy(session, {
			get(_target, key) {
				const value = Reflect.get(session, key, session);
				return typeof value === "function" ? value.bind(session) : value;
			},
		});
		service.dispose();
		service = new StudioModeControlService(slot);
		await session.dispose();
		session = new AgentSession({
			agent: new Agent({ initialState: { model: originalModel, systemPrompt: ["Test"], tools: [], messages: [] } }),
			sessionManager: SessionManager.inMemory(),
			settings: Settings.isolated(),
			modelRegistry: new ModelRegistry(authStorage),
		});
		service.rebindSettings();
		await service.enterPlan();
		const planModel = new ModelRegistry(authStorage).find("anthropic", "claude-opus-4-6")!;
		session.settings.setModelRole("plan", `${planModel.provider}/${planModel.id}`);
		for (let attempt = 0; attempt < 100 && session.model?.id !== planModel.id; attempt++) await Bun.sleep(10);
		expect(session.model?.id).toBe(planModel.id);
	});

	test("Plan applies an explicit thinking level without resetting the same model", async () => {
		const current = session.model;
		if (!current) throw new Error("Expected current test model");
		session.settings.setModelRole("plan", `${current.provider}/${current.id}:off`);
		await service.enterPlan();
		expect(session.configuredThinkingLevel()).toBe("off");
		await service.exitPlan(true);
		expect(session.configuredThinkingLevel()).not.toBe("off");
	});

	test("Plan defers a streaming role-model switch until the Runtime is idle", async () => {
		const planModel = new ModelRegistry(authStorage).find("anthropic", "claude-opus-4-6");
		if (!planModel) throw new Error("Expected bundled Plan test model");
		session.settings.setModelRole("plan", `${planModel.provider}/${planModel.id}`);
		session.agent.state.isStreaming = true;
		await service.enterPlan();
		expect(session.getPlanModeState()).toBeUndefined();
		expect(service.state().plan).toMatchObject({ status: "active", planFilePath: "local://PLAN.md" });
		expect(session.model?.id).not.toBe(planModel.id);
		session.agent.state.isStreaming = false;
		await service.applyPending();
		expect(session.getPlanModeState()).toMatchObject({ enabled: true });
		expect(session.model?.id).toBe(planModel.id);
	});

	test("Plan projects a streaming enter and only mutates tools on applyPending", async () => {
		const before = session.getEnabledToolNames();
		session.agent.state.isStreaming = true;
		await service.enterPlan();
		expect(session.getEnabledToolNames()).toEqual(before);
		expect(session.getPlanModeState()).toBeUndefined();
		await service.exitPlan(true);
		expect(service.state().plan).toBeUndefined();
		await service.enterPlan();
		session.agent.state.isStreaming = false;
		await service.applyPending();
		expect(session.getPlanModeState()).toMatchObject({ enabled: true });
		await service.exitPlan(true);
		expect(session.getPlanModeState()).toBeUndefined();
	});

	test("Plan applyPending runs on agent_end once the Runtime is idle", async () => {
		session.agent.state.isStreaming = true;
		await service.enterPlan();
		expect(session.getPlanModeState()).toBeUndefined();
		expect(service.state().plan).toMatchObject({ status: "active" });
		session.agent.state.isStreaming = false;
		session.agent.emitExternalEvent({ type: "agent_end", messages: [] });
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(session.getPlanModeState()).toMatchObject({ enabled: true });
	});

	test("Plan proposal reaches review before the successful propose tool triggers the internal abort", async () => {
		const body = "# Demo plan\n\nNo-op review body.";
		const planFilePath = "local://demo-plan.md";
		await Bun.write(
			resolveLocalUrlToPath(planFilePath, {
				getArtifactsDir: () => session.sessionManager.getArtifactsDir(),
				getSessionId: () => session.sessionManager.getSessionId(),
			}),
			body,
		);
		const abort = mock(async () => {});
		session.abort = abort;
		await service.enterPlan();
		const handler = session.peekPlanProposalHandler();
		if (!handler) throw new Error("Expected Plan proposal handler");

		const proposal = await handler("demo");
		expect(abort).toHaveBeenCalledTimes(0);
		expect(proposal.details).toMatchObject({ planFilePath, title: "demo", planExists: true, planContent: body });
		expect(service.state().plan).toMatchObject({ status: "review", planFilePath, title: "demo", body });

		session.agent.emitExternalEvent({
			type: "tool_execution_end",
			toolCallId: "proposal",
			toolName: "bash",
			result: {
				content: proposal.content,
				details: {
					toolCommands: [
						{
							tool: PROPOSE_COMMAND_NAME,
							mode: "execute",
							exitCode: 0,
							args: { title: "demo" },
							inner: proposal.details,
						},
					],
				},
			},
		});
		await new Promise(resolve => setTimeout(resolve, 0));
		expect(abort).toHaveBeenCalledTimes(1);
	});

	test("an explicit goal set replaces only the active goal and never resumes a paused one", async () => {
		const select = mock(async () => {});
		const set = (text: string) => service.prepareTurn("goal", text, select, { setGoal: true });
		await set("first");
		await service.setGoalBudget(1000);
		await service.prepareTurn("goal", "normal continuation", select);
		expect(service.state().goal).toMatchObject({ objective: "first", tokenBudget: 1000 });
		await set("replacement");
		expect(service.state().goal).toMatchObject({ status: "active", objective: "replacement", tokensUsed: 0 });
		expect(service.state().goal?.tokenBudget).toBeUndefined();
		await service.pauseGoal();
		await expect(set("not resumed")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(service.state().goal).toMatchObject({ status: "paused", objective: "replacement" });
		expect(select).toHaveBeenCalledTimes(3);
	});
	test("Goal create, budget, pause, resume, and drop preserve one state source", async () => {
		await service.createGoal("ship the backend", 1_000);
		expect(service.state().goal).toMatchObject({
			status: "active",
			objective: "ship the backend",
			tokenBudget: 1_000,
		});
		await service.setGoalBudget(2_000);
		expect(service.state().goal?.tokenBudget).toBe(2_000);
		await service.pauseGoal();
		expect(service.state().goal?.status).toBe("paused");
		await service.resumeGoal();
		expect(service.state().goal?.status).toBe("active");
		await service.dropGoal();
		expect(service.state().goal).toBeUndefined();
	});

	test("dismissing is reversible for the exact plan, while refining retires the submitted version", async () => {
		const { planFilePath, body } = await armPlanReview();
		const reviewId = service.reviewDetails().reviewId;
		await service.respondPlanReview("dismiss");
		expect(service.state().plan).toEqual({ status: "active", reviewHidden: true, planFilePath, title: "demo" });
		expect(service.reviewDetails().available).toBe(false);
		await expect(service.respondPlanReview("keep")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const local = sessionLocalProtocolOptions(session.sessionManager);
		await Bun.write(resolveLocalUrlToPath("local://other-plan.md", local), "# Another newer plan");
		await service.openPlanReview();
		expect(service.state().plan).toEqual({ status: "review", planFilePath, title: "demo", body });
		expect(service.reviewDetails().reviewId).not.toBe(reviewId);
		session.prompt = mock(async () => true);
		await service.respondPlanReview("refine", "Revise step two");
		expect(service.state().plan?.status).toBe("active");
		expect(service.state().plan?.reviewHidden).toBeUndefined();
		expect(service.reviewDetails().available).toBe(false);
		expect(session.prompt).toHaveBeenCalledTimes(1);
	});

	test("refine without annotations retires the proposal and leaves the next prompt to the composer", async () => {
		await armPlanReview();
		session.prompt = mock(async () => true);
		await service.executeReview({
			kind: "mode.plan.review.resolve",
			sessionId: session.sessionId,
			reviewId: service.reviewDetails().reviewId!,
			decision: "refine",
		});
		expect(service.state().plan?.status).toBe("active");
		expect(service.state().plan?.reviewHidden).toBeUndefined();
		expect(service.reviewDetails().available).toBe(false);
		expect(session.prompt).not.toHaveBeenCalled();
	});

	test("a dismissed plan cannot be reopened as another file, or survive leaving plan mode", async () => {
		const { planFilePath } = await armPlanReview();
		await service.respondPlanReview("dismiss");
		const local = sessionLocalProtocolOptions(session.sessionManager);
		await fs.unlink(resolveLocalUrlToPath(planFilePath, local));
		await Bun.write(resolveLocalUrlToPath("local://other-plan.md", local), "# A different plan");
		await expect(service.openPlanReview()).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(service.reviewDetails().available).toBe(false);
		await service.exitPlan(true);
		await service.enterPlan();
		expect(service.state().plan?.reviewHidden).toBeUndefined();
	});

	test("openPlanReview fails closed when Plan mode is not active", async () => {
		await expect(service.openPlanReview()).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
			message: "Plan mode is not active",
		});
	});

	test("saveAndQuit writes the complete pending plan and starts a new session", async () => {
		const { body } = await armPlanReview();
		const previousSessionId = session.sessionManager.getSessionId();
		const result = await service.savePlanAndQuit("saved-plan.md");
		expect(result).toMatchObject({ saved: true, path: "saved-plan.md", exitedPlan: true, newSession: "started" });
		expect(result.sessionId).not.toBe(previousSessionId);
		expect(await Bun.file(path.join(tempDir.path(), "saved-plan.md")).text()).toBe(body);
		expect(session.getPlanModeState()).toBeUndefined();
	});

	test("saveAndQuit reports a hook-cancelled new session after saving and exiting Plan", async () => {
		const { body } = await armPlanReview();
		session.newSession = mock(async () => false);
		const result = await service.savePlanAndQuit("cancelled-plan.md");
		expect(result).toMatchObject({
			saved: true,
			path: "cancelled-plan.md",
			exitedPlan: true,
			newSession: "cancelled",
		});
		expect(await Bun.file(path.join(tempDir.path(), "cancelled-plan.md")).text()).toBe(body);
		expect(session.getPlanModeState()).toBeUndefined();
	});

	test("saveAndQuit reports a partial result when new session creation throws", async () => {
		const { body } = await armPlanReview();
		session.newSession = mock(async () => {
			throw new Error("synthetic new-session failure");
		});
		const result = await service.savePlanAndQuit("failed-plan.md");
		expect(result).toMatchObject({ saved: true, path: "failed-plan.md", exitedPlan: true, newSession: "failed" });
		expect(await Bun.file(path.join(tempDir.path(), "failed-plan.md")).text()).toBe(body);
		expect(session.getPlanModeState()).toBeUndefined();
	});

	test("saveAndQuit refuses a final symlink when the platform provides O_NOFOLLOW", async () => {
		if (!fsConstants.O_NOFOLLOW) return;
		await armPlanReview();
		const outside = path.join(tempDir.path(), "outside");
		await fs.mkdir(outside, { recursive: true });
		const target = path.join(outside, "target.md");
		await Bun.write(target, "outside content");
		const link = path.join(tempDir.path(), "linked-plan.md");
		try {
			await fs.symlink(target, link);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EACCES" || code === "EPERM" || code === "ENOTSUP") return;
			throw error;
		}
		await expect(service.savePlanAndQuit("linked-plan.md")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(await Bun.file(target).text()).toBe("outside content");
	});

	test("saveAndQuit path validation rejects absolute and traversal inputs", async () => {
		await expect(resolveStudioPlanSavePath("../escape.md", tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath("C:\\escape.md", tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath("/escape.md", tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath(".", tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath(" plans/plan.md ", tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath('"plans/plan.md"', tempDir.path())).rejects.toThrow(StudioModeError);
		await expect(resolveStudioPlanSavePath("'plans/plan.md'", tempDir.path())).rejects.toThrow(StudioModeError);
		expect((await resolveStudioPlanSavePath("./notes/plan.md", tempDir.path())).relativePath).toBe("notes/plan.md");
	});

	test("Runtime settings expose only the typed allowlist and use Settings persistence", async () => {
		const runtimeSettings = new StudioRuntimeSettingsService(session);
		expect(runtimeSettings.get(["edit.autoRepair.enabled", "extendedContext"]).values).toEqual({
			"edit.autoRepair.enabled": false,
			extendedContext: false,
		});
		await runtimeSettings.set("edit.autoRepair.enabled", true, false);
		expect(cfgEditAutoRepairEnabled.get(session.settings)).toBe(true);
		await runtimeSettings.set("edit.autoRepair.enabled", false, true);
		// A user-config write must not discard a higher-priority session override.
		expect(cfgEditAutoRepairEnabled.get(session.settings)).toBe(true);
		cfgEditAutoRepairEnabled.clearOverride(session.settings);
		expect(cfgEditAutoRepairEnabled.get(session.settings)).toBe(false);
		await expect(runtimeSettings.set("edit.autoRepair.enabled", "yes", false)).rejects.toMatchObject({
			code: "INVALID_ARGUMENT",
		});
		await expect(runtimeSettings.set("not-exposed", true, false)).rejects.toMatchObject({
			code: "INVALID_ARGUMENT",
		});
	});

	test("notes settings persist without enabling an unprepared live tool surface", async () => {
		const runtimeSettings = new StudioRuntimeSettingsService(session);
		await expect(runtimeSettings.set("compaction.experimentalContextManagement", true, false)).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
		});
		expect(await runtimeSettings.set("compaction.experimentalContextManagement", true, true)).toMatchObject({
			effectiveValue: false,
			restartRequired: true,
		});
		expect(cfgCompactionExperimentalContextManagement.get(session.settings)).toBe(false);
		expect(runtimeSettings.activation()).toMatchObject({
			configured: { "compaction.experimentalContextManagement": true },
			restartRequired: ["compaction.experimentalContextManagement"],
			sources: expect.objectContaining({ "compaction.experimentalContextManagement": "runtime" }),
		});
		cfgCompactionExperimentalContextManagement.clearOverride(session.settings);
		const restarted = new StudioRuntimeSettingsService(session);
		expect(restarted.snapshot()["compaction.experimentalContextManagement"]).toBe(true);
		expect(restarted.activation().restartRequired).toEqual([]);
		await expect(restarted.set("plan.autosaveDir", "\0bad", true)).rejects.toMatchObject({
			code: "INVALID_ARGUMENT",
		});
	});

	test("approved plans autosave once and execution receives the approved body", async () => {
		cfgPlanAutosave.override(session.settings, true);
		const directory = path.join(tempDir.path(), "saved-plans");
		cfgPlanAutosaveDir.override(session.settings, directory);
		const { body } = await armPlanReview();
		const prompted: string[] = [];
		session.prompt = mock(async (text: string) => {
			prompted.push(text);
			return true;
		});
		expect(await service.respondPlanReview("keep")).toMatchObject({ dispatched: true });
		expect(await fs.readdir(directory)).toEqual(["DEMO_PLAN.md"]);
		expect(await Bun.file(path.join(directory, "DEMO_PLAN.md")).text()).toBe(body);
		expect(prompted[0]).toContain(body);
		await expect(service.respondPlanReview("keep")).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	});

	test("autosave failure warns without rolling a committed approval back", async () => {
		const blockedDirectory = path.join(tempDir.path(), "not-a-directory");
		await Bun.write(blockedDirectory, "occupied");
		cfgPlanAutosave.override(session.settings, true);
		cfgPlanAutosaveDir.override(session.settings, blockedDirectory);
		await armPlanReview();
		const notices: string[] = [];
		const unsubscribe = session.subscribe(event => {
			if (event.type === "notice") notices.push(event.message);
		});
		session.prompt = mock(async () => true);
		try {
			expect(await service.respondPlanReview("keep")).toMatchObject({ dispatched: true });
			expect(notices).toContain("Plan autosave failed; execution can continue");
		} finally {
			unsubscribe();
		}
	});

	test("Approve and keep context preserves history and does not compact", async () => {
		const { planFilePath } = await armPlanReview();
		const compact = mock(async () => ({ summary: "unused", firstKeptEntryId: "e1", tokensBefore: 1 }));
		const reset = mock(async () => ({ droppedCount: 1 }));
		const prompted: string[] = [];
		session.compact = compact;
		session.resetSessionContext = reset;
		session.prompt = mock(async (text: string) => {
			prompted.push(text);
			return true;
		});

		const result = await service.respondPlanReview("keep");
		expect(result).toMatchObject({ decision: "keep", dispatched: true, planFilePath });
		expect(compact).toHaveBeenCalledTimes(0);
		expect(reset).toHaveBeenCalledTimes(0);
		expect(prompted[0] ?? "").toContain("History usable");
		expect(prompted[0] ?? "").toContain(planFilePath);
	});

	test("legacy approve is keep-context", async () => {
		await armPlanReview();
		const compact = mock(async () => ({ summary: "unused", firstKeptEntryId: "e1", tokensBefore: 1 }));
		session.compact = compact;
		session.prompt = mock(async () => true);
		const result = await service.respondPlanReview("approve");
		expect(result).toMatchObject({ decision: "keep", dispatched: true });
		expect(compact).toHaveBeenCalledTimes(0);
	});

	test("Approve and execute clears context without blocking worktree choices for the Studio session", async () => {
		await armPlanReview();
		const sessionId = session.sessionManager.getSessionId();
		const providerSessionId = session.sessionId;
		const worktrees = new StudioSessionWorktreesService(session);
		session.agent.appendMessage({ role: "user", content: "Planning context to clear", timestamp: Date.now() });
		const compact = spyOn(session, "compact");
		const refresh = spyOn(session, "forceHeadFold").mockResolvedValue(undefined);
		const prompted: string[] = [];
		const prompt = spyOn(session, "prompt").mockImplementation(async (text: string) => {
			prompted.push(text);
			expect(await worktrees.execute({ kind: "worktrees.session.continueHere", sessionId })).toEqual({
				continued: true,
			});
			await worktrees.ensureStartResolved();
			return true;
		});
		try {
			const result = await service.respondPlanReview("execute");
			expect(result).toMatchObject({ decision: "execute", dispatched: true });
			expect(session.messages).toEqual([]);
			expect(compact).toHaveBeenCalledTimes(0);
			expect(prompt).toHaveBeenCalledTimes(1);
			expect(session.sessionId).not.toBe(providerSessionId);
			expect(session.sessionManager.getSessionId()).toBe(sessionId);
			expect(prompted[0] ?? "").not.toContain("History usable");
		} finally {
			prompt.mockRestore();
			refresh.mockRestore();
			compact.mockRestore();
			worktrees.dispose();
		}
	});

	test("Approve and compact context distills history before the execution turn", async () => {
		const { planFilePath } = await armPlanReview();
		const compact = mock(async (_instructions?: string, options?: { internalGuidance?: string }) => {
			expect(options?.internalGuidance ?? "").toContain(planFilePath);
			return { summary: "distilled", firstKeptEntryId: "e1", tokensBefore: 12 };
		});
		const reset = mock(async () => ({ droppedCount: 1 }));
		session.compact = compact;
		session.resetSessionContext = reset;
		session.prompt = mock(async () => true);

		const result = await service.respondPlanReview("compact");
		expect(result).toMatchObject({ decision: "compact", dispatched: true, planFilePath });
		expect(compact).toHaveBeenCalledTimes(1);
		expect(reset).toHaveBeenCalledTimes(0);
	});

	test("Approve and compact context skips the execution turn when compaction is cancelled", async () => {
		await armPlanReview();
		session.compact = mock(async () => {
			throw new CompactionCancelledError();
		});
		const promptFn = mock(async () => true);
		session.prompt = promptFn;

		const result = await service.respondPlanReview("compact");
		expect(result).toMatchObject({ decision: "compact", dispatched: false, reason: "compaction_cancelled" });
		expect(promptFn).toHaveBeenCalledTimes(0);
	});

	test("Approve and compact context still executes when compaction fails", async () => {
		await armPlanReview();
		session.compact = mock(async () => {
			throw new Error("Nothing to compact (session too small)");
		});
		const promptFn = mock(async () => true);
		session.prompt = promptFn;

		const result = await service.respondPlanReview("compact");
		expect(result).toMatchObject({ decision: "compact", dispatched: true });
		expect(promptFn).toHaveBeenCalledTimes(1);
	});

	test("native review identities reject stale and duplicate approvals while one execution is pending", async () => {
		await armPlanReview();
		const review = service.reviewDetails();
		expect(review.available).toBe(true);
		await expect(
			service.executeReview({
				kind: "mode.plan.review.resolve",
				sessionId: session.sessionId,
				reviewId: "stale",
				decision: "keep",
			}),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const pending = Promise.withResolvers<boolean>();
		session.prompt = mock(() => pending.promise);
		const first = service.executeReview({
			kind: "mode.plan.review.resolve",
			sessionId: session.sessionId,
			reviewId: review.reviewId!,
			decision: "keep",
		});
		await expect(
			service.executeReview({
				kind: "mode.plan.review.resolve",
				sessionId: session.sessionId,
				reviewId: review.reviewId!,
				decision: "execute",
			}),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		pending.resolve(true);
		expect(await first).toEqual({ resolved: true });
		expect(session.prompt).toHaveBeenCalledTimes(1);
		expect(service.reviewDetails().available).toBe(false);
	});

	test("the Runtime mirror parser accepts M3 operations and rejects unknown fields", () => {
		const base = { type: "studio.request", requestId: "m3-op", runtimeEpoch: 1 };
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "session.tree.navigate", targetId: "entry-1", summarize: true },
			}).operation.kind,
		).toBe("session.tree.navigate");
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "mode.plan.review.respond", decision: "compact" },
			}).operation,
		).toMatchObject({ kind: "mode.plan.review.respond", decision: "compact" });
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "mode.plan.review.respond", decision: "execute" },
			}).operation,
		).toMatchObject({ kind: "mode.plan.review.respond", decision: "execute" });
		expect(() =>
			parseStudioRequest({ ...base, operation: { kind: "mode.plan.review.respond", decision: "maybe" } }),
		).toThrow();
		expect(() =>
			parseStudioRequest({ ...base, operation: { kind: "goal.create", objective: "ship", surprise: true } }),
		).toThrow();
	});
});
