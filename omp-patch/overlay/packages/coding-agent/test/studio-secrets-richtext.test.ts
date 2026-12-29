import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentMessage } from "@oh-my-pi/pi-agent-core";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import { CredentialCipher } from "@oh-my-pi/pi-ai/auth/credential-cipher";
import { buildWireReferenceResolver } from "../src/atoms/session-refs";
import { Settings } from "../src/config/settings";
import { SessionSecrets } from "../src/secrets/session-secrets";
import { cfgSecretsEnabled } from "../src/secrets/settings";
import { UserSecretStore } from "../src/secrets/store";
import type { AgentSession } from "../src/session/agent-session";
import { parseStudioRequest } from "../src/studio/bridge-protocol";
import type { ConversationRuntimeEvent } from "../src/studio/conversation-protocol";
import { type SecretsOperation, type SecretAtom } from "../src/studio/secrets-protocol";
import { StudioSecretsService } from "../src/studio/services/secrets-service";
import { ConversationLiveProjector } from "../src/studio/services/conversation-live-projector";
import { projectBodyAtoms } from "../src/studio/services/session-transcript-service";
import { SessionControlService } from "../src/studio/services/session-control-service";

const value = `ghp_${"aB3x9kQ7".repeat(5)}`;

async function fixture(encrypted = true) {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-lock-chips-"));
	const store = await UserSecretStore.open(root, { cipher: new CredentialCipher(Buffer.alloc(32, 29)) });
	const settings = Settings.isolated();
	const registry = new SessionSecrets(settings, root, () => root, root);
	let reads = 0;
	const session = {
		settings,
		sessionId: "session-a",
		isStreaming: false,
		isCompacting: false,
		queuedMessageCount: 0,
		get obfuscator() {
			return registry.obfuscator;
		},
		get userSecretStore() {
			reads++;
			return Promise.resolve(encrypted ? store : { encrypted: false });
		},
		registerNamedSecret: registry.register.bind(registry),
		removeEphemeralSecret: registry.removeEphemeral.bind(registry),
		activateNamedSecret: async (id: string) => {
			const secret = store.get(id);
			if (secret !== undefined) await registry.register(id, secret);
			return registry.atom(id);
		},
	} as unknown as AgentSession;
	const service = new StudioSecretsService(session, new SessionControlService(session));
	const invoke = async (operation: SecretsOperation) => {
		const request = parseStudioRequest({
			type: "studio.request",
			requestId: crypto.randomUUID(),
			runtimeEpoch: 1,
			operation,
		});
		// Replay signatures are computed only after admission detached values.
		expect(JSON.stringify(request)).not.toContain(value);
		return service.execute(request.operation as SecretsOperation);
	};
	return {
		store,
		registry,
		service,
		session,
		invoke,
		reads: () => reads,
		close: async () => {
			registry.dispose();
			store.close();
			await fs.rm(root, { recursive: true, force: true });
		},
	};
}

test("paste is registered inside Runtime and returns value-free atoms without opening the vault", async () => {
	const f = await fixture();
	try {
		const result = (await f.invoke({
			kind: "secrets.detectPaste",
			sessionId: "session-a",
			text: `SERVICE_TOKEN=${value}`,
		})) as { detected: boolean; atoms: SecretAtom[]; richText: unknown[] };
		expect(result.detected).toBe(true);
		expect(result.atoms).toHaveLength(1);
		expect(result.atoms[0]?.ephemeral).toBe(true);
		expect(JSON.stringify(result)).not.toContain(value);
		expect(f.reads()).toBe(0);
		expect(f.store.listMeta()).toEqual([]);
		expect(f.registry.obfuscator?.getNamedSecrets()[0]?.value).toBe(value);
		const meta = await f.invoke({ kind: "secrets.listMeta", sessionId: "session-a" });
		expect(meta).toEqual({ optedIn: false, vaultAvailable: false, entries: [] });
		expect(f.reads()).toBe(0);
	} finally {
		await f.close();
	}
});

