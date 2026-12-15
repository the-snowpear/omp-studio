import { EXTENSION_LAYER_KINDS, EXTENSION_LAYER_READ_KINDS } from "./generated/contracts/extensions-layer";
import { checkExtensionLayerInput } from "./extensions-layer-protocol";
import {
	SCHEDULED_PROMPTS_KINDS,
	validateScheduledPromptsOperation,
	type ScheduledPromptsOperation,
} from "./scheduled-prompts-protocol";
import { SAMPLING_KINDS, validateSamplingOperation, type SamplingOperation } from "./sampling-protocol";
import {
	AGENT_SUBCOMMAND_KINDS,
	validateAgentSubcommandsOperation,
	type AgentSubcommandsOperation,
} from "./agent-subcommands-protocol";
import {
	SESSION_ACCOUNTS_KINDS,
	validateSessionAccountsOperation,
	type SessionAccountsOperation,
} from "./accounts-protocol";
import {
	MANAGED_SKILLS_KINDS,
	MANAGED_SKILLS_READ_KINDS,
	validateManagedSkillsOperation,
	type ManagedSkillsOperation,
} from "./managed-skills-protocol";
import {
	SETTINGS_REGISTRY_KINDS,
	SETTINGS_REGISTRY_READ_KINDS,
	validateSettingsRegistryOperation,
} from "./settings-registry-protocol";
import { TODO_BACKEND_KINDS, TODO_BACKEND_READ_KINDS } from "./generated/contracts/todo-backend";
import { validateTodoBackendOperation } from "./todo-backend-protocol";
import { MCP_AUTH_KINDS, MCP_AUTH_READ_KINDS } from "./generated/contracts/mcp-auth";
import { validateMcpAuthOperation } from "./mcp-auth-protocol";
import { CHROME_RELAY_HOST_KINDS } from "./generated/contracts/managed-browser";
import { validateChromeRelayHostOperation } from "./chrome-relay-host-protocol";
import { SELECTIVE_COMMIT_COMMAND_KINDS } from "./generated/contracts/selective-commit";
import { validateSelectiveCommitOperation } from "./commit-protocol";
import { PROMPT_HISTORY_COMMAND_KINDS } from "./generated/contracts/prompt-history";
import { SEARCH_CREDENTIAL_KINDS } from "./generated/contracts/search-credentials";
import { EXTENSION_LINK_KINDS } from "./generated/contracts/extension-links";
import { WEBMCP_KINDS } from "./generated/contracts/webmcp";
import { EVALUATION_WORKSPACE_KINDS } from "./generated/contracts/evaluation-workspace";
import { ADVISOR_CONFIG_KINDS } from "./generated/contracts/advisor-config";
import { LOCAL_RESOURCE_KINDS } from "./generated/contracts/local-resources";
import { validateLocalResourceOperation } from "./local-resources-protocol";
import { DICTATION_KINDS } from "./generated/contracts/dictation";
import { NATIVE_PLAN_REVIEW_KINDS } from "./generated/contracts/plan-review";
import { validateNativePlanReviewOperation } from "./plan-review-protocol";
import { SESSION_WORKTREE_KINDS } from "./generated/contracts/session-worktrees";
import { validateSessionWorktreeOperation } from "./session-worktrees-protocol";
import { SESSION_COMPRESSION_KINDS } from "./generated/contracts/session-compression";
import { validateSessionCompressionOperation } from "./session-compression-protocol";
import { SESSION_PORTABILITY_KINDS } from "./generated/contracts/session-portability";
import { validateSessionPortabilityOperation } from "./session-portability-protocol";
import { FEATURE_SETTINGS_KINDS, FEATURE_SETTINGS_READ_KINDS } from "./generated/contracts/feature-settings";
import { validateFeatureSettingsOperation } from "./feature-settings-protocol";
import { SESSION_TITLES_KINDS } from "./generated/contracts/session-titles";
import { validateSessionTitlesOperation } from "./session-titles-protocol";
import { PREDICTION_KINDS } from "./generated/contracts/prediction-channel";
import { validatePredictionChannelOperation } from "./prediction-channel-protocol";
import { MAINTENANCE_OPERATION_KINDS, MAINTENANCE_READ_KINDS } from "./generated/contracts/maintenance";
import { validateMaintenanceOperation } from "./maintenance-protocol";
import { PROCESS_DIAGNOSTICS_KINDS, PROCESS_DIAGNOSTICS_READ_KINDS } from "./generated/contracts/process-diagnostics";
import { validateProcessDiagnosticsOperation } from "./process-diagnostics-protocol";
import { ARCHIVE_OPERATION_KINDS } from "./generated/contracts/archive";
import { validateArchiveOperation } from "./archive-protocol";
import { AGENT_MODEL_KINDS } from "./generated/contracts/agent-model";
import { validateAgentModelOperation } from "./agent-model-protocol";
import { SESSION_RESTORE_KINDS } from "./generated/contracts/session-restore";
import { validateSessionRestoreOperation } from "./session-restore-protocol";
import { RUNTIME_QUEUE_KINDS } from "./generated/contracts/runtime-queue";
import { validateRuntimeQueueOperation } from "./runtime-queue-protocol";
import { NATIVE_PREFERENCE_KINDS } from "./generated/contracts/native-preferences";
import { validateNativePreferenceOperation } from "./native-preferences-protocol";
import { RATCHET_OPERATION_KINDS } from "./generated/contracts/ratchet";
import { validateRatchetOperation } from "./ratchet-protocol";
import { COMPUTER_WORKSPACE_COMMAND_KINDS } from "./generated/contracts/computer-workspace";
import { COMPUTER_OBSERVATION_KINDS } from "./generated/contracts/computer-observation";
import { validateComputerObservationOperation } from "./computer-observation-protocol";
import { BROWSER_OBSERVATION_KINDS } from "./generated/contracts/browser-observation";
import { validateBrowserObservationOperation } from "./browser-observation-protocol";
import { DISASSEMBLER_KINDS } from "./generated/contracts/disassembler";
import { validateDisassemblerOperation } from "./disassembler-protocol";
import { SESSION_OPTIONS_KINDS } from "./generated/contracts/session-options";
import { validateSessionOptionsOperation } from "./session-options-protocol";
import { SESSION_GUI_KINDS, SESSION_GUI_READ_KINDS } from "./generated/contracts/session-gui";
import { validateSessionGuiOperation } from "./session-gui-protocol";
import { SKILLSHARE_OPERATION_KINDS } from "./generated/contracts/skillshare";
import { validateSkillshareOperation } from "./skillshare-protocol";
import { LIVE_AUDIO_OPERATION_KINDS } from "./generated/contracts/live-audio";
import { validateLiveAudioOperation } from "./live-audio-protocol";
import { MEDIA_OPERATION_KINDS } from "./generated/contracts/media";
import { validateMediaOperation } from "./media-protocol";
import { BENCHMARK_OPERATION_KINDS } from "./generated/contracts/benchmarks";
import { validateBenchmarkOperation } from "./benchmarks-protocol";
import { RUNTIME_CATALOG_OPERATION_KINDS } from "./generated/contracts/runtime-catalog";
import { validateRuntimeCatalogOperation } from "./runtime-catalog-protocol";
import { JUDGMENT_OPERATION_KINDS } from "./generated/contracts/judgments";
import { validateJudgmentOperation } from "./judgments-protocol";
import { RUNTIME_FEATURE_KINDS, RUNTIME_FEATURE_READ_KINDS } from "./generated/contracts/runtime-features";
import { validateRuntimeFeatureOperation } from "./runtime-features-protocol";
import { ANNOTATION_OPERATION_KINDS } from "./generated/contracts/annotations";
import { validateAnnotationOperation } from "./annotations-protocol";
import {
	SECRETS_KINDS,
	SENSITIVE_OPERATION_KINDS,
	validateSecretsOperation,
	type SecretsOperation,
} from "./secrets-protocol";
import type { WorkbenchOperation as BaseWorkbenchOperation } from "./generated/contracts/workbench";
export type WorkbenchOperation =
	| BaseWorkbenchOperation
	| AgentSubcommandsOperation
	| SecretsOperation
	| ScheduledPromptsOperation
	| SamplingOperation
	| SessionAccountsOperation
	| ManagedSkillsOperation;
