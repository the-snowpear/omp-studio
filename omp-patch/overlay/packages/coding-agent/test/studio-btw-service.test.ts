import { describe, expect, test } from "bun:test";
import type { AssistantMessage } from "@oh-my-pi/pi-ai";
import {
	StudioBtwService,
	type StudioBtwSessionPort,
	type StudioBtwSnapshot,
} from "@oh-my-pi/pi-coding-agent/studio/services/btw-service";

function assistant(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "openai-responses",
		provider: "openai",
		model: "test",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: 0,
	} as AssistantMessage;
}

function fixture() {
	let sessionId = "session-1";
	let leafId: string | null = "leaf-1";
	let runArgs: Parameters<StudioBtwSessionPort["runEphemeralTurn"]>[0] | undefined;
	const modelStarted = Promise.withResolvers<void>();
	const run = Promise.withResolvers<Awaited<ReturnType<StudioBtwSessionPort["runEphemeralTurn"]>>>();
	const branchCalls: unknown[][] = [];
	const session: StudioBtwSessionPort = {
		model: { api: "openai-responses", provider: "openai", id: "test" } as NonNullable<StudioBtwSessionPort["model"]>,
		isStreaming: false,
		sessionManager: { ensureOnDisk: async () => {}, getSessionId: () => sessionId, getLeafId: () => leafId },
		runEphemeralTurn: args => {
			runArgs = args;
			modelStarted.resolve();
			return run.promise;
		},
		branchFromBtw: async (...args) => {
			branchCalls.push(args);
			sessionId = "session-2";
			leafId = "leaf-2";
			return { cancelled: false };
		},
	};
	const service = new StudioBtwService(session, {
		idGenerator: () => "ephemeral-1",
		tokenGenerator: () => "opaque-branch-token",
	});
	return {
		service,
		session,
		run,
		modelStarted: modelStarted.promise,
		branchCalls,
		runArgs: () => runArgs,
		setLeaf: (value: string) => (leafId = value),
	};
}

test("a session switch during a history read cannot relabel the previous session's topics", async () => {
	const { service, session } = fixture();
	const pending = service.historyList();
	session.sessionManager.getSessionId = () => "next-session";
	await expect(pending).rejects.toMatchObject({ code: "INTERACTION_STALE" });
	expect(await service.historyList()).toEqual({ sessionId: "next-session", topics: [] });
});

test("sending a previous topic's offer keeps that turn's images after another question", async () => {
	const { session } = fixture();
	const original = { type: "image" as const, mimeType: "image/png", data: "YWJj" };
	const sent: unknown[] = [];
	const service = new StudioBtwService(session, {
		injectEnabled: () => true,
		sendInjection: async (_text, _id, images) => {
			sent.push(images);
		},
	});
	session.runEphemeralTurn = async () => {
		const replyText = "<inject>Use it.</inject>";
		return { replyText, assistantMessage: assistant(replyText), messages: [assistant(replyText)] };
	};
	const ask = async (data: string) => {
		const answer = Promise.withResolvers<StudioBtwSnapshot>();
		const off = service.onChange(state => {
			if (state.status === "completed") answer.resolve(state);
		});
		service.ask("look here", [{ ...original, data }]);
		const snapshot = await answer.promise;
		off();
		return snapshot;
	};
	const first = await ask(original.data);
	await ask("ZGVm");
	await service.inject(first.injection!.id);
	expect(sent).toEqual([[original]]);
});

