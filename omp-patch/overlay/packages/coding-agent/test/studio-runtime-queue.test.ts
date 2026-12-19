import { expect, test } from "bun:test";
import "../src/studio/runtime-ports";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { flattenRichText } from "@oh-my-pi/pi-wire";
import { tagImageAttachmentSource } from "../src/utils/image-source";
import { ModelRegistry } from "../src/config/model-registry";
import { Settings } from "../src/config/settings";
import { SessionSecrets } from "../src/secrets/session-secrets";
import { AgentSession } from "../src/session/agent-session";
import { AuthStorage } from "../src/session/auth-storage";
import { SessionControlService } from "../src/studio/services/session-control-service";
import { convertToLlm } from "../src/session/messages";
import { SessionManager } from "../src/session/session-manager";
import { StudioRuntimeQueueService } from "../src/studio/services/runtime-queue-service";
import { readSessionCapabilities } from "../src/studio/services/composer-mentions-service";
import { type RuntimeQueueResult } from "../src/studio/runtime-queue-protocol";

test("cancel only the advertised next-turn compaction, reject a stale branch", () => {
	let leaf = "a";
	let cancelled = false;
	const session = {
		sessionId: "s",
		sessionManager: { getLeafId: () => leaf },
		model: { provider: "local", id: "smol" },
		getQueuedMessageEntries: () => [],
		getPendingColdCompaction: () =>
			cancelled
				? undefined
				: {
						method: "shake",
						reason: "model-switch",
						targetTokens: 6000,
						contextTokens: 30000,
						thresholdTokens: 24000,
					},
		cancelPendingColdCompaction: () => (cancelled = true),
	} as unknown as AgentSession;
	const queue = new StudioRuntimeQueueService(session);
	const before = readSessionCapabilities(session).pendingCompaction!;
	expect(before).toMatchObject({ method: "shake", reason: "model-switch", targetTokens: 6000 });
	leaf = "b";
	expect(() => queue.execute({ kind: "session.compaction.cancel", sessionId: "s", id: before.id })).toThrow("changed");
	expect(cancelled).toBe(false);
	const current = readSessionCapabilities(session).pendingCompaction!;
	queue.execute({ kind: "session.compaction.cancel", sessionId: "s", id: current.id });
	expect(readSessionCapabilities(session).pendingCompaction).toBeUndefined();
	expect(session.model?.id).toBe("smol");
});

