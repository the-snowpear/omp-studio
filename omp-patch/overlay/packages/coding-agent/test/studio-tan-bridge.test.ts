import { describe, expect, test, vi } from "bun:test";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { AgentLifecycleManager } from "../src/registry/agent-lifecycle";
import { AgentRegistry } from "../src/registry/agent-registry";
import type { AgentSession } from "../src/session/agent-session";
import { SessionManager } from "../src/session/session-manager";
import { createPersistedSubagentReviverFactory } from "../src/task/persisted-revive";
import { StudioBridgeDispatcher } from "../src/studio/bridge-dispatcher";
import { parseStudioRequest, type StudioReceipt, type StudioRequest } from "../src/studio/bridge-protocol";
import { createStudioHostRuntime } from "../src/studio/host/bootstrap";
import { hydratePersistedStudioAgents } from "../src/studio/host/session-recreate";
import { StudioStateProjector } from "../src/studio/state-projector";
import type { TanSessionView } from "../src/studio/generated/contracts/tan";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { mockSessionStream, quietWorkerSettings, useMockWorkspace } from "./helpers/Ucodingagen10";

function connect(session: AgentSession) {
	const runtime = createStudioHostRuntime(session, { runtimeEpoch: 1 });
	const projector = new StudioStateProjector(runtime);
	const dispatcher = new StudioBridgeDispatcher(runtime, projector, () => {});
	const events: TanSessionView[] = [];
	const unsubscribe = projector.onEvent(({ event }) => {
		if (event.kind === "tan.changed" && event.sessionId === runtime.sessionId) events.push(event.tan);
	});
	return {
		events,
		waitFor(predicate: (tan: TanSessionView) => boolean): Promise<TanSessionView> {
			const latest = events.at(-1);
			if (latest && predicate(latest)) return Promise.resolve(latest);
			return new Promise(resolve => {
				const stop = projector.onEvent(({ event }) => {
					if (event.kind === "tan.changed" && event.sessionId === runtime.sessionId && predicate(event.tan)) {
						stop();
						resolve(event.tan);
					}
				});
			});
		},
		async call<T>(operation: StudioRequest["operation"]): Promise<T> {
			const done = Promise.withResolvers<StudioReceipt>();
			const request = parseStudioRequest({
				type: "studio.request",
				requestId: crypto.randomUUID(),
				runtimeEpoch: 1,
				operation,
			});
			await dispatcher.dispatch(request, (_id, body) => {
				if (body.type === "studio.receipt" && body.status !== "accepted") done.resolve(body);
			});
			const receipt = await done.promise;
			if (receipt.status !== "completed") throw new Error(receipt.error?.message ?? receipt.status);
			return receipt.result as T;
		},
		dispose() {
			unsubscribe();
			dispatcher.dispose();
			projector.dispose();
			runtime.dispose();
		},
	};
}