test("ordinary BTW history copies the displayed questions and steers one confirmed revision only once", async () => {
	const { session } = fixture();
	const answers = ["First answer", "Second answer", "Third answer"];
	session.runEphemeralTurn = async () => {
		const replyText = answers.shift()!;
		return { replyText, assistantMessage: assistant(replyText), messages: [assistant(replyText)] };
	};
	const delivered: string[] = [];
	let refuse = true;
	const service = new StudioBtwService(session, {
		sendInjection: async text => {
			if (refuse) {
				refuse = false;
				throw new Error("busy");
			}
			delivered.push(text);
		},
	});
	const wait = () =>
		new Promise<void>(resolve => {
			const off = service.onChange(state => {
				if (state.status === "completed") {
					off();
					resolve();
				}
			});
		});
	let finished = wait();
	const { ephemeralId: topic } = service.ask("expanded question", undefined, "Visible title");
	await finished;
	const first = await service.historyRead(topic);
	finished = wait();
	await service.followUp(topic, "Next question");
	await finished;
	const current = await service.historyRead(topic);
	expect(current.conversation?.text).toBe(
		"Q: Visible title\n\nA: First answer\n\nQ: Next question\n\nA: Second answer",
	);
	const steer = () => service.steer(current.sessionId, topic, current.conversation!.revision);
	await expect(service.steer(first.sessionId, topic, first.conversation!.revision)).rejects.toMatchObject({
		code: "INTERACTION_STALE",
	});
	await expect(steer()).rejects.toThrow("busy");
	expect((await service.historyRead(topic)).conversation?.transfer).toBe("ready");
	await Promise.all([steer(), steer()]);
	await steer();
	expect(delivered).toHaveLength(1);
	expect(delivered[0]).toContain(current.conversation!.text);
	expect((await service.historyRead(topic)).conversation?.transfer).toBe("sent");
	finished = wait();
	await service.followUp(topic, "Another question");
	await finished;
	expect((await service.historyRead(topic)).conversation?.transfer).toBe("ready");
	service.dispose();
});

describe("Aside while main works", () => {
	test("streams a request to main once, then reuses read results in the next question of this run", async () => {
		const { session, modelStarted, run, runArgs } = fixture();
		const firstRun = session.runEphemeralTurn;
		const sent = Promise.withResolvers<string>();
		const answered = Promise.withResolvers<StudioBtwSnapshot>();
		const delivered: string[] = [];
		let calls = 0;
		const messages: string[] = [];
		session.runEphemeralTurn = async args => {
			calls++;
			messages.push(JSON.stringify(args.history));
			expect(args.readTools?.names).toEqual(expect.arrayContaining(["read", "grep", "glob"]));
			if (calls === 1) return firstRun(args);
			return { replyText: "Second", assistantMessage: assistant("Second"), messages: [assistant("Second")] };
		};
		const service = new StudioBtwService(session, {
			asideEnabled: () => true,
			sendInjection: async text => {
				delivered.push(text);
				sent.resolve(text);
			},
		});
		service.onChange(state => {
			if (state.turnIndex === 1 && state.status === "completed") answered.resolve(state);
		});
		const first = service.askWhileWorking("Change the test");
		await modelStarted;
		const second = service.askWhileWorking("What was the result?");
		expect(second).toMatchObject({ topicId: first.topicId, queued: true });
		expect(calls).toBe(1);
		runArgs()?.onTextDelta?.("<inject>Update the test.</inj");
		runArgs()?.onTextDelta?.("ect>");
		expect(await sent.promise).toContain("Update the test.");
		expect(service.get(first.ephemeralId).status).toBe("running");
		const replyText = "<inject>Update the test.</inject>Done";
		run.resolve({
			replyText,
			assistantMessage: assistant(replyText),
			messages: [assistant("Read result"), assistant(replyText)],
		});
		expect(await answered.promise).toMatchObject({ topicId: first.topicId, text: "Second", working: true });
		expect(messages[1]).toContain("Read result");
		const history = await service.historyRead(first.topicId);
		expect(history.conversation?.text).toContain("Second");
		expect(history.conversation?.transfer).toBeUndefined();
		expect(delivered).toHaveLength(1);
		expect(calls).toBe(2);
		service.endWorkingSpan(false);
		await service.settle();
		service.dispose();
	});

	test("a stop before main admits a streamed action keeps the original ahead of the waiting questions", async () => {
		const { session, run, modelStarted, runArgs } = fixture();
		const sending = Promise.withResolvers<void>();
		const returned: string[] = [];
		const service = new StudioBtwService(session, {
			asideEnabled: () => true,
			sendInjection: async (_text, _id, _images, signal) => {
				sending.resolve();
				await new Promise<void>((_, reject) =>
					signal!.addEventListener("abort", () => reject(signal!.reason), { once: true }),
				);
			},
			returnQuestions: async (_id, pending, stopped) => {
				expect(stopped).toBe(true);
				returned.push(...pending.map(item => item.question));
			},
		});
		const first = service.askWhileWorking("original action");
		await modelStarted;
		service.askWhileWorking("second");
		runArgs()?.onTextDelta?.("On it.<inject>Draft");
		expect(service.get(first.ephemeralId).text).toBe("On it.");
		runArgs()?.onTextDelta?.("</inject>");
		await sending.promise;
		service.endWorkingSpan(true);
		run.resolve({ messages: [], replyText: "late", assistantMessage: assistant("late") });
		await service.settle();
		expect(returned).toEqual(["original action", "second"]);
		service.dispose();
	});

	test("re-queues a failed Aside question when automatic steering failed", async () => {
		const { session, run, modelStarted, runArgs } = fixture();
		const steerAttempted = Promise.withResolvers<void>();
		const failed = Promise.withResolvers<void>();
		const returned: string[] = [];
		const service = new StudioBtwService(session, {
			asideEnabled: () => true,
			sendInjection: async () => {
				steerAttempted.resolve();
				throw new Error("main refused injection");
			},
			returnQuestions: async (_id, pending, stopped) => {
				expect(stopped).toBe(true);
				returned.push(...pending.map(item => item.question));
			},
		});
		service.onChange(state => {
			if (state.status === "failed") failed.resolve();
		});
		const first = service.askWhileWorking("preserve this question");
		await modelStarted;
		service.askWhileWorking("second");
		runArgs()?.onTextDelta?.("<inject>Try sending</inject>");
		await steerAttempted.promise;
		run.reject(new Error("side turn failed"));
		await failed.promise;
		await service.settle();
		expect(service.get(first.ephemeralId).status).toBe("failed");
		expect(returned).toEqual(["preserve this question", "second"]);
		service.dispose();
	});

	test.each([true, false])("hands unanswered questions back once and in order on stop=%s", async stopped => {
		const { session, run, modelStarted } = fixture();
		const returned: unknown[] = [];
		const service = new StudioBtwService(session, {
			asideEnabled: () => true,
			returnQuestions: async (id, pending, stop) => {
				returned.push([id, pending.map(item => item.question), stop]);
				return stop ? "held" : "sent";
			},
		});
		const first = service.askWhileWorking("  keep whitespace  ");
		await modelStarted;
		service.askWhileWorking("second");
		service.endWorkingSpan(stopped);
		service.endWorkingSpan(stopped);
		run.resolve({ messages: [], replyText: "late", assistantMessage: assistant("late") });
		await service.settle();
		expect(service.get(first.ephemeralId)).toMatchObject({
			status: "aborted",
			queued: 0,
			handBack: { count: 2, state: stopped ? "held" : "sent" },
		});
		expect(returned).toEqual([["session-1", ["  keep whitespace  ", "second"], stopped]]);
		service.dispose();
	});
});

