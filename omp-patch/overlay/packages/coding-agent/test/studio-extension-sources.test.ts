import { describe, expect, test, vi } from "bun:test";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { type ExtensionContext } from "../src/extensibility/extensions/types";
import { AgentRegistry } from "../src/registry/agent-registry";
import { registerPersistedSubagents } from "../src/registry/persisted-agents";
import { SessionManager } from "../src/session/session-manager";
import { createStudioHostRuntime } from "../src/studio/host/bootstrap";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { quietWorkerSettings, useMockWorkspace } from "./helpers/Ucodingagen10";

function untilIdle(id: string): Promise<void> {
	const registry = AgentRegistry.global();
	if (registry.get(id)?.status === "idle") return Promise.resolve();
	return new Promise(resolve => {
		const stop = registry.onChange(({ ref }) => {
			if (ref.id === id && ref.status === "idle") {
				stop();
				resolve();
			}
		});
	});
}

describe("extension work in the Studio roster", () => {
	useMockWorkspace("studio-extension-work-", "studio-extension-work", { irc: true, headless: true });
	test("attributes command jobs and retained event contexts, and delivers only the supported operator controls", async () => {
		await using kit = new LeanSessionKit("studio-ext-owner-", { keys: ["openai"] });
		vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled in this test"));
		const captured = Promise.withResolvers<ExtensionContext>();
		const jobCancelled = Promise.withResolvers<void>();
		let jobId = "";
		const manager = SessionManager.create(kit.dir.path(), kit.dir.join("sessions"));
		const session = await kit.start({
			sessionManager: manager,
			settings: quietWorkerSettings({ "marketplace.autoUpdate": "off" }),
			extensions: [
				pi => {
					pi.setLabel("Workspace inspector");
					pi.on("before_agent_start", (_event, ctx) => {
						captured.resolve(ctx);
					});
					pi.registerCommand("inspect-workspace", {
						description: "Inspect workspace",
						handler: async (_args, ctx) => {
							jobId = ctx.startAsyncJob!("Inspect work tree", async ({ signal }) => {
								await new Promise<void>(resolve =>
									signal.addEventListener(
										"abort",
										() => {
											jobCancelled.resolve();
											resolve();
										},
										{ once: true },
									),
								);
								return "stopped";
							});
						},
					});
				},
			],
		});
		session.agent.streamFn = createMockModel({ handler: { content: ["done"] } }).stream;
		const runtime = createStudioHostRuntime(session, { runtimeEpoch: 1 });
		const { agents, jobs, interaction } = runtime.services;
		try {
			await manager.ensureOnDisk();
			expect(await session.prompt("/inspect-workspace")).toBe(false);
			const commandJob = jobs.get(jobId);
			expect(commandJob).toMatchObject({
				source: "extension",
				extensionName: "Workspace inspector",
				type: "extension",
				status: "running",
			});
			expect(commandJob.extensionId).toBeTruthy();
			vi.spyOn(interaction, "confirm").mockResolvedValue(true);
			expect(
				await jobs.cancel({ jobId, expectedGeneration: commandJob.generation, callerAgentId: "Main" }),
			).toMatchObject({ outcome: "cancelled" });
			await jobCancelled.promise;
			await session.extensionRunner!.emitBeforeAgentStart("retained context", undefined, []);
			const ctx = await captured.promise;
			const endFirst = Promise.withResolvers<string>();
			const followUp = Promise.withResolvers<string>();
			const startSecond = Promise.withResolvers<void>();
			const incoming: string[] = [];
			const external = await ctx.startAgent!(
				{
					name: "Inspector",
					task: "Read the project",
					onMessage(msg) {
						incoming.push(msg.text);
					},
					onFollowUp: async (msg, turn) => {
						incoming.push(msg.text);
						turn.signal.addEventListener("abort", () => followUp.resolve("stopped"), { once: true });
						startSecond.resolve();
						return followUp.promise;
					},
				},
				async () => endFirst.promise,
			);
			const agentId = external.id;
			const snapshot = agents.get(agentId);
			expect(snapshot).toMatchObject({
				source: "extension",
				extensionId: commandJob.extensionId,
				extensionName: "Workspace inspector",
				parentAgentId: "Main",
				capabilities: { canSteer: true, canFollowUp: false, canKill: true, canRevive: false },
			});
			expect(jobs.get(external.jobId)).toMatchObject({
				source: "extension",
				extensionId: commandJob.extensionId,
				extensionName: "Workspace inspector",
				type: "task",
			});
			const address = { agentId, expectedGeneration: snapshot.generation, callerAgentId: "Main" };
			await agents.send({ ...address, mode: "steer", text: "Inspect the config" });
			await expect(agents.send({ ...address, mode: "followUp", text: "Too early" })).rejects.toMatchObject({
				code: "DELIVERY_FAILED",
			});
			const idle = untilIdle(agentId);
			endFirst.resolve("first pass complete");
			await idle;
			expect(agents.get(agentId).capabilities).toMatchObject({ canSteer: false, canFollowUp: true });
			await agents.send({ ...address, mode: "followUp", text: "Check again" });
			await startSecond.promise;
			await agents.kill(address);
			expect(incoming).toEqual(["Inspect the config", "Check again"]);
			expect(agents.get(agentId)).toMatchObject({
				source: "extension",
				status: "aborted",
				capabilities: { canRevive: false, canFollowUp: false },
			});
			expect((await agents.readTranscript({ agentId })).messages.map(msg => msg.text)).toContain(
				"Inspect the config",
			);
			await external.close();
			const restored = new AgentRegistry();
			await registerPersistedSubagents(restored, manager.getSessionFile()!);
			expect(restored.get(agentId)).toMatchObject({
				runsElsewhere: true,
				status: "aborted",
				history: { extension: { id: commandJob.extensionId, name: "Workspace inspector" } },
			});
		} finally {
			runtime.dispose();
		}
	}, 20000);
});
