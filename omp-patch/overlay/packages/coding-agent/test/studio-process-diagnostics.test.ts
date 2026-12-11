import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { walPath } from "../src/perf/wal";
import { StudioSettingsRegistryService } from "../src/studio/services/settings-registry-service";
import type { StudioAccountStatusService } from "../src/studio/services/account-status-service";
import { cfgDevPerfSampling } from "../src/perf/settings";
import { getHistoryDbPath, getPerfDir } from "@oh-my-pi/pi-utils";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import { recordPredictionAcceptance, recordPredictionOffers } from "../src/session/session-index";
import type {
	PerfSamplingReport,
	ProcessCaptureResult,
	ProcessDiagnosticsStatus,
} from "../src/studio/generated/contracts/process-diagnostics";
import { StudioMediaFiles } from "../src/studio/services/media-files";
import { StudioProcessDiagnosticsService } from "../src/studio/services/process-diagnostics-service";
import { validateWorkbenchOperation } from "../src/studio/workbench-protocol";
import { useTempAgentDir } from "./helpers/session-dirs-3";

describe("Studio process diagnostics", () => {
	const dirs = useTempAgentDir("studio-process-diagnostics-");
	const sessionId = "current-session";
	const read = { kind: "diagnostics.debug.status", sessionId } as const;

	it("reports global and environment policy without opening a credential store", async () => {
		const previous = process.env.OMP_AUTH_ENCRYPT;
		try {
			delete process.env.OMP_AUTH_ENCRYPT;
			const config = path.join(dirs.dir, "config.yml");
			const contents = "auth:\n  encrypt: false\n  broker:\n    token: confidential-fixture\n";
			await Bun.write(config, contents);
			const settings = (await Settings.loadReadOnly({ agentDir: dirs.dir })).overlay({ "auth.encrypt": true });
			const service = new StudioProcessDiagnosticsService({ sessionId, settings } as AgentSession);
			const base = (await service.execute(read)) as ProcessDiagnosticsStatus;
			expect(base).toMatchObject({
				platform: process.platform,
				captures: [],
				unavailableReason: "artifact-channel",
				authEncryption: { mode: "off", source: "global", keychainAvailable: false },
			});
			expect(JSON.stringify(base)).not.toContain("confidential-fixture");
			expect(await Bun.file(getHistoryDbPath(dirs.dir)).exists()).toBe(false);
			expect(await Bun.file(path.join(dirs.dir, "agent.db")).exists()).toBe(false);
			process.env.OMP_AUTH_ENCRYPT = "1";
			expect(await service.execute(read)).toMatchObject({ authEncryption: { mode: "on", source: "environment" } });
			expect(await Bun.file(config).text()).toBe(contents);
		} finally {
			if (previous === undefined) delete process.env.OMP_AUTH_ENCRYPT;
			else process.env.OMP_AUTH_ENCRYPT = previous;
		}
	});

	it("captures Runtime-only diagnostics through the private media channel", async () => {
		const settings = Settings.isolated();
		const runtime = { sessionId, settings } as AgentSession;
		const media = path.join(dirs.dir, "private-media");
		const service = new StudioProcessDiagnosticsService(runtime, new StudioMediaFiles(media));
		const status = (await service.execute(read)) as ProcessDiagnosticsStatus;
		expect(status.captures).toContain("memory");
		for (const kind of status.captures) {
			const operation = {
				kind: "diagnostics.debug.capture",
				sessionId,
				capture: { kind, ...(kind === "profile" && { seconds: 1 }) },
			};
			validateWorkbenchOperation(operation);
			const result = (await service.execute(operation)) as ProcessCaptureResult;
			const file = Bun.file(
				path.join(
					media,
					"outputs",
					createHash("sha256").update(sessionId).digest("hex"),
					result.asset.artifactId + ".bin",
				),
			);
			expect(result.asset).toMatchObject({ mimeType: "application/json", kind: "export", bytes: file.size });
			const report = await file.json();
			if (kind === "profile") expect(Array.isArray(report.nodes)).toBe(true);
			else expect(report).toMatchObject({ memory: { process: { rss: expect.any(Number) } } });
		}
		const input = { kind: "diagnostics.debug.capture", sessionId, capture: { kind: "profile", seconds: 1 } };
		expect(() => validateWorkbenchOperation({ ...input, pid: 1 })).not.toThrow();
		expect(() =>
			validateWorkbenchOperation({ ...input, capture: { ...input.capture, path: "test.json" } }),
		).not.toThrow();
		expect(() => validateWorkbenchOperation({ ...input, capture: { ...input.capture, seconds: 21 } })).toThrow();
	});

	it("reads every hourly stall and true CPU leaves, then exports a private anonymized asset", async () => {
		const settings = Settings.isolated();
		const media = path.join(dirs.dir, "perf-output");
		const service = new StudioProcessDiagnosticsService(
			{ sessionId, settings } as AgentSession,
			new StudioMediaFiles(media),
		);
		const read = { kind: "diagnostics.perf.read", sessionId, days: 2 } as const;
		expect(await service.execute(read)).toMatchObject({ enabled: false, sampleCount: 0, eventLoopStalls: [] });
		const registry = new StudioSettingsRegistryService(service.session, {} as StudioAccountStatusService);
		const refusal = registry.read().items.find(item => item.id === "providers.anthropic.dumpRefusals");
		expect(refusal).toMatchObject({ defaultValue: false, warning: expect.any(String) });
		await registry.execute({
			kind: "settings.value.set",
			sessionId,
			id: "dev.perfSampling",
			scope: "session",
			value: true,
		});
		expect(cfgDevPerfSampling.get(settings)).toBe(true);
		const now = Date.now(),
			hour = Math.floor(now / 3_600_000) * 3_600_000;
		const dir = getPerfDir();
		const rows = [0, 1].map(i => ({
			v: 1,
			pid: 1,
			thread: i ? "private-worker" : "main",
			build: "private-build",
			at: hour - i * 3_600_000,
			wallMs: 1000,
			busyMs: 100,
			stacks: { "outer (/private/user/account.ts:12);hotFunction (node_modules/private-module/index.js:4)": 50_000 },
			stalls: Array.from({ length: 15 }, (_, j) => ({
				at: hour - i * 3_600_000 + j,
				ms: 50 + j,
				cause: "private customer",
				stack: "private-tool",
			})),
		}));
		await Bun.write(walPath(dir, 1, now), rows.map(row => JSON.stringify(row)).join("\n") + "\n");
		const result = (await service.execute(read)) as PerfSamplingReport;
		expect(result).toMatchObject({
			enabled: true,
			days: 2,
			sampleCount: 2,
			summary: { totalStalls: 30, maxLagMs: 64, avgLagMs: 57 },
		});
		expect(result.cpuHotspots[0]).toMatchObject({ name: "hotFunction", selfMs: 100, totalMs: 100, share: 0.5 });
		expect(result.eventLoopStalls.map(b => [b.stallCount, b.p95LagMs, b.maxLagMs])).toEqual([
			[15, 64, 64],
			[15, 64, 64],
		]);
		expect(JSON.stringify(result)).not.toMatch(/private-|private\/user|private customer/);
		const op = { kind: "diagnostics.perf.export", sessionId, days: 2, anonymize: true } as const;
		validateWorkbenchOperation(op);
		expect(() => validateWorkbenchOperation({ ...op, anonymize: false })).toThrow();
		const exported = (await service.execute(op)) as ProcessCaptureResult;
		expect(exported.kind).toBe("perf");
		const artifact = Bun.file(
			path.join(media, "outputs", createHash("sha256").update(sessionId).digest("hex"), exported.id + ".bin"),
		);
		const content = await artifact.text();
		expect(createHash("sha256").update(content).digest("hex")).toBe(exported.asset.sha256);
		expect(content).not.toMatch(/hotFunction|private|bucketAt|current-session|node_modules/);
		expect(JSON.parse(content).eventLoopStalls.map((b: { hourOffset: number }) => b.hourOffset)).toEqual([0, 1]);
	});

	it("uses the CLI prediction journal for the numerator and denominator", async () => {
		const offers = recordPredictionOffers("/source.jsonl", "source", "turn", ["one", "two", "three"]);
		recordPredictionAcceptance(offers![0]!);
		recordPredictionAcceptance(offers![0]!);
		const service = new StudioProcessDiagnosticsService({ sessionId, settings: Settings.isolated() } as AgentSession);
		expect(await service.execute(read)).toMatchObject({
			predictions: { source: "native-history", offered: 3, accepted: 1 },
		});
	});
});