describe("Tangent over the Studio Bridge", () => {
	useMockWorkspace("studio-tan-bridge-", "studio-tan-bridge", { headless: true });
	test("reopens a parked clone from disk, routes follow-ups and aborts without calling the main agent", async () => {
		await using kit = new LeanSessionKit("studio-tan-sdk-", { keys: ["openai"] });
		vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Network disabled in this test"));
		const waiting = Promise.withResolvers<void>();
		const replies = ["initial report", "targeted reply", "stopped reply"];
		mockSessionStream(
			() => replies.shift() ?? "unexpected request",
			async (_model, ctx, options) => {
				const latest = ctx.messages.findLast(message => message.role === "user");
				if (JSON.stringify(latest).includes("Stop this follow-up")) {
					waiting.resolve();
					await new Promise<void>(resolve =>
						options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
					);
				}
			},
		);
		const mainModel = createMockModel({ handler: { content: ["unexpected main turn"] } });
		const settings = quietWorkerSettings({
			"task.workerThreads": 0,
			"gc.autoCompress": false,
			"marketplace.autoUpdate": "off",
		});
		const open = async (manager: SessionManager) => {
			const session = await kit.start({
				settings,
				sessionManager: manager,
				providerSessionId: "distinct-provider-cache-session",
				toolNames: [],
			});
			session.agent.streamFn = mainModel.stream;
			AgentLifecycleManager.global().setPersistedSubagentReviverFactory(
				createPersistedSubagentReviverFactory({
					session,
					authStorage: kit.authStorage,
					modelRegistry: kit.modelRegistry,
					settings,
					enableLsp: false,
				}),
				() => 0,
			);
			await hydratePersistedStudioAgents(AgentRegistry.global(), manager.getSessionFile()!);
			return session;
		};
		const manager = SessionManager.create(kit.dir.path(), kit.dir.join("sessions"));
		const first = await open(manager);
		await manager.ensureOnDisk();
		const file = manager.getSessionFile()!;
		const sessionId = manager.getSessionId();
		let bridge = connect(first);
		try {
			const { tan } = await bridge.call<{ tan: TanSessionView }>({
				kind: "tan.start",
				work: "Inspect in parallel",
				name: "Side investigation",
			});
			const tanId = tan.tanId;
			expect(tan.name).toBe("Side investigation");
			expect(typeof tan.parentMessageId).toBe("string");
			const job = first.asyncJobManager!.getJob(tan.jobId!)!;
			expect(job.request).toBe("Inspect in parallel");
			await job.promise;
			expect(job.errorText).toBeUndefined();
			expect(job.status).toBe("completed");
			expect(bridge.events.at(-1)).toMatchObject({
				tanId,
				status: "parked",
				canFollowUp: true,
				report: "initial report",
				usage: { requests: 1 },
			});
			expect(await bridge.call({ kind: "tan.list", sessionId })).toMatchObject({
				items: [{ tanId, status: "parked" }],
			});
			const output = await Bun.file(
				AgentRegistry.global()
					.get(tanId)!
					.sessionFile!.replace(/\.jsonl$/, ".md"),
			).text();
			expect(output).toBe("initial report");
			expect(mainModel.calls).toHaveLength(0);
			bridge.dispose();
			await first.dispose();
			await AgentLifecycleManager.global().dispose();
			AgentLifecycleManager.resetGlobalForTests();
			AgentRegistry.resetGlobalForTests();
			const reopened = await open(await SessionManager.open(file));
			bridge = connect(reopened);
			expect(await bridge.call({ kind: "tan.get", sessionId, tanId })).toMatchObject({
				tan: { status: "parked", canFollowUp: true, report: "initial report" },
			});
			await expect(
				bridge.call({ kind: "tan.followUp", sessionId, tanId: "Main", text: "wrong target" }),
			).rejects.toThrow();
			const { followUpId } = await bridge.call<{ followUpId: string }>({
				kind: "tan.followUp",
				sessionId,
				tanId,
				text: "Follow up on your finding",
			});
			const followUp = (await bridge.waitFor(view => !!view.followUps[0] && view.followUps[0].status !== "running"))
				.followUps[0];
			expect(followUp?.error).toBeUndefined();
			expect(followUp).toMatchObject({
				id: followUpId,
				reply: "targeted reply",
				status: "completed",
				usage: { requests: 1 },
			});
			expect(AgentRegistry.global().get(tanId)?.status).toBe("parked");
			await bridge.call({ kind: "tan.followUp", sessionId, tanId, text: "Stop this follow-up" });
			await waiting.promise;
			expect(await bridge.call({ kind: "tan.abort", sessionId, tanId })).toMatchObject({
				tan: { status: "aborted", canFollowUp: false },
			});
			await bridge.waitFor(view => view.followUps[1]?.status === "failed");
			expect((await bridge.call<{ tan: TanSessionView }>({ kind: "tan.get", sessionId, tanId })).tan).toEqual(
				bridge.events.at(-1)!,
			);
			expect(mainModel.calls).toHaveLength(0);
			expect(JSON.stringify(reopened.messages)).not.toContain("Follow up on your finding");
		} finally {
			bridge.dispose();
		}
	}, 35_000);
});
