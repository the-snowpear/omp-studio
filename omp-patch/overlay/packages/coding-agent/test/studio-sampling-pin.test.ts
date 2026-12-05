import { describe, expect, test } from "bun:test";
import { Settings } from "../src/config/settings";
import type { AgentSession } from "../src/session/agent-session";
import type { SamplingParameter } from "../src/session/session-entries";
import { StudioSamplingService } from "../src/studio/services/sampling-service";
import { StudioAccountStatusService } from "../src/studio/services/account-status-service";

describe("Studio sampling and explicit OAuth pins", () => {
	test("session sampling reset restores settings per key without changing other overrides or global settings", async () => {
		const settings = Settings.isolated({ temperature: 0.4, topP: 0.9, topK: -1 });
		const overrides: Partial<Record<SamplingParameter, number>> = {};
		const agent: Record<SamplingParameter, number | undefined> = { temperature: 0.4, topP: 0.9, topK: undefined };
		const session = {
			sessionId: "s",
			settings,
			agent,
			sessionManager: { getSamplingOverrides: () => overrides },
			setSamplingOverride: async (key: SamplingParameter, value?: number) => {
				if (value === undefined) delete overrides[key];
				else overrides[key] = value;
				agent[key] = value ?? (key === "temperature" ? 0.4 : key === "topP" ? 0.9 : undefined);
			},
		} as unknown as AgentSession;
		const sampling = new StudioSamplingService(session);
		await sampling.set("s", "topP", 0.5);
		expect((await sampling.set("s", "temperature", 0.8)).temperature).toEqual({
			authored: 0.8,
			effective: 0.8,
			inherited: 0.4,
		});
		const reset = await sampling.set("s", "temperature", null);
		expect(reset.temperature).toEqual({ authored: null, effective: 0.4, inherited: 0.4 });
		expect(reset.topP.authored).toBe(0.5);
		expect(reset.topK).toEqual({ authored: null, effective: null, inherited: null });
	});

	test("pin replaces automatic affinity, unpin releases only explicit pins, and streaming refuses both writes", async () => {
		let sticky: { credentialId: number; explicit: boolean } | undefined = { credentialId: 1, explicit: false };
		let streaming = false;
		const session = {
			sessionId: "s",
			model: { provider: "provider" },
			get isStreaming() {
				return streaming;
			},
			modelRegistry: { authStorage: { sessions: { sticky: () => sticky } } },
			listCurrentProviderOAuthAccounts: async () => ({
				provider: "provider",
				accounts: [1, 2].map(credentialId => ({
					credentialId,
					email: `account-${credentialId}`,
					active: sticky?.credentialId === credentialId,
				})),
			}),
			pinCurrentProviderOAuthAccount: (credentialId: number) => {
				sticky = { credentialId, explicit: true };
				return true;
			},
			unpinCurrentProviderOAuthAccount: () => {
				if (!sticky?.explicit) return false;
				sticky = undefined;
				return true;
			},
		} as unknown as AgentSession;
		const accounts = new StudioAccountStatusService(session);
		expect((await accounts.listOAuth("s")).accounts[0]?.selection).toBe("affinity");
		expect((await accounts.unpin("s", "provider")).accounts[0]?.selection).toBe("affinity");
		expect((await accounts.pin("s", "provider", 2)).accounts[1]?.selection).toBe("pinned");
		streaming = true;
		await expect(accounts.unpin("s", "provider")).rejects.toMatchObject({ code: "BUSY_STREAMING" });
		await expect(accounts.pin("s", "provider", 1)).rejects.toMatchObject({ code: "BUSY_STREAMING" });
		streaming = false;
		expect((await accounts.unpin("s", "provider")).accounts.every(row => row.selection === "available")).toBe(true);
		await expect(accounts.pin("s", "changed-provider", 1)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	});
});
