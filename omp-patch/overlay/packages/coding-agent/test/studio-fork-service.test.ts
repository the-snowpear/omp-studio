import { expect, test, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Agent } from "@oh-my-pi/pi-agent-core";
import { createMockModel } from "@oh-my-pi/pi-ai/providers/mock";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { ModelRegistry } from "../src/config/model-registry";
import { ChangeJournal } from "../src/commit/selective/journal";
import { Settings } from "../src/config/settings";
import { AgentSession } from "../src/session/agent-session";
import { CHANGE_BLOBS_DIR } from "../src/session/artifacts-dir-entries";
import { AuthStorage } from "../src/session/auth-storage";
import { convertToLlm } from "../src/session/messages";
import { SessionManager } from "../src/session/session-manager";
import { resolveLocalRoot } from "../src/internal-urls/local-root";
import { StudioComposerAttachments } from "../src/studio/services/composer-attachment-service";
import { StudioForkService } from "../src/studio/services/fork-service";
import { StudioTreeService } from "../src/studio/services/tree-service";
import { readSessionCapabilities } from "../src/studio/services/composer-mentions-service";
import { StudioForkGrantsService } from "../src/studio/services/fork-grants-service";
import { SessionControlService } from "../src/studio/services/session-control-service";
import type { StudioForkGrantBinding, StudioForkGrantPackage } from "../src/studio/generated/contracts/protocol";
import type { RichTextPart } from "@oh-my-pi/pi-wire";
import { SessionSecrets } from "../src/secrets/session-secrets";
import { cfgSecretsEnabled } from "../src/secrets/settings";
import { StudioSecretsService } from "../src/studio/services/secrets-service";
import { StudioRewindService } from "../src/studio/services/rewind-service";
import { ConversationLiveProjector } from "../src/studio/services/conversation-live-projector";
import { completedMessageBranchNav } from "../src/studio/services/session-transcript-service";
import type { ConversationRuntimeEvent } from "../src/studio/conversation-protocol";

async function fixture(persist = true) {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-fork-"));
	const auth = await AuthStorage.create(path.join(directory, "auth.db"));
	auth.keys.setRuntime("anthropic", "test-only");
	const mock = createMockModel({
		responses: [{ content: ["original completed"], delayMs: 500 }, { content: ["queued completed"] }],
	});
	const agent = new Agent({
		getApiKey: () => "test-only",
		initialState: { model: getBundledModel("anthropic", "claude-sonnet-4-5")!, systemPrompt: [], tools: [] },
		convertToLlm,
		streamFn: mock.stream,
	});
	const manager = persist
		? SessionManager.create(directory, path.join(directory, "sessions"))
		: SessionManager.inMemory(directory);
	const settings = Settings.isolated({ "compaction.enabled": false });
	const registry = new SessionSecrets(settings, directory, () => directory, directory);
	const session = new AgentSession({
		agent,
		sessionManager: manager,
		settings,
		secrets: registry,
		modelRegistry: new ModelRegistry(auth, path.join(directory, "models.yml")),
	});
	return {
		directory,
		manager,
		session,
		mock,
		async destination(clone: SessionManager) {
			const secrets = new SessionSecrets(settings, directory, () => directory, directory);
			await secrets.load(clone.getBranch());
			const cloneModel = createMockModel({ responses: [{ content: ["clone completed"] }] });
			const destination = new AgentSession({
				agent: new Agent({
					getApiKey: () => "test-only",
					initialState: { model: getBundledModel("anthropic", "claude-sonnet-4-5")!, systemPrompt: [], tools: [] },
					convertToLlm,
					streamFn: cloneModel.stream,
				}),
				sessionManager: clone,
				settings,
				secrets,
				modelRegistry: new ModelRegistry(auth, path.join(directory, "models.yml")),
			});
			return { session: destination, model: cloneModel };
		},
		async open(id: string) {
			const file = (await fs.readdir(path.join(directory, "sessions"))).find(name => name.endsWith(`_${id}.jsonl`))!;
			return SessionManager.open(path.join(directory, "sessions", file), undefined, undefined, {
				suppressBreadcrumb: true,
			});
		},
		async close() {
			await session.dispose();
			await manager.close();
			auth.close();
			await fs.rm(directory, { recursive: true, force: true });
		},
	};
}

