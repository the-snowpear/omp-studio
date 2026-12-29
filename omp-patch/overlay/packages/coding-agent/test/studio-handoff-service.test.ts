import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import { getProjectDir, setProjectDir } from "@oh-my-pi/pi-utils";
import { LeanSessionKit } from "./helpers/sdk-lean-session";
import { SessionManager } from "../src/session/session-manager";
import type { LocalHandoffBrief } from "../src/studio/generated/contracts/session-portability";
import { StudioSessionPortabilityService } from "../src/studio/services/session-portability-service";
import type { AgentSession } from "../src/session/agent-session";
import { StudioHandoffService } from "../src/studio/services/handoff-service";

test("handoff compacts the active session in the background while an existing reply streams", async () => {
	const complete = Promise.withResolvers<{ summary: string }>();
	const seen: unknown[] = [];
	const session = {
		sessionId: "same-session",
		isStreaming: true,
		isCompacting: false,
		getVibeModeState: () => undefined,
		sessionManager: { getBranch: () => [{ type: "message" }, { type: "message" }] },
		compact: (...args: unknown[]) => {
			seen.push(args);
			return complete.promise;
		},
	} as unknown as AgentSession;
	const service = new StudioHandoffService(session);
	const running = service.handoff("focus on the parser");
	expect(seen).toEqual([["focus on the parser", { mode: "handoff" }]]);
	expect(StudioHandoffService.running(session)).toBe(true);
	await expect(service.handoff()).rejects.toMatchObject({ code: "BUSY_COMPACTING" });
	complete.resolve({ summary: "# Handoff" });
	expect(await running).toEqual({ handedOff: true, sessionId: "same-session", document: "# Handoff" });
	expect(StudioHandoffService.running(session)).toBe(false);
});

test("save-only handoff writes the current branch as a native artifact without a model or a new session", async () => {
	await using kit = new LeanSessionKit("studio-save-local-handoff-");
	const cwd = kit.dir.path();
	const manager = SessionManager.create(cwd, kit.dir.join("sessions"));
	const session = await kit.start({ cwd, sessionManager: manager, toolNames: [], rules: [] });
	const service = new StudioSessionPortabilityService(session);
	const operation = { kind: "session.handoff.local.save", sessionId: session.sessionId } as const;
	await expect(service.execute(operation)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
	manager.appendMessage({ role: "user", content: "Inspect the queue", timestamp: Date.now() });
	const leaf = manager.getLeafId();
	const { savedPath } = (await service.execute(operation)) as { savedPath: string };
	expect(JSON.parse(await fs.readFile(savedPath, "utf8"))).toMatchObject({ cwd, requests: ["Inspect the queue"] });
	expect(session.sessionId).toBe(operation.sessionId);
	expect(manager.getLeafId()).toBe(leaf);
	expect(session.isStreaming).toBe(false);
});

test("a local handoff creates a durable fresh session with only the edited brief", async () => {
	await using kit = new LeanSessionKit("studio-local-handoff-");
	const cwd = kit.dir.path();
	const sessionManager = SessionManager.create(cwd, kit.dir.join("sessions"));
	const session = await kit.start({ cwd, sessionManager, toolNames: [], rules: [] });
	const service = new StudioSessionPortabilityService(session);
	const source = session.sessionId;
	sessionManager.appendMessage({ role: "user", content: "Inspect the build", timestamp: Date.now() });
	const prepared = (await service.execute({
		kind: "session.handoff.local.prepare",
		sessionId: source,
		customInstructions: "Record next steps",
	})) as LocalHandoffBrief;
	expect(prepared.source).toBe("local");
	expect(prepared.brief).toContain("Inspect the build");
	expect(prepared.brief).toContain("Record next steps");
	const result = await service.execute({
		kind: "session.handoff.local.commit",
		sessionId: source,
		brief: "Edited follow-up",
	});
	expect(session.sessionId).not.toBe(source);
	expect(result).toEqual({ handedOff: true, sessionId: source, newSessionId: session.sessionId });
	const retained = sessionManager
		.getBranchView()
		.filter(entry => entry.type === "custom_message" || entry.type === "message");
	expect(retained).toHaveLength(1);
	expect(retained[0]).toMatchObject({ type: "custom_message", content: "Edited follow-up" });
	expect(await fs.readFile(sessionManager.getSessionFile()!, "utf8")).toContain("Edited follow-up");
});

test("move follows the selected directory and only records a notice for a nonempty session", async () => {
	await using kit = new LeanSessionKit("studio-session-move-");
	const initialProject = getProjectDir();
	const origin = kit.dir.join("before");
	const target = kit.dir.join("after");
	await fs.mkdir(origin);
	await fs.mkdir(target);
	const manager = SessionManager.create(origin, SessionManager.getDefaultSessionDir(origin, kit.dir.path()));
	const session = await kit.start({ cwd: origin, sessionManager: manager, toolNames: [], rules: [] });
	const service = new StudioSessionPortabilityService(session);
	try {
		expect(await service.execute({ kind: "session.move", sessionId: session.sessionId, targetPath: target })).toEqual(
			{ moved: true, cwd: target, silent: true },
		);
		expect(manager.getCwd()).toBe(target);
		expect(session.messages).toHaveLength(0);
		await session.sendCustomMessage({ customType: "note", content: "existing conversation", display: true });
		expect(await service.execute({ kind: "session.move", sessionId: session.sessionId, targetPath: origin })).toEqual(
			{ moved: true, cwd: origin, silent: false },
		);
		expect(manager.getCwd()).toBe(origin);
		expect(
			manager
				.getBranchView()
				.filter(entry => entry.type === "custom_message" && entry.customType === "session-move"),
		).toHaveLength(1);
	} finally {
		setProjectDir(initialProject);
	}
});