export type {
	StudioServiceSpec,
	StudioServiceRow,
	StudioLeftoverProcess,
	RuntimeModelChoice,
	TokenCountResult,
	WorkbenchResultMap,
} from "./generated/contracts/workbench";
import type { StudioServiceSpec } from "./generated/contracts/workbench";

export const WORKBENCH_READ_KINDS: readonly WorkbenchOperation["kind"][] = [
	...EXTENSION_LAYER_READ_KINDS,
	...SENSITIVE_OPERATION_KINDS,
	"session.schedule.list",
	"session.sampling.get",
	"session.accounts.oauth.list",
	...MANAGED_SKILLS_READ_KINDS,
	...SETTINGS_REGISTRY_READ_KINDS,
	...TODO_BACKEND_READ_KINDS,
	...MCP_AUTH_READ_KINDS,
	"search.credentials.list",
	...COMPUTER_WORKSPACE_COMMAND_KINDS,
	"evaluation.runtime.plan",
	"evaluation.runtime.read",
	"evaluation.runtime.rows",
	"evaluation.runtime.report",
	"evaluation.runtime.patch",
	"evaluation.runtime.control",
	"prediction.status",
	"dictation.inspect",
	"dictation.status",
	"dictation.cancel",
	"prediction.prepare",
	"prediction.release",
	...MAINTENANCE_READ_KINDS,
	...PROCESS_DIAGNOSTICS_READ_KINDS,
	...ARCHIVE_OPERATION_KINDS,
	"agent.model.inspect",
	"session.restore.inspect",
	"session.queue.get",
	"session.compaction.enqueue",
	"session.compaction.cancel",
	"session.compaction.status",
	"preferences.native.get",
	...FEATURE_SETTINGS_READ_KINDS,
	"session.handoff.local.prepare",
	"session.portability.status",
	"maintenance.compression.status",
	"worktrees.session.list",
	"worktrees.session.create.status",
	"worktrees.session.create.cancel",
	"worktrees.session.startPolicy",
	"worktrees.session.resume.list",
	"mode.plan.review.details",
	"ratchet.list",
	"ratchet.read",
	"ratchet.stop",
	"computer.status",
	"computer.capture",
	"computer.stop",
	"computer.observe.release",
	"browser.tabs.get",
	"browser.observe.prepare",
	"browser.managed.prepare",
	"disassembler.status",
	"disassembler.metadata.read",
	"disassembler.query",
	"disassembler.edit.prepare",
	"disassembler.cancel",
	"session.speed.get",
	"session.budget.get",
	"session.warming.get",
	"models.presets.list",
	...SESSION_GUI_READ_KINDS,
	"skillshare.status",
	"skillshare.home",
	"skillshare.search",
	"skillshare.package",
	"skillshare.installed",
	"skillshare.tokens",
	"skillshare.action",
	"live.audio.status",
	"live.audio.mute",
	"live.audio.release",
	"media.models",
	"media.list",
	"media.read",
	"benchmarks.accounts.read",
	"benchmarks.list",
	"benchmarks.read",
	"templates.list",
	"templates.get",
	"templates.prepare",
	"mcp.runtime.status",
	"mcp.runtime.list",
	"mcp.runtime.describe",
	"judgments.list",
	"judgments.read",
	...RUNTIME_FEATURE_READ_KINDS,
	...ANNOTATION_OPERATION_KINDS,
	"accounts.status",
	"accounts.status.details",
	"services.list",
	"services.logs",
	"services.leftovers.list",
	"tokens.count",
	"runtime.models.list",
	"runtime.models.describe",
];
export function isWorkbenchOperationKind(value: string): value is WorkbenchOperation["kind"] {
	return (WORKBENCH_OPERATION_KINDS as readonly string[]).includes(value);
}