test("Esc before the first output restores the prompt and images, keeping later queued input", async () => {
	const f = await fixture();
	try {
		const { session, manager } = f;
		const service = new StudioTreeService(session);
		const control = new SessionControlService(session);
		const image = { type: "image" as const, mimeType: "image/png", data: "iVBORw0KGgo=" };
		const turn = session.prompt("Edit this", { images: [image] });
		while (!f.mock.calls.length) await Bun.sleep(5);
		const promptId = readSessionCapabilities(session).withdrawablePromptId;
		expect(promptId).toBeTruthy();
		await session.followUp("Keep this");
		const outcome = await service.interrupt("escape", { sessionId: session.sessionId, promptId: promptId! }, () =>
			control.abort(),
		);
		await turn;
		expect(outcome).toMatchObject({
			withdrawn: { editorText: expect.stringContaining("Edit this"), editorImages: [image] },
		});
		expect(manager.getBranch().some(entry => entry.id === promptId)).toBe(false);
		expect(manager.getEntry(promptId!)).toBeDefined();
		expect(session.getQueuedMessageEntries()).toContainEqual(
			expect.objectContaining({ text: "Keep this", state: "held" }),
		);
	} finally {
		await f.close();
	}
});

for (const mode of ["head", "before-user"] as const)
	test(`streaming ${mode} fork preserves source identity, stream and queued input`, async () => {
		const f = await fixture();
		const abort = spyOn(f.session, "abort");
		try {
			const sourceId = f.session.sessionId;
			const prompt = f.session.prompt("source request");
			while (!f.mock.calls.length) await Bun.sleep(5);
			await f.session.followUp("source queued input");
			const target = f.manager
				.getEntries()
				.find(entry => entry.type === "message" && entry.message.role === "user")!;
			const result = await new StudioForkService(f.session).fork(
				mode === "head" ? { mode: "head" } : { mode: "before-user", targetId: target.id },
			);
			expect(abort).not.toHaveBeenCalled();
			expect(f.session.sessionId).toBe(sourceId);
			expect(f.session.isStreaming).toBe(true);
			await prompt;
			await f.session.waitForIdle();
			expect(f.mock.calls).toHaveLength(2);
			expect(JSON.stringify(f.mock.calls[1]!.context.messages)).toContain("source queued input");
			const clone = await f.open(result.newSessionId);
			try {
				expect(JSON.stringify(clone.getEntries())).not.toContain("source queued input");
			} finally {
				await clone.close();
			}
		} finally {
			abort.mockRestore();
			await f.close();
		}
	});

test("an explicitly interrupting rewind stops the live reply and restores its prompt", async () => {
	const f = await fixture();
	try {
		const prompt = f.session.prompt("Change direction");
		while (!f.mock.calls.length) await Bun.sleep(5);
		const target = f.manager
			.getBranch()
			.findLast(entry => entry.type === "message" && entry.message.role === "user")!;
		const rewind = new StudioRewindService(f.session);
		await expect(rewind.execute({ targetId: target.id, restoreFiles: false })).rejects.toMatchObject({
			code: "BUSY_STREAMING",
		});
		const preview = await rewind.preview({ sessionId: f.session.sessionId, targetId: target.id });
		const result = await rewind.execute({
			targetId: target.id,
			restoreFiles: false,
			stopInFlight: true,
			previewToken: preview.previewToken,
		});
		await prompt;
		expect(f.session.isStreaming).toBe(false);
		expect(result.editorText).toBe("Change direction");
	} finally {
		await f.close();
	}
});

test("forking before a user prompt leaves its hidden audio prelude with the original turn", async () => {
	const f = await fixture();
	try {
		const previous = f.manager.appendMessage({ role: "user", content: "keep this", timestamp: Date.now() });
		const prelude = f.manager.appendCustomMessageEntry("audio-attachment", "audio metadata", false, {}, "user");
		const targetId = f.manager.appendMessage({ role: "user", content: "listen", timestamp: Date.now() });
		const result = await new StudioForkService(f.session).fork({ mode: "before-user", targetId });
		expect(result.keptItemIds).toEqual([previous]);
		expect(f.manager.getEntry(prelude)).toBeDefined();
		expect(result.editorText).toBe("listen");
	} finally {
		await f.close();
	}
});

