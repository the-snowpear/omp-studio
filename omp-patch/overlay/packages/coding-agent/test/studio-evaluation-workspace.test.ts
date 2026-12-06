import { afterEach, expect, it, vi } from "bun:test";
import * as ai from "@oh-my-pi/pi-ai";
import type { ApiKeyResolver, AssistantMessage, AssistantMessageEventStream } from "@oh-my-pi/pi-ai";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { Settings } from "../src/config/settings";
import { ModelRegistry } from "../src/config/model-registry";
import { getJudgmentBatch, JudgmentBatch, releaseJudgmentBatches } from "../src/eval/judgment-batch-bridge";
import type { ToolSession } from "../src/tools";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import type { AgentSession } from "../src/session/agent-session";
import { StudioEvaluationWorkspaceService, evaluationPlan } from "../src/studio/services/evaluation-workspace-service";
import type {
	EvaluationNativeSnapshot,
	EvaluationResultPage,
	EvaluationWorkspaceResultMap,
	EvaluationSpec,
	RatchetEvaluationSpec,
} from "../src/studio/evaluation-workspace-protocol";
import { EvaluationRatchetRunner } from "../src/studio/services/evaluation-ratchet-runner";
afterEach(() => {
	releaseJudgmentBatches("StudioWorkspaceTest");
	vi.restoreAllMocks();
	for (const auth of auths.splice(0)) auth.close();
});
const auths: Array<{ close(): void }> = [];

it("review counts all detailed phases, including the rounded parallel wave", () => {
	const plan = evaluationPlan({
		kind: "benchmark",
		models: ["mock/a", "mock/b"],
		profile: "detailed",
		runs: 3,
		concurrency: 2,
	});
	expect(plan.requests).toBe(20);
	expect(plan.phases.map(p => [p.requests, p.concurrency, p.maxTokens])).toEqual([
		[3, 1, 512],
		[4, 2, 512],
		[3, 1, 64],
	]);
	const cache = evaluationPlan({ kind: "benchmark", models: ["mock/a"], profile: "cache", runs: 3 });
	expect(cache.requests).toBe(6);
	expect(cache.phases[0]?.maxTokens).toBe(64);
	const generation = evaluationPlan({ kind: "benchmark", models: ["mock/a"], profile: "generation" });
	expect(generation.phases[0]?.maxTokens).toBe(2048);
});

const model = buildModel({
	provider: "mock",
	id: "bench",
	api: "openai-completions",
	name: "Bench",
	baseUrl: "https://example.test",
	input: ["text"],
	reasoning: false,
	cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 128000,
	maxTokens: 4096,
});
const message = {
	role: "assistant",
	content: [{ type: "text", text: "response" }],
	stopReason: "stop",
	duration: 120,
	ttft: 30,
	usage: {
		input: 30,
		output: 20,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 50,
		cost: { input: 0.001, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.001 },
	},
} as AssistantMessage;
const makeSession = () => {
	const authStorage = createInMemoryAuthStorage();
	auths.push(authStorage);
	return {
		sessionId: "evaluation-owner",
		sessionManager: { getCwd: () => "." },
		settings: Settings.isolated(),
		modelRegistry: {
			authStorage,
			getAll: () => [model],
			getAvailable: () => [model],
			getApiKey: async () => "test-key",
			resolver: () => (() => Promise.resolve("test-key")) as unknown as ApiKeyResolver,
			hasConfiguredAuth: () => true,
		},
	} as unknown as AgentSession;
};

it("evaluation failures keep actionable domain codes and the current locale", async () => {
	vi.spyOn(EvaluationRatchetRunner, "restore").mockResolvedValue(undefined);
	const service = new StudioEvaluationWorkspaceService(makeSession());
	const previous = process.env.OMP_STUDIO_LOCALE;
	try {
		for (const [locale, selection, expired] of [
			["zh", "请至少选择一个模型。", "评测已不再驻留，请使用已保存的报告。"],
			["en", "Select at least one model", "Evaluation is no longer resident; use its saved report"],
		]) {
			process.env.OMP_STUDIO_LOCALE = locale;
			await expect(
				service.execute({ kind: "evaluation.runtime.plan", spec: { kind: "instruction", models: [] } }),
			).rejects.toMatchObject({ name: "SessionControlError", code: "INVALID_ARGUMENT", message: selection });
			await expect(
				service.execute({ kind: "evaluation.runtime.read", id: "7d843df1-05ee-4456-8e18-a62e0049304c" }),
			).rejects.toMatchObject({ name: "SessionControlError", code: "CAPABILITY_UNAVAILABLE", message: expired });
		}
	} finally {
		service.dispose();
		if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
		else process.env.OMP_STUDIO_LOCALE = previous;
	}
});