function registerDomain<const K extends readonly WorkbenchOperation["kind"][]>(
	kinds: K,
	validate?: (input: unknown) => void,
) {
	return { kinds, validate };
}

/** One kind-to-domain table serves both input validation and service dispatch. */
export const WORKBENCH_DOMAINS = {
	tan: registerDomain(["tan.followUp", "tan.abort"] as const, value => {
		const row = record(value);
		text(row.sessionId);
		text(row.tanId);
		if (row.kind === "tan.followUp") {
			text(row.text, 80_000);
			if (row.images !== undefined) {
				if (!Array.isArray(row.images) || row.images.length > 16) throw Error("Invalid tangent images");
				for (const item of row.images) {
					const image = record(item);
					if (
						image.type !== "image" ||
						!["image/png", "image/jpeg", "image/webp", "image/gif", "image/svg+xml"].includes(
							String(image.mimeType),
						) ||
						typeof image.data !== "string" ||
						!image.data.length ||
						!/^[A-Za-z0-9+/]+={0,2}$/u.test(image.data)
					)
						throw Error("Invalid tangent image");
				}
			}
		}
	}),
	agentSubcommands: registerDomain(AGENT_SUBCOMMAND_KINDS, validateAgentSubcommandsOperation),
	secrets: registerDomain(SECRETS_KINDS, validateSecretsOperation),
	scheduledPrompts: registerDomain(SCHEDULED_PROMPTS_KINDS, validateScheduledPromptsOperation),
	sampling: registerDomain(SAMPLING_KINDS, validateSamplingOperation),
	sessionAccounts: registerDomain(SESSION_ACCOUNTS_KINDS, validateSessionAccountsOperation),
	managedSkills: registerDomain(MANAGED_SKILLS_KINDS, validateManagedSkillsOperation),
	extensionLayers: registerDomain(EXTENSION_LAYER_KINDS, checkExtensionLayerInput),
	settingsRegistry: registerDomain(SETTINGS_REGISTRY_KINDS, validateSettingsRegistryOperation),
	todoBackend: registerDomain(TODO_BACKEND_KINDS, validateTodoBackendOperation),
	mcpAuth: registerDomain(MCP_AUTH_KINDS, validateMcpAuthOperation),
	relayHost: registerDomain(
		CHROME_RELAY_HOST_KINDS.filter(kind => kind !== "browser.relayHost.status"),
		validateChromeRelayHostOperation,
	),
	commit: registerDomain(SELECTIVE_COMMIT_COMMAND_KINDS, validateSelectiveCommitOperation),
	promptHistory: registerDomain(PROMPT_HISTORY_COMMAND_KINDS),
	searchCredentials: registerDomain(SEARCH_CREDENTIAL_KINDS),
	extensionLinks: registerDomain(EXTENSION_LINK_KINDS, validateExtensionLinkOperation),
	webmcp: registerDomain(WEBMCP_KINDS, validateWebMcpOperation),
	evaluations: registerDomain(EVALUATION_WORKSPACE_KINDS),
	advisorConfig: registerDomain(ADVISOR_CONFIG_KINDS),
	resources: registerDomain(LOCAL_RESOURCE_KINDS, validateLocalResourceOperation),
	dictation: registerDomain(DICTATION_KINDS),
	titles: registerDomain(SESSION_TITLES_KINDS, validateSessionTitlesOperation),
	prediction: registerDomain(PREDICTION_KINDS, validatePredictionChannelOperation),
	maintenance: registerDomain(MAINTENANCE_OPERATION_KINDS, validateMaintenanceOperation),
	processDiagnostics: registerDomain(PROCESS_DIAGNOSTICS_KINDS, validateProcessDiagnosticsOperation),
	archive: registerDomain(ARCHIVE_OPERATION_KINDS, validateArchiveOperation),
	agentModels: registerDomain(AGENT_MODEL_KINDS, validateAgentModelOperation),
	sessionRestore: registerDomain(SESSION_RESTORE_KINDS, validateSessionRestoreOperation),
	runtimeQueue: registerDomain(RUNTIME_QUEUE_KINDS, validateRuntimeQueueOperation),
	nativePreferences: registerDomain(NATIVE_PREFERENCE_KINDS, validateNativePreferenceOperation),
	featureSettings: registerDomain(FEATURE_SETTINGS_KINDS, validateFeatureSettingsOperation),
	portability: registerDomain(SESSION_PORTABILITY_KINDS, validateSessionPortabilityOperation),
	compression: registerDomain(SESSION_COMPRESSION_KINDS, validateSessionCompressionOperation),
	worktrees: registerDomain(SESSION_WORKTREE_KINDS, validateSessionWorktreeOperation),
	planReview: registerDomain(NATIVE_PLAN_REVIEW_KINDS, validateNativePlanReviewOperation),
	ratchet: registerDomain(RATCHET_OPERATION_KINDS, validateRatchetOperation),
	computerObservation: registerDomain(COMPUTER_OBSERVATION_KINDS, validateComputerObservationOperation),
	computerWorkspace: registerDomain(COMPUTER_WORKSPACE_COMMAND_KINDS, validateComputerWorkspaceCommand),
	browserObservation: registerDomain(BROWSER_OBSERVATION_KINDS, validateBrowserObservationOperation),
	disassembler: registerDomain(DISASSEMBLER_KINDS, validateDisassemblerOperation),
	sessionOptions: registerDomain(SESSION_OPTIONS_KINDS, validateSessionOptionsOperation),
	sessionGui: registerDomain(SESSION_GUI_KINDS, validateSessionGuiOperation),
	skillshare: registerDomain(SKILLSHARE_OPERATION_KINDS, validateSkillshareOperation),
	liveAudio: registerDomain(LIVE_AUDIO_OPERATION_KINDS, validateLiveAudioOperation),
	media: registerDomain(MEDIA_OPERATION_KINDS, validateMediaOperation),
	benchmarks: registerDomain(BENCHMARK_OPERATION_KINDS, validateBenchmarkOperation),
	catalog: registerDomain(RUNTIME_CATALOG_OPERATION_KINDS, validateRuntimeCatalogOperation),
	judgments: registerDomain(JUDGMENT_OPERATION_KINDS, validateJudgmentOperation),
	runtimeFeatures: registerDomain(RUNTIME_FEATURE_KINDS, validateRuntimeFeatureOperation),
	annotations: registerDomain(ANNOTATION_OPERATION_KINDS, validateAnnotationOperation),
};

