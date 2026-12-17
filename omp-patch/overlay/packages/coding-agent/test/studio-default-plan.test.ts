import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { Settings } from "../src/config/settings";
import { ModelRegistry } from "../src/config/model-registry";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionManager } from "../src/session/session-manager";
import { createStudioHostRuntime, runStudioHostMode } from "../src/studio/studio-host-mode";
import { StudioStateProjector } from "../src/studio/state-projector";
import { resolveLocalUrlToPath } from "../src/internal-urls";
import { sessionLocalProtocolOptions } from "../src/internal-urls/context";
import { type DeferredContentRef, parseSessionTranscriptReadBlockInput } from "../src/studio/conversation-protocol";

test("Studio applies the default Plan only to a fresh session", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-default-plan-"));
	const auth = await AuthStorage.create(join(directory, "auth.db"));
	try {
		for (const freshSession of [true, false]) {
			const session = new AgentSession({
				agent: new Agent(),
				sessionManager: SessionManager.inMemory(),
				settings: Settings.isolated({ "plan.defaultOnStartup": true }),
				modelRegistry: new ModelRegistry(auth),
			});
			try {
				await runStudioHostMode(
					session,
					{ runtimeEpoch: 1 },
					async runtime => {
						expect(runtime.services.modes.state().plan?.status).toBe(freshSession ? "active" : undefined);
					},
					{ freshSession, createBridge: () => ({ start: async () => {}, stop: async () => {} }) },
				);
			} finally {
				await session.dispose();
			}
		}
	} finally {
		auth.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("a clipped review reads its own edited version and retires handles on save, close and reopen", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-plan-body-"));
	const auth = await AuthStorage.create(join(directory, "auth.db"));
	const session = new AgentSession({
		agent: new Agent(),
		sessionManager: SessionManager.create(directory, directory),
		settings: Settings.isolated(),
		modelRegistry: new ModelRegistry(auth),
	});
	const runtime = createStudioHostRuntime(session, { runtimeEpoch: 1 }, () => "plan-body");
	const projector = new StudioStateProjector(runtime);
	const { modes, transcript } = runtime.services;
	const read = (reference: DeferredContentRef) => {
		const { ref, version } = reference;
		let text = "",
			offset = 0;
		for (;;) {
			const page = transcript.readBlock(
				parseSessionTranscriptReadBlockInput({
					sessionId: session.sessionId,
					ref,
					version,
					offset,
					maxEncodedBytes: 96 * 1024,
				}),
			);
			text += page.text;
			if (page.nextOffset === undefined) return text;
			offset = page.nextOffset;
		}
	};
	try {
		const path = "local://alpha-plan.md",
			prefix = "a".repeat(250 * 1024);
		await Bun.write(
			resolveLocalUrlToPath(path, sessionLocalProtocolOptions(session.sessionManager)),
			prefix + "before",
		);
		await modes.enterPlan();
		await session.peekPlanProposalHandler()!("alpha");
		const initial = projector.snapshot().plan!;
		expect(initial.body).toHaveLength(32768);
		expect(read(initial.bodyRef!)).toBe(prefix + "before");
		const markdown = prefix + "after";
		await modes.executeReview({
			kind: "mode.plan.review.save",
			sessionId: session.sessionId,
			reviewId: initial.bodyRef!.reviewId,
			markdown,
		});
		const saved = projector.snapshot().plan!;
		expect(saved.body).toBe(initial.body);
		expect(() => read(initial.bodyRef!)).toThrow();
		expect(() =>
			transcript.readBlock(
				parseSessionTranscriptReadBlockInput({
					sessionId: session.sessionId,
					relocate: { itemId: saved.bodyRef!.reviewId, blockIndex: 0, part: "text" },
				}),
			),
		).toThrow();
		expect(read(saved.bodyRef!)).toBe(markdown);
		await modes.respondPlanReview("dismiss");
		expect(projector.snapshot().plan?.bodyRef).toBeUndefined();
		expect(() => read(saved.bodyRef!)).toThrow();
		await modes.openPlanReview();
		const reopened = projector.snapshot().plan!.bodyRef!;
		expect(reopened.reviewId).not.toBe(saved.bodyRef!.reviewId);
		expect(read(reopened)).toBe(markdown);
		expect(() => read(saved.bodyRef!)).toThrow();
	} finally {
		projector.dispose();
		runtime.dispose();
		await session.dispose();
		auth.close();
		await rm(directory, { recursive: true, force: true });
	}
});
