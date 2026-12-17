import { describe, expect, test, vi } from "bun:test";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { AgentLifecycleManager } from "../src/registry/agent-lifecycle";
import type { AgentSession } from "../src/session/agent-session";
import { SessionManager } from "../src/session/session-manager";
import { StudioBridgeDispatcher } from "../src/studio/bridge-dispatcher";
import { parseStudioRequest, type StudioReceipt, type StudioRequest } from "../src/studio/bridge-protocol";
import { createStudioHostRuntime } from "../src/studio/host/bootstrap";
import { StudioStateProjector } from "../src/studio/state-projector";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { quietWorkerSettings, useMockWorkspace } from "./helpers/Ucodingagen10";

function connect(session: AgentSession) {
	const runtime = createStudioHostRuntime(session, { runtimeEpoch: 1 });
	const projector = new StudioStateProjector(runtime);
	const dispatcher = new StudioBridgeDispatcher(runtime, projector, () => {});
	const confirmed: { id: string; itemId: string }[] = [];
	const off = runtime.services.conversation!.onEvent(event => {
		if (event.kind === "conversation.message.completed" && event.item.clientSubmissionId)
			confirmed.push({ id: event.item.clientSubmissionId, itemId: event.item.itemId });
	});
	return {
		confirmed,
		async send(operation: StudioRequest["operation"]) {
			const request = parseStudioRequest({
				type: "studio.request",
				requestId: crypto.randomUUID(),
				runtimeEpoch: 1,
				operation,
			});
			const done = Promise.withResolvers<StudioReceipt>();
			await dispatcher.dispatch(request, (_id, body) => {
				if (body.type === "studio.receipt" && body.status !== "accepted") done.resolve(body);
			});
			const receipt = await done.promise;
			if (receipt.status !== "completed") throw new Error(receipt.error?.message ?? receipt.status);
			return receipt.result as { delivery: string; clientSubmissionId: string; itemId: string; duplicate?: boolean };
		},
		dispose() {
			off();
			dispatcher.dispose();
			projector.dispose();
			runtime.dispose();
		},
	};
}

describe("Studio v3 submission identity", () => {
	useMockWorkspace("studio-turn-bridge-", "studio-turn-bridge", { headless: true });
	test("plain and quoted user rows survive receipt loss and a cold reopen without invoking the model twice", async () => {
		await using kit = new LeanSessionKit("studio-turn-sdk-", { keys: ["openai"] });
		vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline test"));
		const settings = quietWorkerSettings({ "marketplace.autoUpdate": "off" });
		const model = createMockModel({ handler: { content: ["acknowledged"] } });
		let modelCalls = 0;
		const open = async (sessionManager: SessionManager) => {
			const session = await kit.start({ sessionManager, settings, toolNames: [] });
			session.agent.streamFn = (...args) => {
				modelCalls++;
				return model.stream(...args);
			};
			return session;
		};
		const manager = SessionManager.create(kit.dir.path(), kit.dir.join("sessions"));
		const sessionId = manager.getSessionId();
		const original = { kind: "turn.submit", sessionId, text: "same words", clientSubmissionId: "first" } as const;
		const quoted = { ...original, clientSubmissionId: "quoted", text: "/keep me", literal: true } as const;
		let session = await open(manager);
		let bridge = connect(session);
		try {
			const one = await bridge.send(original);
			expect(one).toMatchObject({ clientSubmissionId: "first", delivery: "written" });
			const two = await bridge.send(quoted);
			expect(two).toMatchObject({ clientSubmissionId: "quoted", delivery: "written" });
			expect(two.itemId).not.toEqual(one.itemId);
			expect(bridge.confirmed).toEqual([
				{ id: "first", itemId: one.itemId },
				{ id: "quoted", itemId: two.itemId },
			]);
			const file = manager.getSessionFile()!;
			const rows = (await Bun.file(file).text())
				.trim()
				.split("\n")
				.map(line => JSON.parse(line));
			expect(rows.filter(row => row.message?.clientSubmissionId).map(row => row.id)).toEqual([
				one.itemId,
				two.itemId,
			]);
			const steer = { kind: "core.steer", text: "adjust", clientSubmissionId: "steer" } as const;
			const queued = await bridge.send(steer);
			expect(["written", "pending"]).toContain(queued.delivery);
			await session.waitForIdle();
			await session.settleInFlightMessagePersistence();
			const checked = await bridge.send(steer);
			expect(checked).toMatchObject({ clientSubmissionId: "steer", delivery: "written", duplicate: true });
			expect(bridge.confirmed.at(-1)).toEqual({ itemId: checked.itemId, id: "steer" });
			const count = modelCalls;
			expect(count).toBeGreaterThan(0);
			bridge.dispose();
			await session.dispose();
			await AgentLifecycleManager.global().dispose();
			AgentLifecycleManager.resetGlobalForTests();
			session = await open(await SessionManager.open(file));
			bridge = connect(session);
			expect(await bridge.send(original)).toMatchObject({ itemId: one.itemId, duplicate: true });
			expect(await bridge.send(quoted)).toMatchObject({ itemId: two.itemId, duplicate: true });
			await expect(bridge.send({ ...original, text: "changed" })).rejects.toThrow();
			expect(modelCalls).toBe(count);
			expect(bridge.confirmed).toEqual([]);
			const direct = { kind: "core.prompt", clientSubmissionId: "direct", text: "new row after reopening" } as const;
			const three = await bridge.send(direct);
			expect(three.delivery).toBe("written");
			await bridge.send({ kind: "session.rewind.execute", targetId: three.itemId, restoreFiles: false });
			const reopened = session.sessionManager;
			expect(reopened.getEntry(three.itemId)).toBeUndefined();
			reopened.appendCompaction("compact prefix", undefined, two.itemId, 100);
			expect(await bridge.send(original)).toMatchObject({ itemId: one.itemId, duplicate: true });
			expect(await bridge.send(direct)).toMatchObject({ itemId: three.itemId, duplicate: true });
			expect(modelCalls).toBe(count + 1);
			await reopened.fork();
			const forked = await bridge.send({ ...original, sessionId: reopened.getSessionId() });
			expect(forked.delivery).toBe("written");
			expect(forked.itemId).not.toBe(one.itemId);
			expect(modelCalls).toBe(count + 2);
		} finally {
			bridge.dispose();
		}
	}, 30000);
});