export const WORKBENCH_OPERATION_KINDS = [
	...Object.values(WORKBENCH_DOMAINS).flatMap(domain => domain.kinds),
	"accounts.status",
	"accounts.status.details",
	"accounts.logout",
	"services.list",
	"services.start",
	"services.stop",
	"services.restart",
	"services.mode.set",
	"services.send",
	"services.logs",
	"services.leftovers.list",
	"services.leftovers.adopt",
	"services.leftovers.terminate",
	"tokens.count",
	"runtime.models.list",
	"runtime.models.describe",
] as const;

type WorkbenchDomain = keyof typeof WORKBENCH_DOMAINS;
type DomainKind = (typeof WORKBENCH_DOMAINS)[WorkbenchDomain]["kinds"][number];
export type CoreWorkbenchOperation = Exclude<WorkbenchOperation, { kind: DomainKind }>;
type DomainHandlers = {
	[D in WorkbenchDomain]: (
		operation: Extract<WorkbenchOperation, { kind: (typeof WORKBENCH_DOMAINS)[D]["kinds"][number] }>,
	) => unknown;
};
export function createWorkbenchHandlers(
	handlers: DomainHandlers,
): ReadonlyMap<string, (operation: WorkbenchOperation) => unknown> {
	const entries: Array<[string, (operation: WorkbenchOperation) => unknown]> = [];
	for (const name of Object.keys(WORKBENCH_DOMAINS) as WorkbenchDomain[]) {
		// The registration binds each narrowed handler only to its own kinds.
		const handle = handlers[name] as (operation: WorkbenchOperation) => unknown;
		for (const kind of WORKBENCH_DOMAINS[name].kinds) entries.push([kind, handle]);
	}
	return new Map(entries);
}
const domainByKind = new Map<string, { validate?: ((input: unknown) => void) | undefined }>(
	Object.values(WORKBENCH_DOMAINS).flatMap(domain => domain.kinds.map(kind => [kind, domain] as const)),
);