async function settle(service: StudioEvaluationWorkspaceService, id: string) {
	for (let i = 0; i < 100; i++) {
		const result = (await service.execute({ kind: "evaluation.runtime.read", id })) as EvaluationNativeSnapshot;
		if (["completed", "failed", "cancelled", "partial"].includes(result.state)) return result;
		await Bun.sleep(5);
	}
	throw new Error("Native evaluation did not settle");
}
it("evaluation planning and execution bind the native account position to a stable credential", async () => {
	const session = makeSession();
	const auth = session.modelRegistry.authStorage;
	for (const email of ["one@example.test", "two@example.test"])
		await auth.credentials.upsert("mock", {
			type: "oauth",
			access: email,
			refresh: email,
			expires: Date.now() + 3600000,
			email,
		});
	const selected = auth.oauth.accounts("mock")[1]!;
	const account = { account: 2, credentialIds: { mock: selected.credentialId } };
	const access = vi.spyOn(auth.oauth, "accessById").mockImplementation(async (_provider, credentialId) => ({
		ok: true,
		credentialId,
		accessToken: "selected",
		apiKey: "selected",
	}));
	const fallback = vi.spyOn(session.modelRegistry, "resolver");
	let requests = 0;
	const service = new StudioEvaluationWorkspaceService(session, {
		streamSimple: (_model, _context, options) => {
			const iterator = (async function* () {
				if (typeof options?.apiKey !== "function") throw new Error("Missing native selected resolver");
				expect(await options.apiKey({ error: undefined, lastChance: false })).toBe("selected");
				requests++;
				yield { type: "done", message };
			})();
			return Object.assign(iterator, { result: async () => message }) as unknown as AssistantMessageEventStream;
		},
	});
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a91";
	const spec = { kind: "benchmark" as const, models: ["mock/bench"], profile: "chat" as const, runs: 1, account };
	try {
		await service.execute({ kind: "evaluation.runtime.plan", spec });
		expect(access).not.toHaveBeenCalled();
		await service.execute({ kind: "evaluation.runtime.start", id, title: "Account", spec });
		expect((await settle(service, id)).state).toBe("completed");
		expect(requests).toBe(1);
		expect(access.mock.calls.every(([, credentialId]) => credentialId === selected.credentialId)).toBe(true);
		expect(fallback).not.toHaveBeenCalled();
		await auth.credentials.removeById("mock", auth.oauth.accounts("mock")[0]!.credentialId);
		await expect(service.execute({ kind: "evaluation.runtime.plan", spec })).rejects.toThrow("account");
		expect(requests).toBe(1);
	} finally {
		service.dispose();
	}
});

it("runs native detailed workloads, publishes progress and retains every measured phase", async () => {
	const outputs: number[] = [];
	const service = new StudioEvaluationWorkspaceService(makeSession(), {
		streamSimple: (_model, _context, options) => {
			outputs.push(options!.maxTokens!);
			return Object.assign(
				(async function* () {
					yield { type: "text_delta", delta: "response" };
					yield { type: "done", message };
				})(),
				{ result: async () => message },
			) as unknown as AssistantMessageEventStream;
		},
	});
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a88";
	let revisions = 0;
	service.subscribe(() => revisions++);
	try {
		await service.execute({
			kind: "evaluation.runtime.start",
			id,
			title: "Parity",
			spec: { kind: "benchmark", models: ["mock/bench"], profile: "detailed", runs: 1, concurrency: 2 },
		});
		const result = await settle(service, id);
		expect(result.state).toBe("completed");
		expect(outputs).toEqual([512, 512, 512, 64]);
		expect(result.completed).toBe(4);
		expect(result.metrics[0]?.metrics["parallel.aggregateTps"]).toBeNumber();
		const page = (await service.execute({ kind: "evaluation.runtime.rows", id })) as EvaluationResultPage;
		expect(page.rows.map(r => r.phase)).toEqual(["single", "parallel", "parallel", "prefill"]);
		expect(revisions).toBeGreaterThan(1);
		const lateCancel = (await service.execute({
			kind: "evaluation.runtime.control",
			id,
			action: "cancel",
		})) as EvaluationNativeSnapshot;
		expect(lateCancel.state).toBe("completed");
	} finally {
		service.dispose();
	}
});
it("cancelling instruction work aborts the native request instead of scheduling another turn", async () => {
	let requestSignal: AbortSignal | undefined;
	const service = new StudioEvaluationWorkspaceService(makeSession(), {
		streamSimple: (_model, _context, options) => {
			requestSignal = options!.signal;
			return Object.assign(
				(async function* () {
					await new Promise<void>((_, reject) =>
						options!.signal!.addEventListener("abort", () => reject(new Error("cancelled")), { once: true }),
					);
					yield { type: "done", message };
				})(),
				{ result: async () => message },
			) as unknown as AssistantMessageEventStream;
		},
	});
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a89";
	try {
		await service.execute({
			kind: "evaluation.runtime.start",
			id,
			title: "Cancel",
			spec: { kind: "instruction", models: ["mock/bench"], turns: 5 },
		});
		for (let i = 0; !requestSignal && i < 50; i++) await Bun.sleep(5);
		await service.execute({ kind: "evaluation.runtime.control", id, action: "cancel" });
		expect(requestSignal?.aborted).toBe(true);
		expect((await settle(service, id)).state).toBe("cancelled");
	} finally {
		service.dispose();
	}
});