test.skipIf(process.platform !== "win32")(
	"a long-path fork can replay a completed audio attachment, never an unfinished upload",
	async () => {
		const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-audio-fork-"));
		const sessions = path.join(directory, "s".repeat(Math.max(1, 141 - directory.length)));
		const manager = SessionManager.create(directory, sessions);
		const attachments = new StudioComposerAttachments({
			sessionId: manager.getSessionId(),
			sessionManager: manager,
		} as AgentSession);
		let clone: SessionManager | undefined;
		const files: string[] = [];
		try {
			const original = resolveLocalRoot(manager);
			expect(original.startsWith(directory)).toBe(false);
			const data = Buffer.from("test-audio").toString("base64");
			const imported = await attachments.import({ name: "voice.wav", data });
			files.push(imported.path);
			await attachments.import({ name: "recording.wav", data, uploadId: "partial", final: false });
			const leaf = manager.appendMessage({
				role: "user",
				content: "listen",
				richText: [{ type: "audio", n: 1, link: imported.uri }],
				timestamp: Date.now(),
			});
			clone = await manager.cloneBranch(leaf);
			const copied = resolveLocalRoot(clone!);
			files.push(path.join(copied, path.basename(imported.path)));
			expect(copied).not.toBe(original);
			expect(await fs.readdir(copied)).toEqual([path.basename(imported.path)]);
			expect(await fs.readFile(files[1]!, "base64")).toBe(data);
		} finally {
			await attachments.dispose();
			await clone?.close();
			await manager.close();
			for (const file of files) {
				await fs.rm(file, { force: true });
				await fs.rmdir(path.dirname(file)).catch(() => {});
			}
			await fs.rm(directory, { recursive: true, force: true });
		}
	},
);

test("before first user produces a reloadable empty clone and preserves SVG and authored chips", async () => {
	const f = await fixture();
	try {
		const richText = [
			"edit ",
			{ type: "mention" as const, url: "file:///src/a.ts", category: "file" as const, label: "a.ts" },
			{ type: "secret" as const, id: "secret-id", n: 1 },
			{ type: "image" as const, n: 1, link: "local://img.svg" },
		];
		const id = f.manager.appendMessage({
			role: "user",
			content: [
				{ type: "text", text: "edit this" },
				{ type: "image", mimeType: "image/svg+xml", data: "PHN2Zy8+" },
			],
			richText,
			timestamp: Date.now(),
		});
		const preset = { preset: "review", roles: { judge: null }, defaultThinkingLevel: "auto" as const };
		f.session.setModelPreset(preset);
		const originalLeaf = f.manager.getLeafId();
		const result = await new StudioForkService(f.session).fork({ mode: "before-user", targetId: id });
		expect(result).toMatchObject({
			hasMessages: false,
			editorText: "edit this",
			editorRichText: richText,
			editorImages: [{ type: "image", mimeType: "image/svg+xml", data: "PHN2Zy8+" }],
		});
		expect(f.manager.getLeafId()).toBe(originalLeaf);
		const clone = await f.open(result.newSessionId);
		try {
			expect(clone.getBranch().filter(entry => entry.type === "message")).toEqual([]);
			expect(clone.getModelPreset()).toEqual(preset);
		} finally {
			await clone.close();
		}
	} finally {
		await f.close();
	}
});

test("after-entry includes recorded tool results and repairs only the clone's unfinished batch", async () => {
	const f = await fixture();
	try {
		f.manager.appendMessage({ role: "user", content: "run tools", timestamp: Date.now() });
		const assistant = f.manager.appendMessage({
			role: "assistant",
			content: [
				{ type: "toolCall", id: "done", name: "read", arguments: {} },
				{ type: "toolCall", id: "pending", name: "read", arguments: {} },
			],
			api: "anthropic-messages",
			provider: "anthropic",
			model: "test",
			usage: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "toolUse",
			timestamp: Date.now(),
		});
		f.manager.appendCustomEntry("label-like", {});
		const resultId = f.manager.appendMessage({
			role: "toolResult",
			toolCallId: "done",
			toolName: "read",
			content: [{ type: "text", text: "local://1.txt" }],
			isError: false,
			timestamp: Date.now(),
		});
		await fs.mkdir(f.manager.getArtifactsDir()!, { recursive: true });
		await Bun.write(path.join(f.manager.getArtifactsDir()!, "1.txt"), "artifact bytes");
		await Bun.write(path.join(f.manager.getArtifactsDir()!, "local", "changes.jsonl"), "user artifact");
		await Bun.write(path.join(f.manager.getArtifactsDir()!, "changes.jsonl"), "source journal");
		await Bun.write(path.join(f.manager.getArtifactsDir()!, "rewind-undo", "old.json"), "source undo");
		const sourceEntries = JSON.stringify(f.manager.getEntries());
		const result = await new StudioForkService(f.session).fork({ mode: "after-entry", targetId: assistant });
		expect(result.keptItemIds).toContain(resultId);
		expect(JSON.stringify(f.manager.getEntries())).toBe(sourceEntries);
		const clone = await f.open(result.newSessionId);
		try {
			const results = clone
				.getEntries()
				.filter(entry => entry.type === "message" && entry.message.role === "toolResult");
			expect(results).toHaveLength(2);
			expect(JSON.stringify(results)).toContain("pending");
			expect(await Bun.file(path.join(clone.getArtifactsDir()!, "1.txt")).text()).toBe("artifact bytes");
			expect(await Bun.file(path.join(clone.getArtifactsDir()!, "local", "changes.jsonl")).text()).toBe(
				"user artifact",
			);
			expect(await Bun.file(path.join(clone.getArtifactsDir()!, "changes.jsonl")).exists()).toBe(false);
			expect(await fs.readdir(clone.getArtifactsDir()!)).not.toContain("rewind-undo");
		} finally {
			await clone.close();
		}
	} finally {
		await f.close();
	}
});