test("identity-based edits and promotion retain the exact duplicate's image companions without replay", async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-queue-"));
	const auth = await AuthStorage.create(path.join(directory, "auth.db"));
	auth.keys.setRuntime("anthropic", "test-only");
	const mock = createMockModel({ responses: [{ content: ["first"] }, { content: ["next"] }] });
	const agent = new Agent({
		getApiKey: () => "test-only",
		initialState: { model: getBundledModel("anthropic", "claude-sonnet-4-5")!, systemPrompt: [], tools: [] },
		convertToLlm,
		streamFn: mock.stream,
	});
	const session = new AgentSession({
		agent,
		sessionManager: SessionManager.inMemory(),
		settings: Settings.isolated({ "compaction.enabled": false }),
		modelRegistry: new ModelRegistry(auth, path.join(directory, "models.yml")),
	});
	const service = new StudioRuntimeQueueService(session);
	const image = tagImageAttachmentSource(
		{
			type: "image",
			mimeType: "image/png",
			data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
		},
		"/private/second.png",
		"image",
	);
	let before: RuntimeQueueResult | undefined;
	let after: RuntimeQueueResult | undefined;
	let once = false;
	let staleRejected = false;
	let deliveringSnapshot: RuntimeQueueResult | undefined;
	const stopWatching = agent.onQueueChange(() => {
		const snapshot = service.get();
		if (snapshot.entries.some(entry => entry.state === "inFlight")) deliveringSnapshot = snapshot;
	});
	agent.setOnBeforeYield(async () => {
		if (once) return;
		once = true;
		await session.followUp("duplicate");
		await session.followUp("duplicate", [image]);
		before = service.get();
		const [first, second] = before.entries;
		service.execute({
			kind: "session.queue.entry.remove",
			sessionId: session.sessionId,
			id: first!.id,
			queue: "followUp",
		});
		try {
			service.execute({
				kind: "session.queue.edit",
				sessionId: session.sessionId,
				id: second!.id,
				queue: "followUp",
				expectedText: "stale",
				text: "incorrect",
			});
		} catch {
			staleRejected = true;
		}
		service.execute({
			kind: "session.queue.edit",
			sessionId: session.sessionId,
			id: second!.id,
			queue: "followUp",
			expectedText: second!.text,
			text: "edited",
		});
		after = service.execute({
			kind: "session.queue.promote",
			sessionId: session.sessionId,
			id: second!.id,
			queue: "followUp",
		});
	});
	try {
		await session.prompt("start");
		await session.waitForIdle();
		expect(before?.entries).toHaveLength(2);
		expect(before?.entries[0]?.id).not.toBe(before?.entries[1]?.id);
		expect(staleRejected).toBe(true);
		expect(after?.entries).toHaveLength(1);
		expect(after?.entries[0]).toMatchObject({
			id: before!.entries[1]!.id,
			text: "edited",
			queue: "steering",
			imageCount: 1,
		});
		const wire = JSON.stringify(after);
		expect(wire).not.toContain(image.data);
		expect(wire).not.toContain("/private/");
		expect(mock.calls).toHaveLength(2);
		const delivered = JSON.stringify(mock.calls[1]!.context.messages);
		expect(delivered).toContain("edited");
		expect(delivered).toContain("/private/second.png");
		expect(
			mock.calls[1]!.context.messages.filter(message => message.role === "user")
				.flatMap(message => (typeof message.content === "string" ? [] : message.content))
				.filter(part => part.type === "image"),
		).toHaveLength(1);
		expect(delivered).not.toContain("duplicate");
		expect(deliveringSnapshot?.entries).toEqual([
			expect.objectContaining({ id: before!.entries[1]!.id, state: "inFlight", editable: false, imageCount: 1 }),
		]);
		expect(service.get().entries).toEqual([]);
		expect(() =>
			service.execute({
				kind: "session.queue.entry.remove",
				sessionId: session.sessionId,
				id: before!.entries[1]!.id,
				queue: "steering",
			}),
		).toThrow("no longer queued");
		expect(() => service.execute({ kind: "session.queue.get", sessionId: "other" })).toThrow("another session");
	} finally {
		stopWatching();
		await session.dispose();
		auth.close();
		await fs.rm(directory, { recursive: true, force: true });
	}
});

