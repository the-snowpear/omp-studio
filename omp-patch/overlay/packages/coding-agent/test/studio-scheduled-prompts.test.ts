import { describe, expect, test, spyOn, afterEach, vi } from "bun:test";
import type { AgentSession } from "../src/session/agent-session";
import type { SessionEntry } from "../src/session/session-entries";
import { PromptScheduler, type ScheduledPromptsEntryData } from "../src/session/scheduled-prompts";
import { StudioScheduledPromptsService } from "../src/studio/services/scheduled-prompts-service";
import { createSessionSlot } from "../src/studio/host/session-recreate";
import { createStudioMainWorkerSupervisor } from "../src/studio/host/worker-supervisor";
import type { StudioHostRuntime } from "../src/studio/host/bootstrap";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Settings } from "../src/config/settings";
import { StudioWorkbenchService } from "../src/studio/services/workbench-service";
import { StudioProcessDiagnosticsService } from "../src/studio/services/process-diagnostics-service";
import { StudioMaintenanceService } from "../src/studio/services/maintenance-service";
import { StudioMediaFiles } from "../src/studio/services/media-files";

function idleWorkbench(): StudioWorkbenchService {
	const idle = { running: false };
	return {
		hasActiveWork: StudioWorkbenchService.prototype.hasActiveWork,
		processDiagnostics: idle,
		liveAudio: idle,
		skillshare: idle,
		modelAuth: { isBusy: () => false },
		disassembler: idle,
		agentBtw: idle,
		benchmarks: idle,
		evaluations: idle,
		media: idle,
		prediction: idle,
		portability: idle,
		compression: idle,
		worktrees: idle,
		queuedCompaction: idle,
		ratchet: idle,
		maintenance: idle,
		runtimeFeatures: { mcpAuth: idle },
		judgments: idle,
		managedBrowser: idle,
		browserObservation: idle,
		computerObservation: idle,
		computerWorkspace: idle,
	} as unknown as StudioWorkbenchService;
}

function fixture(now = Date.now()) {
	let entries: SessionEntry[] = [];
	let timer: (() => void) | undefined;
	const delivered: string[] = [];
	const scheduler = new PromptScheduler({
		entries: () => entries,
		persist: (data: ScheduledPromptsEntryData) => {
			entries = [{ type: "custom", customType: "scheduled_prompts", data } as SessionEntry];
		},
		deliver: async prompt => {
			delivered.push(prompt.text);
			return "done";
		},
		clock: {
			now: () => now,
			setTimer: fire => {
				timer = fire;
				return () => {
					timer = undefined;
				};
			},
		},
	});
	const session = {
		sessionId: "scheduled-session",
		scheduledPrompts: scheduler,
		resolveRateLimitResetAt: async () => now + 60_000,
	} as unknown as AgentSession;
	return {
		session,
		scheduler,
		service: new StudioScheduledPromptsService(session),
		delivered,
		advance: async (milliseconds: number) => {
			now += milliseconds;
			timer?.();
			await Promise.resolve();
			await Promise.resolve();
		},
	};
}

afterEach(() => {
	spyOn(Date, "now").mockRestore();
});

