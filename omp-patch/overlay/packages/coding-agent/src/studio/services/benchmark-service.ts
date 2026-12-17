import { sanitizeText } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../../session/agent-session";
import type { BenchmarkAccounts, BenchmarkOperation } from "../benchmarks-protocol";
import { SessionControlError } from "./session-control-service";

/** Reads sanitized OAuth account choices for benchmark/evaluation account pickers. */
export class StudioBenchmarkService {
	#disposed = false;
	constructor(readonly session: AgentSession) {}
	dispose(): void {
		this.#disposed = true;
	}
	async execute(operation: BenchmarkOperation): Promise<BenchmarkAccounts> {
		if (this.#disposed || operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "Benchmarks require the current active session");
		const auth = this.session.modelRegistry.authStorage;
		await auth.credentials.revalidate();
		if (this.#disposed || operation.sessionId !== this.session.sessionId)
			throw new SessionControlError("COMMAND_BLOCKED", "The benchmark session changed");
		return {
			providerId: operation.providerId,
			accounts: auth.oauth.accounts(operation.providerId).map((account, index) => ({
				account: index + 1,
				credentialId: account.credentialId,
				label: sanitizeText(
					[account.email ?? account.accountId ?? `Account ${index + 1}`, account.orgName]
						.filter(Boolean)
						.join(" · "),
				),
			})),
		} satisfies BenchmarkAccounts;
	}
}