test("fork leaves the parent journal blobs behind but copies ordinary nested artifacts", async () => {
	const f = await fixture();
	try {
		const artifacts = f.manager.getArtifactsDir()!;
		const journal = ChangeJournal.at(artifacts);
		journal.recordChange({
			agent: "Main",
			tool: "write",
			path: path.join(f.directory, "file.txt"),
			before: "baseline",
			after: "updated",
		});
		await journal.flush();
		await Bun.write(path.join(artifacts, "local", CHANGE_BLOBS_DIR, "report.txt"), "user artifact");
		const parentBlobs = await fs.readdir(path.join(artifacts, CHANGE_BLOBS_DIR));
		const result = await new StudioForkService(f.session).fork();
		const clone = await f.open(result.newSessionId);
		try {
			const destination = clone.getArtifactsDir()!;
			expect(await fs.readdir(destination)).not.toContain(CHANGE_BLOBS_DIR);
			expect(await fs.readdir(path.join(artifacts, CHANGE_BLOBS_DIR))).toEqual(parentBlobs);
			expect(await Bun.file(path.join(destination, "local", CHANGE_BLOBS_DIR, "report.txt")).text()).toBe(
				"user artifact",
			);
		} finally {
			await clone.close();
		}
	} finally {
		await f.close();
	}
});

test("head fork supports a zero-message persisted session without moving its identity", async () => {
	const f = await fixture();
	try {
		const source = f.session.sessionId;
		f.manager.appendSamplingChange({ temperature: 0.5 });
		const result = await new StudioForkService(f.session).fork();
		expect(result.hasMessages).toBe(false);
		expect(result.newSessionId).not.toBe(source);
		expect(f.session.sessionId).toBe(source);
		const clone = await f.open(result.newSessionId);
		expect(clone.getSamplingOverrides()).toEqual({ temperature: 0.5 });
		await clone.close();
	} finally {
		await f.close();
	}
});

test("fork captures model metadata on its branch, not later settings from an inactive sibling", async () => {
	const f = await fixture();
	try {
		const root = f.manager.appendMessage({ role: "user", content: "root", timestamp: Date.now() });
		f.manager.appendModelChange("provider/model-a");
		const branchA = f.manager.appendMessage({ role: "user", content: "branch a", timestamp: Date.now() });
		f.manager.branch(root);
		f.manager.appendModelChange("provider/model-b");
		f.manager.appendMessage({ role: "user", content: "branch b", timestamp: Date.now() });
		f.manager.branch(branchA);
		const result = await new StudioForkService(f.session).fork();
		const clone = await f.open(result.newSessionId);
		try {
			expect(
				clone
					.getEntries()
					.filter(entry => entry.type === "model_change")
					.map(entry => entry.model),
			).toEqual(["provider/model-a"]);
		} finally {
			await clone.close();
		}
	} finally {
		await f.close();
	}
});

test("fork retains selected native off-branch content and strips only its cursor metadata", async () => {
	const f = await fixture();
	try {
		const parent = f.manager.appendMessage({ role: "user", content: "parent", timestamp: Date.now() });
		const current = f.manager.appendMessage({ role: "user", content: "current", timestamp: Date.now() });
		const offBranch = f.manager.appendMessageToBranch(
			{ role: "user", content: "off branch", timestamp: Date.now() },
			parent,
		);
		expect(f.manager.getLeafId()).toBe(current);
		const result = await new StudioForkService(f.session).fork({ mode: "after-entry", targetId: offBranch });
		const clone = await f.open(result.newSessionId);
		try {
			expect(clone.getLeafId()).toBe(offBranch);
			expect(clone.getBranch().map(entry => entry.id)).toEqual([parent, offBranch]);
			expect(f.manager.getLeafId()).toBe(current);
		} finally {
			await clone.close();
		}
	} finally {
		await f.close();
	}
});