for (const [spec, requests] of [
	[{ kind: "wm-bench", models: ["mock/bench"], max: 32, refine: 1 }, 4],
	[{ kind: "size-bench", models: ["mock/bench"], probes: 6, probeConcurrency: 1 }, 12],
] satisfies [EvaluationSpec, number][]) {
	it(`${spec.kind} plans native probes and cancels the active stream and queued probes`, async () => {
		const started = Promise.withResolvers<AbortSignal>();
		let requestsStarted = 0;
		const service = new StudioEvaluationWorkspaceService(makeSession(), {
			streamSimple: (_model, _context, options) => {
				requestsStarted++;
				const signal = options!.signal!;
				return Object.assign(
					(async function* () {
						const cancelled = Promise.withResolvers<void>();
						signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
						started.resolve(signal);
						await cancelled.promise;
						yield { type: "done", message };
					})(),
					{ result: async () => message },
				) as unknown as AssistantMessageEventStream;
			},
		});
		const id = crypto.randomUUID();
		try {
			const plan = await service.execute({ kind: "evaluation.runtime.plan", spec });
			expect(plan).toMatchObject({ requests, resolvedModels: ["mock/bench"] });
			await service.execute({ kind: "evaluation.runtime.start", id, title: spec.kind, spec });
			const signal = await started.promise;
			await service.execute({ kind: "evaluation.runtime.control", id, action: "cancel" });
			expect(signal.aborted).toBe(true);
			expect(await settle(service, id)).toMatchObject({ state: "cancelled", completed: 0, failed: 0 });
			expect(requestsStarted).toBe(1);
		} finally {
			service.dispose();
		}
	});
}

it("missing evaluation reports and verified patches have distinct localized errors", async () => {
	const id = "7d843df1-05ee-4456-8e18-a62e0049304c";
	const runner = {
		spec: { kind: "ratchet", flow: "missing-export" },
		read: async () => ({
			state: "completed",
			completed: 0,
			total: 0,
			failed: 0,
			cost: 0,
			metrics: [],
			detail: {},
			rows: [],
			report: undefined,
		}),
		patch: async () => undefined,
		stop: () => {},
	} as unknown as EvaluationRatchetRunner;
	vi.spyOn(EvaluationRatchetRunner, "restore").mockResolvedValue(runner);
	const service = new StudioEvaluationWorkspaceService(makeSession());
	const previous = process.env.OMP_STUDIO_LOCALE;
	try {
		for (const [locale, report, patch] of [
			["zh", "没有可用的评估报告。", "没有可用的已验证最佳版本补丁。"],
			["en", "No evaluation report is available", "No verified best-version patch is available"],
		]) {
			process.env.OMP_STUDIO_LOCALE = locale;
			await expect(service.execute({ kind: "evaluation.runtime.report", id })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE",
				message: report,
			});
			await expect(service.execute({ kind: "evaluation.runtime.patch", id })).rejects.toMatchObject({
				code: "CAPABILITY_UNAVAILABLE",
				message: patch,
			});
		}
	} finally {
		service.dispose();
		if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
		else process.env.OMP_STUDIO_LOCALE = previous;
	}
});