describe("Studio scheduled prompts", () => {
	test("duration, local clock and reset use native semantics and cancelling a duplicate body keeps the other identity", async () => {
		const now = new Date(2026, 10, 1, 12, 0).getTime();
		spyOn(Date, "now").mockReturnValue(now);
		const { service } = fixture(now);
		await service.add("scheduled-session", { kind: "duration", value: "2h30m" }, "same text");
		await service.add("scheduled-session", { kind: "clock", value: "14:05" }, "same text");
		const result = await service.add("scheduled-session", { kind: "reset" }, "after reset");
		expect(result.prompts.map(row => row.dueAt)).toEqual([
			now + 90_000,
			new Date(2026, 10, 1, 14, 5).getTime(),
			now + 9_000_000,
		]);
		expect(service.cancel("scheduled-session", 2).prompts.map(row => row.id)).toEqual([3, 1]);
		expect(service.cancelAll("scheduled-session").prompts).toEqual([]);
	});

	test("overdue persisted prompts send on resume, not while stopped", async () => {
		const { scheduler, service, delivered, advance } = fixture();
		await service.add("scheduled-session", "1s", "resume this task");
		await advance(2000);
		expect(delivered).toEqual([]);
		scheduler.reload();
		scheduler.start();
		await advance(0);
		expect(delivered).toEqual(["resume this task"]);
		expect(service.list("scheduled-session").prompts).toEqual([]);
		scheduler.stop();
	});

	test("a rate-limit lookup cannot schedule into a different session after a switch", async () => {
		const { session, service } = fixture();
		const reset = Promise.withResolvers<number | undefined>();
		session.resolveRateLimitResetAt = () => reset.promise;
		const adding = service.add("scheduled-session", "reset", "old session draft");
		Object.defineProperty(session, "sessionId", { value: "new-session" });
		reset.resolve(Date.now() + 60_000);
		await expect(adding).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(session.scheduledPrompts.prompts).toEqual([]);
	});

	test("an idle worker stays live past its recycle deadline while a scheduled prompt is pending", async () => {
		const { session, scheduler } = fixture();
		let disposed = false;
		Object.assign(session, {
			subscribe: () => () => {},
			dispose: async () => {
				disposed = true;
			},
		});
		scheduler.add("future", Date.now() + 3600_000);
		const runtime = {
			services: {
				live: { state: () => ({ status: "off" }) },
				idleMaintenance: { keepWorkerLive: () => false },
				interaction: { pending: () => undefined },
				jobs: { list: () => [] },
				workbench: idleWorkbench(),
			},
		} as unknown as StudioHostRuntime;
		vi.useFakeTimers();
		const supervisor = createStudioMainWorkerSupervisor(createSessionSlot(session), runtime, {
			workerIdleSleepMs: 5,
			workerIdleRecycleMs: 10,
		});
		try {
			vi.advanceTimersByTime(35);
			await Promise.resolve();
			expect(supervisor.residency()).toBe("active");
			expect(disposed).toBe(false);
		} finally {
			await supervisor.dispose();
			vi.useRealTimers();
		}
	});

	test.each(["diagnostics", "maintenance"] as const)(
		"an idle worker retains active %s work and recycles after it completes",
		async kind => {
			const { session } = fixture();
			const root = await mkdtemp(join(tmpdir(), "studio-idle-capture-"));
			let disposed = false;
			Object.assign(session, {
				settings: Settings.isolated(),
				isStreaming: false,
				isCompacting: false,
				subscribe: () => () => {},
				sessionManager: {
					getSessionId: () => session.sessionId,
					ensureOnDisk: async () => {},
					flush: async () => {},
				},
				dispose: async () => {
					disposed = true;
				},
			});
			const files = new StudioMediaFiles(root);
			const workbench = idleWorkbench();
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const output = files.outputBytes.bind(files);
			const delayedOutput = spyOn(files, "outputBytes").mockImplementation(async (...args) => {
				entered.resolve();
				await release.promise;
				return output(...args);
			});
			let operation: Promise<unknown>;
			if (kind === "diagnostics") {
				const service = new StudioProcessDiagnosticsService(session, files);
				Object.assign(workbench, { processDiagnostics: service });
				operation = service.execute({
					kind: "diagnostics.debug.capture",
					sessionId: session.sessionId,
					capture: { kind: "memory" },
				});
			} else {
				const service = new StudioMaintenanceService(session, files);
				Object.assign(workbench, { maintenance: service });
				session.exportToHtml = async file => {
					entered.resolve();
					await release.promise;
					await Bun.write(file!, "<!doctype html><title>Session export</title>");
					return file!;
				};
				operation = service.execute({
					kind: "maintenance.session.export",
					sessionId: session.sessionId,
					format: "html",
				});
			}
			const runtime = {
				services: {
					live: { state: () => ({ status: "off" }) },
					idleMaintenance: { keepWorkerLive: () => false },
					interaction: { pending: () => undefined },
					jobs: { list: () => [] },
					workbench,
				},
			} as unknown as StudioHostRuntime;
			vi.useFakeTimers();
			const supervisor = createStudioMainWorkerSupervisor(createSessionSlot(session), runtime, {
				workerIdleSleepMs: 5,
				workerIdleRecycleMs: 10,
			});
			try {
				await entered.promise;
				expect(workbench.hasActiveWork()).toBe(true);
				vi.advanceTimersByTime(35);
				await Promise.resolve();
				expect(supervisor.residency()).toBe("active");
				expect(disposed).toBe(false);
				release.resolve();
				await operation;
				expect(workbench.hasActiveWork()).toBe(false);
				const sleeping = Promise.withResolvers<void>();
				const dormant = Promise.withResolvers<void>();
				supervisor.onChange(() => {
					if (supervisor.residency() === "sleeping") sleeping.resolve();
					if (supervisor.residency() === "dormant") dormant.resolve();
				});
				vi.advanceTimersByTime(5);
				await sleeping.promise;
				vi.advanceTimersByTime(5);
				await dormant.promise;
				expect(supervisor.residency()).toBe("dormant");
				expect(disposed).toBe(true);
			} finally {
				release.resolve();
				await operation;
				delayedOutput.mockRestore();
				await supervisor.dispose();
				vi.useRealTimers();
				await rm(root, { recursive: true, force: true });
			}
		},
	);
});