test("clone preserves the inherited prefix and starts spend above its copied baseline", async () => {
	const f = await fixture();
	try {
		f.manager.appendMessage({ role: "user", content: "source", timestamp: Date.now() });
		const inherited = f.manager.getLeafId()!;
		await f.manager.ensureOnDisk();
		const imported = await SessionManager.forkFrom(
			f.manager.getSessionFile()!,
			f.directory,
			path.join(f.directory, "sessions"),
			undefined,
			{ resetInheritedCost: true, copyArtifacts: false, suppressBreadcrumb: true },
		);
		try {
			imported.appendMessage({
				role: "assistant",
				content: [{ type: "text", text: "paid answer" }],
				api: "anthropic-messages",
				provider: "anthropic",
				model: "test",
				timestamp: Date.now(),
				stopReason: "stop",
				usage: {
					input: 10,
					output: 2,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 12,
					cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 3 },
				},
			});
			const source = JSON.stringify(imported.getEntries());
			const clone = (await imported.cloneBranch(imported.getLeafId(), { cost: 0 }))!;
			try {
				expect(clone.getHeader()?.inheritedThroughEntryId).toBe(inherited);
				expect(clone.getUsageStatistics().cost - clone.getForkBaseline()!.own).toBe(0);
				expect(clone.getForkBaseline()?.own).toBe(3);
				expect(JSON.stringify(imported.getEntries())).toBe(source);
				expect(imported.getForkBaseline()).toBeUndefined();
			} finally {
				await clone.close();
			}
		} finally {
			await imported.close();
		}
	} finally {
		await f.close();
	}
});

test("a live prompt after user rewind replaces the discarded turn without sibling navigation", async () => {
	const f = await fixture();
	const events: ConversationRuntimeEvent[] = [];
	const projector = new ConversationLiveProjector({
		sessionId: f.session.sessionId,
		runtimeEpoch: 1,
		reserveMessageId: input => f.manager.reserveMessageId(input.role),
		branchNav: (id, message) => completedMessageBranchNav(f.manager, id, message),
	});
	projector.bind(f.session);
	projector.onEvent(event => events.push(event));
	try {
		await f.session.prompt("original request");
		await f.session.waitForIdle();
		const target = f.manager.getBranch().find(entry => entry.type === "message" && entry.message.role === "user")!;
		const result = await new StudioRewindService(f.session).execute({ targetId: target.id, restoreFiles: false });
		projector.resetBranch(result.newLeafId);
		events.length = 0;
		await f.session.prompt("edited request");
		await f.session.waitForIdle();
		const completed = events.find(
			event => event.kind === "conversation.message.completed" && event.item.role === "user",
		);
		expect(completed).toMatchObject({ item: { role: "user" } });
		expect(
			completed?.kind === "conversation.message.completed" &&
				completed.item.kind === "message" &&
				completed.item.branchNav,
		).toBeUndefined();
		expect(f.manager.getEntry(target.id)).toBeUndefined();
		expect(f.manager.getTreePosition()).toBeUndefined();
	} finally {
		projector.dispose();
		await f.close();
	}
});

