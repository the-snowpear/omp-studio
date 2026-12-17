import { afterEach, expect, it, vi } from "bun:test";
import { createInMemoryAuthStorage } from "./helpers/agent-session-setup";
import type { AgentSession } from "../src/session/agent-session";
import { StudioBenchmarkService } from "../src/studio/services/benchmark-service";

const auths: Array<{ close(): void }> = [];
afterEach(() => {
	vi.restoreAllMocks();
	for (const auth of auths.splice(0)) auth.close();
});

function setup() {
	const authStorage = createInMemoryAuthStorage();
	auths.push(authStorage);
	const session = {
		sessionId: "s",
		modelRegistry: { authStorage },
	};
	return { session, authStorage };
}

it("lists sanitized OAuth accounts for the active session and rejects other sessions", async () => {
	const { session, authStorage } = setup();
	await authStorage.credentials.upsert("mock", {
		type: "oauth",
		access: "secret-access-token",
		refresh: "secret-refresh-token",
		expires: Date.now() + 3600000,
		email: "first@example.test",
	});
	await authStorage.credentials.upsert("mock", {
		type: "oauth",
		access: "secret-access-token-2",
		refresh: "secret-refresh-token-2",
		expires: Date.now() + 3600000,
		email: "second@example.test",
	});
	const service = new StudioBenchmarkService(session as unknown as AgentSession);
	try {
		const result = await service.execute({ kind: "benchmarks.accounts.read", sessionId: "s", providerId: "mock" });
		expect(result.providerId).toBe("mock");
		expect(result.accounts.map(a => ({ account: a.account, label: a.label }))).toEqual([
			{ account: 1, label: "first@example.test" },
			{ account: 2, label: "second@example.test" },
		]);
		expect(JSON.stringify(result)).not.toContain("secret-access-token");
		await expect(
			service.execute({ kind: "benchmarks.accounts.read", sessionId: "other", providerId: "mock" }),
		).rejects.toThrow("current active session");
	} finally {
		service.dispose();
	}
});