test("removing a numbered session secret leaves other grants usable even while protection is off", async () => {
	const f = await fixture();
	try {
		const register = (value: string) => f.invoke({ kind: "secrets.register", sessionId: "session-a", value });
		await register(value);
		await register("second test-only secret");
		await f.registry.register("saved", "user-authorized saved secret");
		cfgSecretsEnabled.override(f.session.settings, "off");
		await f.registry.reconfigure();
		expect(await f.invoke({ kind: "secrets.session.list", sessionId: "session-a" })).toEqual({
			items: [
				{ n: 1, ref: "#1" },
				{ n: 2, ref: "#2" },
			],
		});
		expect(await f.invoke({ kind: "secrets.session.remove", sessionId: "session-a", ref: "#1" })).toEqual({
			removed: true,
			ref: "#1",
		});
		expect(f.registry.obfuscator?.getNamedSecrets().map(entry => entry.value)).toEqual([
			"second test-only secret",
			"user-authorized saved secret",
		]);
		expect(await f.invoke({ kind: "secrets.session.remove", sessionId: "session-a", ref: 2 })).toEqual({
			removed: true,
			ref: "#2",
		});
		expect(await f.invoke({ kind: "secrets.session.list", sessionId: "session-a" })).toEqual({ items: [] });
		expect(f.reads()).toBe(0);
	} finally {
		await f.close();
	}
});

test("disabling secret protection preserves pasted text without registering or opening the vault", async () => {
	const f = await fixture();
	try {
		cfgSecretsEnabled.override(f.session.settings, "off");
		const result = await f.invoke({ kind: "secrets.detectPaste", sessionId: "session-a", text: value });
		expect(result).toEqual({ detected: false, richText: [value], atoms: [] });
		expect(f.registry.obfuscator).toBeUndefined();
		expect(f.reads()).toBe(0);
	} finally {
		await f.close();
	}
});

test("naming requires a session opt-in and only writes encrypted storage", async () => {
	const f = await fixture();
	try {
		const detected = (await f.invoke({ kind: "secrets.detectPaste", sessionId: "session-a", text: value })) as {
			atoms: SecretAtom[];
		};
		const withoutGrant = (await f.invoke({
			kind: "secrets.register",
			sessionId: "session-a",
			atom: detected.atoms[0],
			name: "deploy",
		})) as { saved: boolean; atom: SecretAtom };
		expect(withoutGrant.saved).toBe(false);
		expect(withoutGrant.atom.ephemeral).toBe(true);
		expect(f.store.listMeta()).toHaveLength(0);
		await f.invoke({ kind: "secrets.listMeta", sessionId: "session-a", optIn: true });
		const saved = (await f.invoke({
			kind: "secrets.register",
			sessionId: "session-a",
			atom: detected.atoms[0],
			name: "deploy",
		})) as { saved: boolean; atom: SecretAtom };
		expect(saved).toMatchObject({ saved: true, atom: { kind: "secret", id: "deploy", ephemeral: false } });
		expect(JSON.stringify(saved)).not.toContain(value);
		expect(f.store.get("deploy")).toBe(value);
		await f.invoke({ kind: "secrets.listMeta", sessionId: "session-a", optIn: false });
		expect(await f.invoke({ kind: "secrets.activate", sessionId: "session-a", id: "deploy" })).toEqual({});
		(f.session as unknown as { sessionId: string }).sessionId = "session-b";
		expect(await f.invoke({ kind: "secrets.listMeta", sessionId: "session-b" })).toMatchObject({
			optedIn: false,
			entries: [],
		});
	} finally {
		await f.close();
	}
});

test("unavailable keychain keeps naming session-only and never uses the native plaintext fallback", async () => {
	const f = await fixture(false);
	try {
		await f.invoke({ kind: "secrets.listMeta", sessionId: "session-a", optIn: true });
		const result = await f.invoke({ kind: "secrets.register", sessionId: "session-a", value, name: "deploy" });
		expect(result).toMatchObject({ saved: false, atom: { ephemeral: true } });
		expect(f.store.listMeta()).toEqual([]);
		expect(JSON.stringify(result)).not.toContain(value);
	} finally {
		await f.close();
	}
});

test("duplicate secret names stay clear and unknown native errors never expose the value", async () => {
	const f = await fixture();
	const previous = process.env.OMP_STUDIO_LOCALE;
	try {
		await f.invoke({ kind: "secrets.listMeta", sessionId: "session-a", optIn: true });
		await f.invoke({ kind: "secrets.register", sessionId: "session-a", value, name: "deploy" });
		for (const [locale, message] of [
			["zh", "秘密名称已存在。"],
			["en", "Secret name already exists"],
		]) {
			process.env.OMP_STUDIO_LOCALE = locale;
			await expect(
				f.invoke({ kind: "secrets.register", sessionId: "session-a", value, name: "deploy" }),
			).rejects.toMatchObject({ code: "INVALID_ARGUMENT", message });
		}
		f.session.registerNamedSecret = async () => {
			throw new Error(`Native storage rejected ${value}`);
		};
		await expect(
			f.invoke({ kind: "secrets.register", sessionId: "session-a", value, name: "another" }),
		).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
			message: "Secret operation unavailable; input was not inserted as plaintext",
		});
	} finally {
		if (previous === undefined) delete process.env.OMP_STUDIO_LOCALE;
		else process.env.OMP_STUDIO_LOCALE = previous;
		await f.close();
	}
});