test("a new Worker cannot recover ephemeral secret values from a fork's public chips", async () => {
	const f = await fixture();
	const destination = new SessionSecrets(f.session.settings, f.directory, () => f.directory, f.directory);
	try {
		const secretValue = "test-only-ephemeral-value";
		await f.session.registerNamedSecret("e-fork-only", secretValue, { ephemeral: true });
		const target = f.manager.appendMessage({
			role: "user",
			content: "use secret",
			richText: [{ type: "secret", id: "e-fork-only", ephemeral: true, n: 1 }],
			timestamp: Date.now(),
		});
		const result = await new StudioForkService(f.session).fork({ mode: "before-user", targetId: target });
		const clone = await f.open(result.newSessionId);
		try {
			await destination.load(clone.getBranch());
			const fresh = {
				sessionId: result.newSessionId,
				isStreaming: false,
				isCompacting: false,
				settings: f.session.settings,
				get obfuscator() {
					return destination.obfuscator;
				},
			} as unknown as AgentSession;
			await expect(
				new StudioSecretsService(fresh).execute({
					kind: "richText.submit",
					sessionId: result.newSessionId,
					mode: "prompt",
					text: "use secret",
					richText: result.editorRichText!,
				}),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			expect(JSON.stringify(result)).not.toContain(secretValue);
			expect(await Bun.file(clone.getSessionFile()!).text()).not.toContain(secretValue);
			expect(f.session.obfuscator?.describeNamedSecret("e-fork-only")?.ephemeral).toBe(true);
		} finally {
			await clone.close();
		}
	} finally {
		destination.dispose();
		await f.close();
	}
});

test("teardown cancels suspended clone captures and releases pending capacity", async () => {
	const f = await fixture();
	try {
		await f.session.registerNamedSecret("e-deferred", "deferred-value", { ephemeral: true });
		f.manager.appendMessage({
			role: "user",
			content: "secret",
			richText: [{ type: "secret", id: "e-deferred", ephemeral: true, n: 1 }],
			timestamp: Date.now(),
		});
		for (const mode of ["disconnect", "dispose"] as const) {
			const service = new StudioForkGrantsService(f.session, "source-runtime", 7);
			const ready = Promise.withResolvers<void>();
			const nativeClone = f.manager.cloneBranch.bind(f.manager);
			const delayed = spyOn(f.manager, "cloneBranch").mockImplementation(async (...args) => {
				await ready.promise;
				return nativeClone(...args);
			});
			try {
				const pending = new StudioForkService(f.session, service).fork();
				service[mode]();
				ready.resolve();
				await expect(pending).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
				if (mode === "disconnect") {
					const captures = Array.from({ length: 32 }, () => service.capture(f.manager.getBranch()));
					expect(() => service.capture(f.manager.getBranch())).toThrow();
					service.disconnect();
					for (const capture of captures) expect(() => capture.bind("stale-clone")).toThrow();
					const next = service.capture([]);
					next.bind("fresh-clone");
					next.dispose();
					await expect(
						service.execute({
							kind: "export",
							sourceSessionId: f.session.sessionId,
							newSessionId: "fresh-clone",
						}),
					).resolves.toEqual({ package: null });
				}
			} finally {
				ready.resolve();
				delayed.mockRestore();
				service.dispose();
			}
		}
	} finally {
		await f.close();
	}
});

function bindingOf(payload: StudioForkGrantPackage): StudioForkGrantBinding {
	const { grants: _, ...binding } = payload;
	return binding;
}

test("private fork transfer restores first-user named and nested ephemeral draft authorization in a fresh Worker", async () => {
	const f = await fixture();
	const source = new StudioForkGrantsService(f.session, "source-runtime", 7);
	try {
		await f.session.registerNamedSecret("e-unrelated", "unused-ephemeral-value", { ephemeral: true });
		await f.session.registerNamedSecret("e-draft", "draft-ephemeral-value", { ephemeral: true });
		await f.session.registerNamedSecret("draft-name", "draft-named-value");
		await f.session.registerNamedSecret("unrelated-name", "unused-named-value");
		const draft: RichTextPart[] = [
			"use ",
			{ type: "secret", id: "draft-name" },
			{
				type: "paste",
				n: 1,
				content: [{ type: "paste", n: 2, content: [{ type: "secret", id: "e-draft", ephemeral: true, n: 2 }] }],
			},
		];
		const targetId = f.manager.appendMessage({
			role: "user",
			content: "use secret",
			richText: draft,
			timestamp: Date.now(),
		});
		await f.manager.ensureOnDisk();
		const before = f.session.obfuscator?.getNamedSecrets();
		const result = await new StudioForkService(f.session, source).fork({ mode: "before-user", targetId });
		const { package: payload } = await source.execute({
			kind: "export",
			sourceSessionId: result.sourceSessionId,
			newSessionId: result.newSessionId,
		});
		expect(payload?.grants.map(grant => grant.id).sort()).toEqual(["draft-name", "e-draft"]);
		expect(payload?.grants.find(grant => grant.id === "e-draft")?.n).toBe(2);
		expect(f.session.obfuscator?.getNamedSecrets()).toEqual(before);
		await expect(
			source.execute({ kind: "export", sourceSessionId: result.sourceSessionId, newSessionId: result.newSessionId }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		// Host may stop the source after export; the destination no longer calls it.
		source.dispose();
		const clone = await f.open(result.newSessionId);
		const destination = await f.destination(clone);
		const importer = new StudioForkGrantsService(destination.session, "destination-runtime", 11);
		try {
			expect(clone.getBranch()).toEqual([]);
			const secrets = new StudioSecretsService(destination.session, new SessionControlService(destination.session));
			const submit = {
				kind: "richText.submit" as const,
				sessionId: result.newSessionId,
				mode: "prompt" as const,
				text: "use secret",
				richText: result.editorRichText!,
			};
			await expect(secrets.execute(submit)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			cfgSecretsEnabled.override(destination.session.settings, "off");
			const { importToken } = await importer.execute({ kind: "prepare", binding: bindingOf(payload!) });
			await expect(importer.execute({ kind: "import", importToken, package: payload! })).resolves.toEqual({
				imported: true,
			});
			await expect(importer.execute({ kind: "import", importToken, package: payload! })).rejects.toMatchObject({
				code: "COMMAND_BLOCKED",
			});
			await expect(importer.execute({ kind: "prepare", binding: bindingOf(payload!) })).rejects.toMatchObject({
				code: "COMMAND_BLOCKED",
			});
			expect(destination.session.obfuscator?.describeNamedSecret("e-draft")).toMatchObject({
				n: 2,
				ephemeral: true,
			});
			await expect(secrets.execute(submit)).resolves.toMatchObject({ started: true });
			await destination.session.waitForIdle();
			expect(destination.model.calls).toHaveLength(1);
			expect(destination.session.obfuscator?.obfuscates()).toBe(false);
			await expect(destination.session.registerNamedSecret("new-while-off", "test-value")).rejects.toThrow(
				"disabled",
			);
			cfgSecretsEnabled.override(destination.session.settings, "auto");
			await destination.session.registerNamedSecret("e-next", "next-ephemeral-value", { ephemeral: true });
			expect(destination.session.obfuscator?.describeNamedSecret("e-next")?.n).toBe(3);
			await expect(
				secrets.execute({
					...submit,
					richText: [{ type: "paste", n: 1, content: [{ type: "secret", id: "unrelated-name" }] }],
				}),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			await clone.flush();
			for (const grant of payload!.grants) {
				expect(JSON.stringify(result)).not.toContain(grant.value);
				expect(await Bun.file(clone.getSessionFile()!).text()).not.toContain(grant.value);
			}
		} finally {
			importer.dispose();
			await destination.session.dispose();
			await clone.close();
		}
	} finally {
		source.dispose();
		await f.close();
	}
});

test("fork export is bound to captured retained native content, not later values, siblings or unregistered chips", async () => {
	const f = await fixture();
	const source = new StudioForkGrantsService(f.session, "source-runtime", 7);
	try {
		await f.session.registerNamedSecret("e-kept", "captured-value", { ephemeral: true });
		await f.session.registerNamedSecret("e-sibling", "sibling-value", { ephemeral: true });
		const kept = f.manager.appendMessage({
			role: "user",
			content: "retained",
			richText: [
				{
					type: "paste",
					n: 1,
					content: [
						{ type: "secret", id: "e-kept", ephemeral: true, n: 1 },
						{ type: "secret", id: "not-authorized" },
					],
				},
			],
			timestamp: Date.now(),
		});
		f.manager.appendMessage({
			role: "user",
			content: "excluded",
			richText: [{ type: "secret", id: "e-sibling", ephemeral: true, n: 2 }],
			timestamp: Date.now(),
		});
		const forking = new StudioForkService(f.session, source).fork({ mode: "after-entry", targetId: kept });
		await f.session.registerNamedSecret("e-kept", "changed-after-capture", { ephemeral: true });
		const result = await forking;
		const { package: payload } = await source.execute({
			kind: "export",
			sourceSessionId: result.sourceSessionId,
			newSessionId: result.newSessionId,
		});
		expect(payload?.grants).toEqual([{ id: "e-kept", value: "captured-value", ephemeral: true, n: 1 }]);
		expect(f.session.obfuscator?.getNamedSecrets().find(grant => grant.id === "e-kept")?.value).toBe(
			"changed-after-capture",
		);
		const clone = await f.open(result.newSessionId);
		try {
			expect(clone.getBranch().map(entry => entry.id)).toEqual([kept]);
			expect(await Bun.file(clone.getSessionFile()!).text()).not.toContain("captured-value");
		} finally {
			await clone.close();
		}
	} finally {
		source.dispose();
		await f.close();
	}
});

test("expired, wrong-owner, recycled, disconnected and restarted source offers fail instead of claiming no grants", async () => {
	const f = await fixture();
	let now = Date.now();
	let generation = 0;
	const source = new StudioForkGrantsService(
		f.session,
		"source-runtime",
		7,
		() => generation,
		() => now,
	);
	const fork = new StudioForkService(f.session, source);
	const exported = (result: { sourceSessionId: string; newSessionId: string }) =>
		source.execute({ kind: "export", ...result });
	try {
		const empty = await fork.fork();
		await expect(exported(empty)).resolves.toEqual({ package: null });
		await expect(exported(empty)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const wrong = await fork.fork();
		await expect(exported({ ...wrong, sourceSessionId: "wrong-source" })).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
		});
		const recycled = await fork.fork();
		generation++;
		await expect(exported(recycled)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const expired = await fork.fork();
		now += 60_001;
		await expect(exported(expired)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const disconnected = await fork.fork();
		source.disconnect();
		await expect(exported(disconnected)).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		const restarted = new StudioForkGrantsService(f.session, "restarted-runtime", 8);
		try {
			await expect(
				restarted.execute({
					kind: "export",
					sourceSessionId: empty.sourceSessionId,
					newSessionId: empty.newSessionId,
				}),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		} finally {
			restarted.dispose();
		}
	} finally {
		source.dispose();
		await f.close();
	}
});

test("destination import fences clone provenance, package binding, generation, expiry and restart before granting", async () => {
	const f = await fixture();
	let now = Date.now();
	let generation = 0;
	const source = new StudioForkGrantsService(
		f.session,
		"source-runtime",
		7,
		() => 0,
		() => now,
	);
	try {
		await f.session.registerNamedSecret("e-only", "private-fenced-value", { ephemeral: true });
		const targetId = f.manager.appendMessage({
			role: "user",
			content: "restore",
			richText: [{ type: "secret", id: "e-only", ephemeral: true, n: 1 }],
			timestamp: now,
		});
		await f.manager.ensureOnDisk();
		const result = await new StudioForkService(f.session, source).fork({ mode: "before-user", targetId });
		const { package: original } = await source.execute({
			kind: "export",
			sourceSessionId: result.sourceSessionId,
			newSessionId: result.newSessionId,
		});
		const clone = await f.open(result.newSessionId);
		const destination = await f.destination(clone);
		const importer = new StudioForkGrantsService(
			destination.session,
			"destination-runtime",
			11,
			() => generation,
			() => now,
		);
		let serial = 0;
		const payload = (): StudioForkGrantPackage => ({
			...original!,
			transferId: (++serial).toString(16).padStart(64, "0"),
			expiresAt: now + 60_000,
		});
		try {
			await expect(
				importer.execute({ kind: "prepare", binding: { ...bindingOf(payload()), newSessionId: "another-clone" } }),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			await expect(
				importer.execute({
					kind: "prepare",
					binding: { ...bindingOf(payload()), sourceSessionId: "another-source" },
				}),
			).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
			for (const mutation of [
				{ sourceRuntimeEpoch: 8 as StudioForkGrantBinding["sourceRuntimeEpoch"] },
				{ sourceRuntimeInstanceId: "another-process" as StudioForkGrantBinding["sourceRuntimeInstanceId"] },
				{ newSessionId: "another-clone" },
				{ grants: [{ id: "e-only", value: "private-fenced-value", ephemeral: true, n: -1 }] },
				{ grants: [{ id: "e-only", value: "x".repeat(256 * 1024), ephemeral: true, n: 1 }] },
			]) {
				const pack = payload();
				const { importToken } = await importer.execute({ kind: "prepare", binding: bindingOf(pack) });
				await expect(
					importer.execute({ kind: "import", importToken, package: { ...pack, ...mutation } }),
				).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
				await expect(importer.execute({ kind: "import", importToken, package: pack })).rejects.toMatchObject({
					code: "COMMAND_BLOCKED",
				});
			}
			for (const invalidate of [
				() => generation++,
				() => {
					now += 60_001;
				},
				() => importer.disconnect(),
			]) {
				const pack = payload();
				const { importToken } = await importer.execute({ kind: "prepare", binding: bindingOf(pack) });
				invalidate();
				await expect(importer.execute({ kind: "import", importToken, package: pack })).rejects.toMatchObject({
					code: "COMMAND_BLOCKED",
				});
			}
			const pack = payload();
			const { importToken } = await importer.execute({ kind: "prepare", binding: bindingOf(pack) });
			importer.dispose();
			const restarted = new StudioForkGrantsService(
				destination.session,
				"restarted-runtime",
				12,
				() => 0,
				() => now,
			);
			try {
				await expect(restarted.execute({ kind: "import", importToken, package: pack })).rejects.toMatchObject({
					code: "COMMAND_BLOCKED",
				});
			} finally {
				restarted.dispose();
			}
			expect(destination.session.obfuscator?.describeNamedSecret("e-only")).toBeUndefined();
		} finally {
			importer.dispose();
			await destination.session.dispose();
			await clone.close();
		}
	} finally {
		source.dispose();
		await f.close();
	}
});

test("nonpersisting fork refusal does not interrupt a running turn", async () => {
	const f = await fixture(false);
	try {
		const prompt = f.session.prompt("continue source");
		while (!f.mock.calls.length) await Bun.sleep(5);
		await expect(new StudioForkService(f.session).fork()).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		expect(f.session.isStreaming).toBe(true);
		await prompt;
		expect(f.session.messages.some(message => message.role === "assistant" && message.stopReason === "stop")).toBe(
			true,
		);
	} finally {
		await f.close();
	}
});