describe("WP-041 StudioBtwService", () => {
	test("streams path-free state, completes, copies, and branches once", async () => {
		const { service, run, runArgs, branchCalls, modelStarted } = fixture();
		const images = [{ type: "image" as const, mimeType: "image/png", data: "aW1hZ2U=" }];
		const started = service.ask("Why did this fail?", images);
		await modelStarted;
		expect(started).toEqual({ ephemeralId: "ephemeral-1", branchToken: "opaque-branch-token", status: "running" });
		runArgs()?.onTextDelta?.("partial ");
		expect(service.get(started.ephemeralId)).toMatchObject({
			ephemeralId: "ephemeral-1",
			status: "running",
			text: "partial ",
		});
		run.resolve({ messages: [], replyText: "final answer", assistantMessage: assistant("provider answer") });
		await Bun.sleep(0);
		expect(service.get(started.ephemeralId)).toMatchObject({
			ephemeralId: "ephemeral-1",
			status: "completed",
			text: "final answer",
			copy: "final answer",
		});
		await expect(service.branch(started.ephemeralId, started.branchToken)).resolves.toEqual({
			branched: true,
			newSessionId: "session-2",
			newLeafId: "leaf-2",
		});
		expect(branchCalls).toHaveLength(1);
		expect(branchCalls[0]?.[4]).toEqual(images);
		expect(runArgs()?.replyMaxBytes).toBe(Number.POSITIVE_INFINITY);
		expect(JSON.stringify(service.get(started.ephemeralId))).not.toContain("opaque-branch-token");
		await expect(service.branch(started.ephemeralId, started.branchToken)).rejects.toMatchObject({
			code: "INTERACTION_STALE",
		});
	});

	test("wrong token, changed session, overlap, abort, failure, and output limits fail closed", async () => {
		const { service, run, runArgs, modelStarted } = fixture();
		const started = service.ask("question");
		await modelStarted;
		expect(() => service.ask("overlap")).toThrow("already running");
		await expect(service.branch(started.ephemeralId, "wrong")).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		service.abort(started.ephemeralId);
		expect(runArgs()?.signal?.aborted).toBe(true);
		expect(service.get(started.ephemeralId).status).toBe("aborted");
		run.reject(new Error("C:/secret/session.jsonl"));
		await Bun.sleep(0);
		expect(JSON.stringify(service.get(started.ephemeralId))).not.toContain("secret");

		const second = fixture();
		const secondStarted = second.service.ask("question");
		second.run.resolve({ messages: [], replyText: "answer", assistantMessage: assistant("answer") });
		await Bun.sleep(0);
		second.setLeaf("changed");
		await expect(second.service.branch(secondStarted.ephemeralId, secondStarted.branchToken)).rejects.toMatchObject({
			code: "INTERACTION_STALE",
		});

		const limited = fixture();
		const limitedService = new StudioBtwService(limited.session, {
			idGenerator: () => "limited",
			tokenGenerator: () => "token",
			maxTextBytes: 3,
		});
		const limitedStarted = limitedService.ask("question");
		await limited.modelStarted;
		limited.runArgs()?.onTextDelta?.("four");
		expect(limitedService.get(limitedStarted.ephemeralId)).toMatchObject({
			status: "failed",
			error: { code: "OUTPUT_LIMIT" },
		});
	});

	test("branch cancellation or failure restores the token so a retry is not stale", async () => {
		const cancelled = fixture();
		cancelled.session.branchFromBtw = async () => ({ cancelled: true });
		const cancelledStarted = cancelled.service.ask("question");
		cancelled.run.resolve({ messages: [], replyText: "answer", assistantMessage: assistant("answer") });
		await Bun.sleep(0);
		await expect(
			cancelled.service.branch(cancelledStarted.ephemeralId, cancelledStarted.branchToken),
		).resolves.toEqual({
			branched: false,
			reason: "cancelled",
		});
		await expect(
			cancelled.service.branch(cancelledStarted.ephemeralId, cancelledStarted.branchToken),
		).resolves.toEqual({
			branched: false,
			reason: "cancelled",
		});

		const failing = fixture();
		let attempts = 0;
		failing.session.branchFromBtw = async () => {
			attempts += 1;
			if (attempts === 1) throw new Error("disk full");
			return { cancelled: false };
		};
		const failingStarted = failing.service.ask("question");
		failing.run.resolve({ messages: [], replyText: "answer", assistantMessage: assistant("answer") });
		await Bun.sleep(0);
		await expect(
			failing.service.branch(failingStarted.ephemeralId, failingStarted.branchToken),
		).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
		});
		await expect(failing.service.branch(failingStarted.ephemeralId, failingStarted.branchToken)).resolves.toEqual({
			branched: true,
			newSessionId: "session-1",
			newLeafId: "leaf-1",
		});
		expect(attempts).toBe(2);
	});

	test("coalesces streaming emits and never swallows the terminal snapshot", async () => {
		const { session, run, runArgs, modelStarted } = fixture();
		const service = new StudioBtwService(session, {
			idGenerator: () => "coalesced",
			tokenGenerator: () => "token",
			coalesceIntervalMs: 5,
		});
		const snapshots: StudioBtwSnapshot[] = [];
		service.onChange(snapshot => snapshots.push(snapshot));
		const started = service.ask("why did this fail?");
		await modelStarted;
		expect(started.ephemeralId).toBe("coalesced");
		expect(snapshots.map(snapshot => snapshot.status)).toEqual(["running"]);

		for (const delta of ["a", "b", "c", "d"]) runArgs()?.onTextDelta?.(delta);
		// Every delta is accumulated on the record; only one frame is emitted.
		expect(snapshots).toHaveLength(1);
		expect(service.get(started.ephemeralId).text).toBe("abcd");
		await Bun.sleep(20);
		expect(snapshots).toHaveLength(2);
		expect(snapshots[1]).toMatchObject({ ephemeralId: "coalesced", status: "running", text: "abcd" });

		runArgs()?.onTextDelta?.("e");
		run.resolve({ messages: [], replyText: "abcde", assistantMessage: assistant("abcde") });
		await Bun.sleep(0);
		expect(snapshots).toHaveLength(3);
		expect(snapshots[2]).toMatchObject({
			ephemeralId: "coalesced",
			status: "completed",
			text: "abcde",
			copy: "abcde",
		});
		// The terminal emit cancels the frame the last delta had scheduled, so
		// `running` can never land after `completed`.
		await Bun.sleep(20);
		expect(snapshots).toHaveLength(3);
	});
});