function record(value: unknown, keys?: readonly string[]): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a workbench object");
	const row = value as Record<string, unknown>;
	if (keys && Object.keys(row).some(key => !keys.includes(key))) throw new Error("Unknown workbench field");
	return row;
}
function text(value: unknown, max = 512, empty = false): void {
	if (typeof value !== "string" || (!empty && !value.trim()) || value.includes("\0") || value.length > max)
		throw new Error("Invalid workbench text");
}
function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): void {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max)
		throw new Error("Invalid workbench number");
}
function validateExtensionLinkOperation(value: unknown): void {
	const operation = record(value);
	text(operation.sessionId);
	text(operation.url, 32768);
	if (operation.sourceSessionId !== undefined) text(operation.sourceSessionId);
	if (operation.agentId !== undefined) text(operation.agentId);
}
function validateWebMcpOperation(value: unknown): void {
	const operation = record(value);
	for (const key of ["sessionId", "pageId", "documentId", "name"]) text(operation[key]);
	record(operation.params);
	if (operation.options !== undefined) {
		const options = record(operation.options);
		if (options.frame !== undefined) text(options.frame);
		if (options.timeout !== undefined) integer(options.timeout, 1, 0xffffffff);
	}
}
function validateComputerWorkspaceCommand(value: unknown): void {
	const operation = record(value);
	text(operation.sessionId);
	switch (operation.kind) {
		case "computer.observe.open":
			text(operation.consumerId);
			break;
		case "computer.observe.close":
			text(operation.leaseId);
			break;
		case "computer.frame.capture":
			text(operation.leaseId);
			text(operation.targetId);
			break;
		case "computer.control.stop":
			if (operation.reason !== undefined && !["stop", "handoff", "disable"].includes(operation.reason as string))
				throw new Error("Invalid Computer stop reason");
			break;
		case "computer.control.continue":
			integer(operation.revision);
			break;
	}
}
function mode(value: unknown): void {
	if (!["session", "persist", "detached"].includes(value as string)) throw new Error("Invalid service mode");
}
export function validateServiceSpec(value: unknown): asserts value is StudioServiceSpec {
	const spec = record(value, ["name", "command", "cwd", "env", "pty", "ready", "restart", "mode"]);
	text(spec.name, 48);
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/u.test(spec.name as string)) throw new Error("Invalid service name");
	text(spec.command, 32768);
	if (spec.cwd !== undefined) {
		text(spec.cwd, 4096);
		if (/^(?:[A-Za-z]:|[\\/])/u.test(spec.cwd as string) || (spec.cwd as string).split(/[\\/]/u).includes(".."))
			throw new Error("Service cwd must be workspace-relative");
	}
	if (spec.env !== undefined) {
		if (!spec.env || typeof spec.env !== "object" || Array.isArray(spec.env) || Object.keys(spec.env).length > 128)
			throw new Error("Invalid service environment");
		for (const [key, value] of Object.entries(spec.env)) {
			if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || ["__proto__", "constructor", "prototype"].includes(key))
				throw new Error("Invalid environment name");
			text(value, 4096, true);
		}
	}
	if (spec.pty !== undefined && typeof spec.pty !== "boolean") throw new Error("Invalid service PTY option");
	if (spec.ready !== undefined) {
		const ready = record(spec.ready, ["log", "port", "host", "timeoutMs"]);
		if (ready.log === undefined && ready.port === undefined) throw new Error("A readiness condition is required");
		if (ready.log !== undefined) {
			text(ready.log, 1024);
			new RegExp(ready.log as string, "u");
		}
		if (ready.port !== undefined) integer(ready.port, 1, 65535);
		if (ready.host !== undefined) text(ready.host, 253);
		integer(ready.timeoutMs, 50, 3_600_000);
	}
	if (spec.restart !== undefined && !["no", "on-failure", "always"].includes(spec.restart as string))
		throw new Error("Invalid restart policy");
	if (spec.mode !== undefined) mode(spec.mode);
}
export function validateWorkbenchOperation(value: unknown): asserts value is WorkbenchOperation {
	const operation = record(value);
	const kind = operation.kind;
	if (typeof kind !== "string" || !isWorkbenchOperationKind(kind)) throw new Error("Unknown workbench operation");
	const domain = domainByKind.get(kind);
	if (domain) {
		domain.validate?.(value);
		return;
	}
	if (kind === "accounts.logout") {
		const row = record(value, ["kind", "sessionId", "accountId"]);
		text(row.sessionId);
		text(row.accountId);
		if (!row.sessionId || !/^account-[a-f0-9]{32}$/u.test(String(row.accountId)))
			throw new Error("Invalid logout target");
		return;
	}
	const fields: Record<CoreWorkbenchOperation["kind"], readonly string[]> = {
		"accounts.status": ["refresh"],
		"accounts.status.details": ["refresh"],
		"accounts.logout": ["sessionId", "accountId"],
		"services.list": [],
		"services.start": ["spec"],
		"services.stop": ["name", "instanceId"],
		"services.restart": ["name", "instanceId"],
		"services.mode.set": ["name", "instanceId", "mode"],
		"services.send": ["name", "instanceId", "text"],
		"services.logs": ["name", "instanceId", "cursor", "lines"],
		"services.leftovers.list": [],
		"services.leftovers.adopt": ["pid", "name"],
		"services.leftovers.terminate": ["pids", "includeNohup"],
		"tokens.count": ["text"],
		"runtime.models.describe": ["selector"],
		"runtime.models.list": ["modelKind", "cursor", "limit"],
	};
	const coreKind = kind as CoreWorkbenchOperation["kind"];
	const input = WORKBENCH_READ_KINDS.includes(coreKind) ? operation : record(value, ["kind", ...fields[coreKind]]);
	if (
		(kind === "accounts.status" || kind === "accounts.status.details") &&
		input.refresh !== undefined &&
		typeof input.refresh !== "boolean"
	)
		throw new Error("Invalid account refresh flag");
	if (kind === "services.start") validateServiceSpec(input.spec);
	if (fields[coreKind].includes("name")) text(input.name, 48);
	if (fields[coreKind].includes("instanceId")) text(input.instanceId);
	if (kind === "services.leftovers.adopt") {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/u.test(input.name as string)) throw new Error("Invalid service name");
		integer(input.pid, 1);
	}
	if (kind === "services.leftovers.terminate") {
		if (input.includeNohup !== undefined && typeof input.includeNohup !== "boolean")
			throw new Error("Invalid includeNohup flag");
		if (input.pids !== undefined) {
			if (!Array.isArray(input.pids) || input.pids.length === 0 || input.pids.length > 64)
				throw new Error("Invalid leftover pid list");
			for (const pid of input.pids) integer(pid, 1);
		}
	}
	if (kind === "services.mode.set") mode(input.mode);
	if (kind === "services.send") text(input.text, 65536, true);
	if (kind === "tokens.count") text(input.text, 262144, true);
	if (kind === "runtime.models.describe") text(input.selector);
	if (kind === "runtime.models.list" && input.modelKind !== undefined) text(input.modelKind, 32);
	if (kind === "runtime.models.list") {
		if (input.cursor !== undefined) text(input.cursor);
		if (input.limit !== undefined) integer(input.limit, 1, 200);
	}
	if (kind === "services.logs") {
		if (input.cursor !== undefined) integer(input.cursor);
		if (input.lines !== undefined) integer(input.lines, 1, 1000);
	}
}
