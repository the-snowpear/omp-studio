import { readLocalAuthEncryptionPolicy, readPersistedAuthSettings } from "@oh-my-pi/pi-ai/auth-broker/discover";
import { credentialVaultAvailable } from "@oh-my-pi/pi-ai/auth/credential-cipher";
import { Session } from "node:inspector/promises";
import { DEFAULT_PROFILE_SECONDS } from "../../debug/debug-request";
import { captureCpuProfile, collectMemoryStats } from "../../debug/profiler";
import { collectSystemInfo } from "../../debug/system-info";
import { PERF_REPORT_DAYS, readPerfReport } from "../../perf/report";
import { cfgDevPerfSampling } from "../../perf/settings";
import { abortAndRetryRequest } from "./request-diagnostics-service";
import type { AgentSession } from "../../session/agent-session";
import { readPredictionCounts } from "../../session/session-index";
import type {
	PerfSamplingReport,
	ProcessCaptureResult,
	ProcessCaptureKind,
	ProcessDiagnosticsOperation,
	ProcessDiagnosticsStatus,
} from "../generated/contracts/process-diagnostics";
import { runtimeText } from "../locale";
import { StudioMediaFiles } from "./media-files";
import { SessionControlError } from "./session-control-service";

function publicHotspot(frame: string): string {
	// A profile frame can be a full URL, path, eval source or user-defined function name.
	const start = frame.lastIndexOf(" (");
	const name = start >= 0 ? frame.slice(0, start) : frame;
	return /^[A-Za-z_$][A-Za-z0-9_$.#]{0,63}$/u.test(name) &&
		!/^(sk[-_]|gh[pousr]_|github_pat_|AKIA|ASIA|eyJ)/iu.test(name)
		? name
		: "(anonymous)";
}

async function readSampling(session: AgentSession, days: number): Promise<PerfSamplingReport> {
	const report = await readPerfReport(days);
	const stalls = report?.stalls;
	const busyMs = report?.threads.reduce((sum, thread) => sum + thread.busyMs, 0) ?? 0;
	return {
		enabled: cfgDevPerfSampling.get(session.settings),
		days,
		sampleCount: report?.threads.reduce((sum, thread) => sum + thread.windows, 0) ?? 0,
		summary: {
			totalStalls: stalls?.count ?? 0,
			maxLagMs: stalls?.worst[0]?.ms ?? 0,
			avgLagMs: stalls?.count ? stalls.totalMs / stalls.count : 0,
		},
		cpuHotspots:
			report?.bySelf.map(({ frame, selfMs, totalMs }) => ({
				name: publicHotspot(frame),
				selfMs,
				totalMs,
				share: busyMs > 0 ? Math.min(1, selfMs / busyMs) : 0,
			})) ?? [],
		eventLoopStalls:
			stalls?.byHour.map(hour => ({
				bucketAt: new Date(hour.at).toISOString(),
				maxLagMs: hour.maxMs,
				p95LagMs: hour.p95Ms,
				stallCount: hour.count,
			})) ?? [],
	};
}

function anonymizedSampling(report: PerfSamplingReport) {
	const start = report.eventLoopStalls[0]?.bucketAt;
	return {
		days: report.days,
		sampleCount: report.sampleCount,
		summary: report.summary,
		cpuHotspots: report.cpuHotspots.map(({ selfMs, totalMs, share }, index) => ({
			name: "function-" + (index + 1),
			selfMs,
			totalMs,
			share,
		})),
		eventLoopStalls: report.eventLoopStalls.map(({ bucketAt, ...stats }) => ({
			hourOffset: (Date.parse(bucketAt) - Date.parse(start!)) / 3_600_000,
			...stats,
		})),
	};
}

function supportsProfiler(): boolean {
	if (!["win32", "darwin", "linux"].includes(process.platform)) return false;
	try {
		const session = new Session();
		session.connect();
		session.disconnect();
		return true;
	} catch {
		return false;
	}
}

export class StudioProcessDiagnosticsService {
	readonly #files: StudioMediaFiles | undefined;
	#capturing = false;

	constructor(
		readonly session: AgentSession,
		files?: StudioMediaFiles,
	) {
		const root = process.env.OMP_STUDIO_MEDIA_ROOT;
		this.#files = files ?? (root ? new StudioMediaFiles(root) : undefined);
	}

	get running(): boolean {
		return this.#capturing;
	}

	async execute(operation: ProcessDiagnosticsOperation) {
		if ((this.session.sessionManager?.getSessionId() ?? this.session.sessionId) !== operation.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("Runtime 会话已变更", "The Runtime session changed"),
			);
		if (operation.kind === "diagnostics.request.abortAndRetry")
			return abortAndRetryRequest(this.session, operation.agentId);
		if (operation.kind === "diagnostics.perf.read")
			return readSampling(this.session, operation.days ?? PERF_REPORT_DAYS);
		if (operation.kind === "diagnostics.debug.status") {
			const settings = this.session.settings;
			let root = settings;
			while (root.overlayParent()) root = root.overlayParent()!;
			const global = root.getPersistedGlobalSettings();
			const persisted = global && readPersistedAuthSettings(global);
			const [policy, keychainAvailable] = await Promise.all([
				readLocalAuthEncryptionPolicy(root.getAgentDir(), persisted),
				credentialVaultAvailable(),
			]);
			let predictions: ProcessDiagnosticsStatus["predictions"];
			try {
				predictions = { source: "native-history", ...readPredictionCounts() };
			} catch {
				// A busy or unreadable history database is not a zero acceptance rate.
			}
			const captures: ProcessCaptureKind[] = this.#files ? ["report", "memory"] : [];
			if (this.#files && supportsProfiler()) captures.unshift("profile");
			const sealingNewWrites = this.session.modelRegistry?.authStorage.credentials.localEncryptionEnabled;
			return {
				platform: process.platform,
				captures,
				...(!this.#files && { unavailableReason: "artifact-channel" as const }),
				authEncryption: {
					mode: policy.encrypt === "auto" ? "auto" : policy.encrypt ? "on" : "off",
					source: policy.source,
					keychainAvailable,
					...(sealingNewWrites === undefined ? {} : { sealingNewWrites }),
				},
				predictions,
			} satisfies ProcessDiagnosticsStatus;
		}
		const { kind, seconds } =
			operation.kind === "diagnostics.perf.export"
				? { kind: "perf" as const, seconds: undefined }
				: operation.capture;
		if (!this.#files || (kind === "profile" && !supportsProfiler()))
			throw new SessionControlError(
				"CAPABILITY_UNAVAILABLE",
				runtimeText("此 Runtime 无法保存该诊断产物", "This Runtime cannot save this diagnostic artifact"),
			);
		if (this.#capturing)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("已有诊断采集正在运行", "A diagnostic capture is already running"),
			);
		this.#capturing = true;
		try {
			const capturedAt = Date.now();
			let content: string;
			if (operation.kind === "diagnostics.perf.export") {
				const report = await readSampling(this.session, operation.days ?? PERF_REPORT_DAYS);
				content = JSON.stringify(anonymizedSampling(report), null, 2);
			} else if (kind === "profile") {
				content = (await captureCpuProfile(seconds ?? DEFAULT_PROFILE_SECONDS)).data;
			} else {
				const memory = collectMemoryStats();
				if (kind === "memory") content = JSON.stringify({ capturedAt, memory }, null, 2);
				else {
					// Share process aggregates without reading configuration, logs, or session payloads.
					const { os, arch, cpu, versions } = await collectSystemInfo();
					content = JSON.stringify(
						{ capturedAt, os, arch, cpu, versions, uptimeSeconds: process.uptime(), memory },
						null,
						2,
					);
				}
			}
			const name = `omp-${kind}-${capturedAt}.${kind === "profile" ? "cpuprofile" : "json"}`;
			const data = await this.#files.outputBytes(
				{ kind: "transcript", name, mimeType: "application/json" },
				Buffer.from(content),
				operation.sessionId,
			);
			return {
				id: data.artifactId,
				kind,
				capturedAt,
				asset: { ...data, kind: "export" },
			} satisfies ProcessCaptureResult;
		} finally {
			this.#capturing = false;
		}
	}
}