test("queue edits preserve a leading paste and untouched grants through hold and restore", async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-queue-stop-"));
	const auth = await AuthStorage.create(path.join(directory, "auth.db"));
	auth.keys.setRuntime("anthropic", "test-only");
	const mock = createMockModel({
		responses: [{ content: ["interrupted"], delayMs: 1000 }, { content: ["restored"] }],
	});
	const settings = Settings.isolated({ "compaction.enabled": false, "secrets.enabled": "auto" });
	const secrets = new SessionSecrets(settings, directory, () => directory, directory);
	const agent = new Agent({
		getApiKey: () => "test-only",
		initialState: { model: getBundledModel("anthropic", "claude-sonnet-4-5")!, systemPrompt: [], tools: [] },
		convertToLlm: (messages, model) => convertToLlm(messages, model, secrets.obfuscator),
		streamFn: mock.stream,
	});
	const session = new AgentSession({
		agent,
		sessionManager: SessionManager.inMemory(),
		settings,
		secrets,
		modelRegistry: new ModelRegistry(auth, path.join(directory, "models.yml")),
	});
	const service = new StudioRuntimeQueueService(session);
	const control = new SessionControlService(session);
	const image = tagImageAttachmentSource(
		{
			type: "image",
			mimeType: "image/png",
			data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
		},
		"/private/preserved.png",
		"image",
	);
	try {
		const named = { type: "secret", id: "queued-credential" } as const;
		const ephemeral = { type: "secret", id: "queued-temporary", ephemeral: true } as const;
		const removed = { type: "secret", id: "queued-removed" } as const;
		const namedValue = "synthetic-queued-named-884";
		const ephemeralValue = "synthetic-queued-ephemeral-311";
		const removedValue = "synthetic-queued-removed-593";
		const namedGrant = await session.registerNamedSecret(named.id, namedValue);
		const ephemeralGrant = await session.registerNamedSecret(ephemeral.id, ephemeralValue, { ephemeral: true });
		const removedGrant = await session.registerNamedSecret(removed.id, removedValue);
		const pasteText = "  line one\r\nline two";
		const deletedPasteText = "superseded attachment";
		const original = `${pasteText}
inspect @s:${named.id} alongside the release notes and screenshot. Retire @s:${removed.id} before dawn. ${deletedPasteText}`;
		const revised = original
			.trimStart()
			.replace("inspect", "verify")
			.replace("dawn", "sunset")
			.replace(removed.id, `${removed.id}-later`)
			.replace(` ${deletedPasteText}`, "");
		const edited = revised.replaceAll("\r\n", "\n");
		const prompt = session.prompt("start");
		while (!mock.calls.length) await Bun.sleep(5);
		await session.followUp(original, [image], {
			richText: [
				{ type: "paste", n: 1, wrapped: true, content: pasteText },
				"\ninspect ",
				named,
				" alongside the release ",
				ephemeral,
				"notes and ",
				{ type: "image", n: 1 },
				"screenshot. Retire ",
				removed,
				" before dawn. ",
				{ type: "paste", n: 2, wrapped: true, content: deletedPasteText },
			],
		});
		const id = service.get().entries[0]!.id;
		const originalAtoms = flattenRichText(
			agent.peekFollowUpQueue().findLast(message => message.role === "user")?.richText ?? [],
		).filter(part => typeof part !== "string" && part.type !== "md");
		expect(originalAtoms.map(part => part.type)).toEqual(["paste", "secret", "secret", "image", "secret", "paste"]);
		expect(originalAtoms.find(part => part.type === "image")).toMatchObject({ n: 1, ref: 1 });
		await control.abort();
		await prompt;
		await session.waitForIdle();
		expect(mock.calls).toHaveLength(1);
		expect(agent.hasQueuedMessages()).toBe(false);
		expect(session.hasHeldQueuedMessages).toBe(true);
		const held = service.get();
		expect(held.entries).toHaveLength(1);
		expect(held.entries[0]).toMatchObject({ id, text: original.trimStart(), state: "held", imageCount: 1 });
		service.execute({
			kind: "session.queue.edit",
			sessionId: session.sessionId,
			id,
			queue: "followUp",
			expectedText: held.entries[0]!.text,
			text: edited,
		});
		expect(service.get().entries[0]).toMatchObject({
			id,
			text: revised,
			state: "held",
			imageCount: 1,
		});
		service.execute({ kind: "session.queue.restore", sessionId: session.sessionId, id, queue: "followUp" });
		const restoredAtoms = flattenRichText(
			agent.peekFollowUpQueue().findLast(message => message.role === "user")?.richText ?? [],
		).filter(part => typeof part !== "string" && part.type !== "md");
		expect(restoredAtoms).toEqual(originalAtoms.slice(0, -2));
		for (const [index, atom] of restoredAtoms.entries()) expect(atom).toBe(originalAtoms[index]);
		expect(session.hasHeldQueuedMessages).toBe(false);
		await session.waitForIdle();
		expect(mock.calls).toHaveLength(2);
		const delivered = mock.calls[1]!.context.messages.filter(message => message.role === "user").at(-1)!;
		const blocks = typeof delivered.content === "string" ? [] : delivered.content;
		expect(blocks.filter(part => part.type === "image")).toHaveLength(1);
		const text = blocks
			.filter(part => part.type === "text")
			.map(part => part.text)
			.join("");
		expect(text).toContain(
			`verify ${namedGrant.placeholder} alongside the release ${ephemeralGrant.placeholder}notes`,
		);
		expect(text).toContain(`<ATT id="1">\n${pasteText}\n</ATT>`);
		expect(text).toContain(`screenshot. Retire @s:${removed.id}-later before sunset.`);
		expect(text).not.toContain(deletedPasteText);
		expect(text).not.toContain(removedGrant.placeholder);
		for (const value of [namedValue, ephemeralValue, removedValue]) expect(text).not.toContain(value);
		expect(JSON.stringify(mock.calls[1]!.context.messages)).toContain("/private/preserved.png");
		expect(service.get().entries).toEqual([]);
	} finally {
		await session.dispose();
		auth.close();
		await fs.rm(directory, { recursive: true, force: true });
	}
});
