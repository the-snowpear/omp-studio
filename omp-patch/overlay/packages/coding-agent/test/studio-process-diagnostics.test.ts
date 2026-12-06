import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { getHistoryDbPath } from "@oh-my-pi/pi-utils";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import { recordPredictionAcceptance, recordPredictionOffers } from "../src/session/session-index";
import type {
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