test("provider references resolve only against session atoms; naked SEC stays literal", () => {
	const user: AgentMessage = {
		role: "user",
		timestamp: 1,
		content: "attachments",
		richText: [
			{ type: "image", n: 1, ref: 3, blob: "not-public-image-bytes" },
			{ type: "video", n: 2, ref: 4, link: "/tmp/clip.mp4" },
			{ type: "paste", n: 1, ref: 5, wrapped: true, content: "paste body" },
			{ type: "model", agent: "m1", name: "Review", selector: "provider/model" },
		],
	};
	const resolver = buildWireReferenceResolver([user]);
	const projected = projectBodyAtoms("See $$IMG3$$ $$VID4$$ $$ATT5$$ $$MDL1$$ $$SEC1$$", "session-a", resolver);
	expect(Object.keys(projected.atomReferences ?? {})).toEqual(["$$IMG3$$", "$$VID4$$", "$$ATT5$$", "$$MDL1$$"]);
	expect(projected.richText?.at(-1)).toBe(" $$SEC1$$");
	expect(JSON.stringify(projected)).not.toContain("not-public-image-bytes");
	expect(projected.atomReferences?.["$$IMG3$$"]?.sessionId).toBe("session-a");
	expect(projectBodyAtoms("$$IMG3$$ $$SEC1$$", "session-b", buildWireReferenceResolver([]))).toEqual({});
});

test("text/thinking terminal snapshots correct emitted deltas with replace", () => {
	for (const blockType of ["text", "thinking"] as const) {
		const events: ConversationRuntimeEvent[] = [];
		const projector = new ConversationLiveProjector({
			sessionId: "session-a",
			runtimeEpoch: 1,
			reserveMessageId: () => "message-a",
			coalesceCharThreshold: 1,
		});
		projector.onEvent(event => events.push(event));
		const message = {
			role: "assistant",
			timestamp: 1,
			content: [blockType === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" }],
			stopReason: "stop",
		} as unknown as AssistantMessage;
		projector.project({ type: "message_start", message });
		projector.project({
			type: "message_update",
			message,
			assistantMessageEvent: {
				type: blockType === "text" ? "text_delta" : "thinking_delta",
				contentIndex: 0,
				delta: "prefix",
				partial: message,
			},
		});
		projector.project({
			type: "message_update",
			message,
			assistantMessageEvent: {
				type: blockType === "text" ? "text_end" : "thinking_end",
				contentIndex: 0,
				content: "corrected $$SEC1$$",
				partial: message,
			},
		});
		const deltas = events.filter(event => event.kind === "conversation.message.delta");
		expect(deltas).toHaveLength(2);
		expect(deltas[1]).toMatchObject({ blockType, delta: "corrected $$SEC1$$", updateMode: "replace" });
		projector.dispose();
	}
});

test("session-control forwards authored atoms through prompt and mid-turn follow-up", async () => {
	const seen: unknown[] = [];
	const richText = [{ type: "secret" as const, id: "e-test", ephemeral: true }];
	const session = {
		isStreaming: false,
		isCompacting: false,
		queuedMessageCount: 0,
		prompt: async (_: string, options: unknown) => {
			seen.push(options);
			return true;
		},
		followUp: async (_: string, _images: unknown, options: unknown) => {
			seen.push(options);
		},
	};
	const control = new SessionControlService(
		session as unknown as ConstructorParameters<typeof SessionControlService>[0],
	);
	await control.prompt("", undefined, undefined, richText);
	session.isStreaming = true;
	await control.prompt("", undefined, undefined, richText);
	expect(seen).toEqual([{ images: undefined, richText }, { richText }]);
	session.isStreaming = false;
	await control.prompt("/release draft", undefined, undefined, ["/release draft"], true);
	expect(seen.at(-1)).toMatchObject({ richText: ["/release draft"], expandPromptTemplates: false });
	session.isStreaming = true;
	await expect(control.prompt("/release draft", undefined, undefined, undefined, true)).rejects.toThrow();
	expect(seen).toHaveLength(3);
});