it("exports one JSON snapshot across report chunks and refreshes the next export", async () => {
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a92";
	const spec: RatchetEvaluationSpec = {
		kind: "ratchet",
		flow: "export",
		objective: "Retain native evidence",
		cases: [],
		harness: [],
		change: [],
		offLimits: [],
		command: "",
		cohorts: {},
		metric: "quality",
		direction: "higher",
	};
	const data = { version: 1, evidence: '结果\\n"'.repeat(24000) };
	const firstReport = { toJSON: vi.fn(() => data) };
	const nextData = { version: 2, evidence: "final evidence" };
	const nextReport = { toJSON: vi.fn(() => nextData) };
	let report = firstReport;
	const read = vi.fn(async () => ({
		state: "completed" as const,
		completed: 1,
		total: 1,
		failed: 0,
		cost: 0,
		metrics: [],
		detail: {},
		rows: [],
		report,
	}));
	const runner = { spec, read, stop: () => {} } as unknown as EvaluationRatchetRunner;
	vi.spyOn(EvaluationRatchetRunner, "restore").mockResolvedValue(runner);
	const service = new StudioEvaluationWorkspaceService(makeSession());
	try {
		const first = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(first.text.length).toBe(48000);
		expect(read).toHaveBeenCalledTimes(1);
		// A background refresh must not splice a newer report into an export already in flight.
		report = nextReport;
		await service.execute({ kind: "evaluation.runtime.read", id });
		let text = first.text;
		for (let offset = first.nextOffset; offset < first.total;) {
			const page = (await service.execute({
				kind: "evaluation.runtime.report",
				id,
				offset,
			})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
			expect(page.total).toBe(first.total);
			expect(page.text.length).toBeLessThanOrEqual(48000);
			expect(page.nextOffset).toBeGreaterThan(offset);
			text += page.text;
			offset = page.nextOffset;
		}
		expect(text).toBe(JSON.stringify(data, null, 2));
		expect(firstReport.toJSON).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledTimes(2);
		// The serialized JSON cache is released once the final chunk is served; each new export re-serializes cleanly.
		for (let i = 0; i < 2; i++) {
			const latest = (await service.execute({
				kind: "evaluation.runtime.report",
				id,
				offset: 0,
			})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
			expect(JSON.parse(latest.text)).toEqual(nextData);
		}
		expect(nextReport.toJSON).toHaveBeenCalledTimes(2);

		// Out-of-bounds and negative offsets clamp cleanly without negative lengths or tail slicing.
		const expectedText = JSON.stringify(nextData, null, 2);
		const pastEnd = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
			offset: expectedText.length + 500,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(pastEnd).toEqual({ text: "", nextOffset: expectedText.length, total: expectedText.length });
		const negative = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
			offset: -12,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(negative).toEqual({ text: expectedText, nextOffset: expectedText.length, total: expectedText.length });
	} finally {
		service.dispose();
	}
});

it("serializes concurrent ratchet refreshes without overwriting newer reports during export", async () => {
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a93";
	const spec: RatchetEvaluationSpec = {
		kind: "ratchet",
		flow: "race",
		objective: "Avoid torn snapshots",
		cases: [],
		harness: [],
		change: [],
		offLimits: [],
		command: "",
		cohorts: {},
		metric: "quality",
		direction: "higher",
	};
	const firstRead = Promise.withResolvers<void>();
	let calls = 0;
	const read = vi.fn(async () => {
		const call = ++calls;
		if (call === 2) await firstRead.promise;
		return {
			state: "completed" as const,
			completed: call,
			total: 3,
			failed: 0,
			cost: 0,
			metrics: [],
			detail: {},
			rows: [],
			report: { version: call, body: "x".repeat(60000) },
		};
	});
	const runner = { spec, read, stop: () => {} } as unknown as EvaluationRatchetRunner;
	vi.spyOn(EvaluationRatchetRunner, "restore").mockResolvedValue(runner);
	const service = new StudioEvaluationWorkspaceService(makeSession());
	try {
		const chunk0 = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		// Trigger overlapping refreshes while the chunked export is still in flight.
		const refreshA = service.execute({ kind: "evaluation.runtime.read", id });
		const refreshB = service.execute({ kind: "evaluation.runtime.read", id });
		firstRead.resolve();
		await Promise.all([refreshA, refreshB]);
		const chunk1 = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
			offset: chunk0.nextOffset,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(JSON.parse(chunk0.text + chunk1.text)).toEqual({ version: 1, body: "x".repeat(60000) });

		// A fresh export after concurrent refreshes observes the newest coalesced snapshot (never the older call 2).
		const fresh0 = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
			offset: 0,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		const fresh1 = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
			offset: fresh0.nextOffset,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(JSON.parse(fresh0.text + fresh1.text).version).toBeGreaterThanOrEqual(3);
	} finally {
		firstRead.resolve();
		service.dispose();
	}
});

it("judgment polling appends new pages without idle revisions or consuming the native cursor", async () => {
	const settings = Settings.isolated({ modelRoles: { judge: "mock/bench" } });
	const auth = createInMemoryAuthStorage();
	auths.push(auth);
	auth.keys.setRuntime("mock", "test-key");
	const registry = new ModelRegistry(auth, "/nonexistent/evaluation.yml");
	const remaining = Promise.withResolvers<void>();
	let requests = 0;
	const pages = vi.spyOn(JudgmentBatch.prototype, "readItems");
	vi.spyOn(registry, "getAvailable").mockReturnValue([model]);
	vi.spyOn(ai, "completeSimple").mockImplementation(async () => {
		if (++requests > 51) await remaining.promise;
		const reply = {
			...message,
			model: "bench",
			provider: "mock",
			api: "openai-completions",
			content: [{ type: "text", text: "correct: yes" }],
		} as AssistantMessage;
		return reply;
	});
	const tools = {
		settings,
		modelRegistry: registry,
		getSessionId: () => "evaluation-owner",
		getAgentId: () => "StudioWorkspaceTest",
	} as unknown as ToolSession;
	const session = {
		...makeSession(),
		settings,
		modelRegistry: registry,
		studioToolSession: tools,
	} as unknown as AgentSession;
	const service = new StudioEvaluationWorkspaceService(session);
	const id = "2ca83f12-a51e-4a29-9b28-9ec567045a90";
	let notifications = 0;
	service.subscribe(() => notifications++);
	try {
		await service.execute({
			kind: "evaluation.runtime.start",
			id,
			title: "Bulk",
			spec: {
				kind: "judgment",
				items: Array.from({ length: 61 }, (_, key) => ({ key, state: `unique item ${key}` })),
				questions: { correct: { type: "bool", instructions: "Is it correct?" } },
				concurrency: 8,
				retries: 0,
			},
		});
		let partial: EvaluationNativeSnapshot | undefined;
		for (let i = 0; i < 100; i++) {
			partial = (await service.execute({ kind: "evaluation.runtime.read", id })) as EvaluationNativeSnapshot;
			if (partial.completed === 51) break;
			await Bun.sleep(5);
		}
		expect(partial?.completed).toBe(51);
		expect(partial?.metrics[0]?.metrics.answered).toBe(51);
		const revision = partial!.revision,
			emissions = notifications;
		await Bun.sleep(650);
		const idle = (await service.execute({ kind: "evaluation.runtime.read", id })) as EvaluationNativeSnapshot;
		expect(idle.revision).toBe(revision);
		expect(notifications).toBe(emissions);
		expect(pages.mock.calls.map(([offset]) => offset)).toEqual([0, 50]);
		const before = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(JSON.parse(before.text).items).toHaveLength(51);

		remaining.resolve();
		const result = await settle(service, id);
		expect(result.state).toBe("completed");
		expect(result.error).toBeUndefined();
		expect(result.completed).toBe(61);
		expect(result.metrics[0]?.metrics.answered).toBe(61);
		expect(result.metrics[0]?.metrics.mean).toBeGreaterThan(0.5);
		expect(result.cost).toBeCloseTo(0.061);
		expect(pages.mock.calls.map(([offset]) => offset)).toEqual([0, 50, 51]);
		const rows = (await service.execute({
			kind: "evaluation.runtime.rows",
			id,
			offset: 50,
			limit: 50,
		})) as EvaluationResultPage;
		expect(rows.total).toBe(61);
		expect(rows.rows).toHaveLength(11);
		const after = (await service.execute({
			kind: "evaluation.runtime.report",
			id,
		})) as EvaluationWorkspaceResultMap["evaluation.runtime.report"];
		expect(JSON.parse(after.text).items).toHaveLength(61);
		const batch = getJudgmentBatch(String(result.detail.id), tools)!;
		expect(await batch.drain(0, undefined)).toHaveLength(61);
	} finally {
		remaining.resolve();
		service.dispose();
	}
});
