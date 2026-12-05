import type { AgentSession } from "../../session/agent-session";
import { runtimeText } from "../locale";
import type {
	ChromeRelayHostInstallResult,
	ChromeRelayHostOperation,
	ChromeRelayHostRepairResult,
	ChromeRelayHostStatus,
	ChromeRelayHostSyncResult,
	ChromeRelayHostUninstallResult,
	ChromeRelayHostUpdateResult,
} from "../chrome-relay-host-protocol";
import { SessionControlError } from "./session-control-service";
import { ChromeRelayPlatformProbe, type ChromeRelayHostEnvironment } from "./chrome-relay/platform-probe";
import { ChromeRelayMutations } from "./chrome-relay/mutations";
export type { ChromeRelayHostEnvironment } from "./chrome-relay/platform-probe";
/** Studio management surface for the external Chrome extension & Native Messaging host (`sh.omp.browser`). */
export class StudioChromeRelayHostService {
	readonly #probe: ChromeRelayPlatformProbe;
	readonly #mutations: ChromeRelayMutations;
	constructor(
		readonly session: AgentSession,
		env: ChromeRelayHostEnvironment = {},
	) {
		this.#probe = new ChromeRelayPlatformProbe(session, env);
		this.#mutations = new ChromeRelayMutations(this.#probe);
	}
	async getStatus(options: { dir?: string; probeHealth?: boolean } = {}): Promise<ChromeRelayHostStatus> {
		return this.#probe.getStatus(options);
	}

	async install(
		options: {
			dir?: string;
			browser?: string;
			profile?: string;
			registerChrome?: boolean;
		} = {},
	): Promise<ChromeRelayHostInstallResult> {
		return this.#mutations.install(options);
	}

	async sync(options: { restartOutdatedRelay?: boolean } = {}): Promise<ChromeRelayHostSyncResult> {
		return this.#mutations.sync(options);
	}

	async update(options: { dir?: string; restartOutdatedRelay?: boolean } = {}): Promise<ChromeRelayHostUpdateResult> {
		return this.#mutations.update(options);
	}

	async repair(
		options: {
			browser?: string;
			profile?: string;
			repairProfile?: boolean;
			installIfMissing?: boolean;
		} = {},
	): Promise<ChromeRelayHostRepairResult> {
		return this.#mutations.repair(options);
	}

	async uninstall(
		options: {
			removeProfileRegistrations?: boolean;
			removeExtensionFiles?: boolean;
		} = {},
	): Promise<ChromeRelayHostUninstallResult> {
		return this.#mutations.uninstall(options);
	}
	async execute(operation: ChromeRelayHostOperation): Promise<unknown> {
		if (operation.sessionId !== this.session.sessionId) {
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText(
					"会话已变更，请刷新 Chrome 扩展状态",
					"The active session changed; reload Chrome relay host state",
				),
			);
		}
		switch (operation.kind) {
			case "browser.relayHost.status":
				return this.getStatus({ dir: operation.dir, probeHealth: operation.probeHealth });
			case "browser.relayHost.install":
				return this.install({
					dir: operation.dir,
					browser: operation.browser,
					profile: operation.profile,
					registerChrome: operation.registerChrome,
				});
			case "browser.relayHost.sync":
				return this.sync({ restartOutdatedRelay: operation.restartOutdatedRelay });
			case "browser.relayHost.update":
				return this.update({ dir: operation.dir, restartOutdatedRelay: operation.restartOutdatedRelay });
			case "browser.relayHost.repair":
				return this.repair({
					browser: operation.browser,
					profile: operation.profile,
					repairProfile: operation.repairProfile,
					installIfMissing: operation.installIfMissing,
				});
			case "browser.relayHost.uninstall":
				return this.uninstall({
					removeProfileRegistrations: operation.removeProfileRegistrations,
					removeExtensionFiles: operation.removeExtensionFiles,
				});
		}
	}
}
