import { describe, expect, test } from "bun:test";
import { parseStudioRequest, StudioFrameError } from "@oh-my-pi/pi-coding-agent/studio/bridge-protocol";

const base = { type: "studio.request" as const, requestId: "request-m4", runtimeEpoch: 1 };

describe("M4 Runtime protocol mirror", () => {
	test("commit, archive, evaluation and prediction failures retain the frame error boundary", () => {
		for (const operation of [
			{ kind: "commit.draft.prepare", sessionId: 123 },
			{ kind: "archive.search", sessionId: "session-1", scope: "workspace", query: 123 },
			{ kind: "browser.evaluate", expression: "1 + 1", timeoutMs: -1 },
			{ kind: "prediction.query", sessionId: "session-1", version: 0, before: "", prefix: 123 },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("link activation and WebMCP reject unusable inputs before service dispatch", () => {
		const link = {
			kind: "extensions.links.activate" as const,
			sessionId: "session-1",
			url: "omp://extension/action",
		};
		const invoke = {
			kind: "browser.webmcp.invoke" as const,
			sessionId: "session-1",
			pageId: "page-1",
			documentId: "document-1",
			name: "search",
			params: { query: "hello" },
		};
		for (const operation of [link, invoke, { ...invoke, options: { frame: "frame-1", timeout: 10000 } }]) {
			expect(parseStudioRequest({ ...base, operation }).operation).toEqual(operation);
		}
		for (const operation of [
			{ ...link, url: 123 },
			{ ...invoke, documentId: 123 },
			{ ...invoke, params: [] },
			{ ...invoke, options: { timeout: -1 } },
			{ ...invoke, options: { timeout: 0x100000000 } },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("Computer observation identities and control revision are checked before dispatch", () => {
		for (const operation of [
			{ kind: "computer.observe.open", sessionId: "session-1", consumerId: "pane-1" },
			{ kind: "computer.control.stop", sessionId: "session-1" },
			{ kind: "computer.control.continue", sessionId: "session-1", revision: 0 },
		] as const) {
			expect(parseStudioRequest({ ...base, operation }).operation).toEqual(operation);
		}
		for (const operation of [
			{ kind: "computer.observe.open", sessionId: "session-1", consumerId: 123 },
			{ kind: "computer.frame.capture", sessionId: "session-1", leaseId: "lease-1", targetId: false },
			{ kind: "computer.control.continue", sessionId: "session-1", revision: "0" },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("workbench domain entry rejects array payloads", () => {
		const operation = Object.assign([], { kind: "skills.managed.list", sessionId: "session-1" });
		expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
	});

	test("ordinary workbench reads ignore extra fields while validating their own inputs", () => {
		for (const operation of [
			{ kind: "accounts.status", refresh: true, cursor: "ignored", futureOption: true },
			{ kind: "services.list", limit: "ignored", futureOption: true },
			{ kind: "services.logs", name: "server", instanceId: "instance-1", cursor: 0, lines: 10, futureOption: true },
			{ kind: "services.leftovers.list", futureOption: true },
			{ kind: "tokens.count", text: "hello", futureOption: true },
			{ kind: "runtime.models.list", modelKind: "chat", limit: 10, lines: "ignored", futureOption: true },
			{ kind: "runtime.models.describe", selector: "openai/gpt-5", futureOption: true },
		] as const) {
			expect(parseStudioRequest({ ...base, operation }).operation).toEqual(operation);
		}
		for (const operation of [
			{ kind: "accounts.status", refresh: "yes" },
			{ kind: "services.logs", name: "server", instanceId: "instance-1", cursor: "bad" },
			{ kind: "runtime.models.list", limit: 0 },
			{ kind: "tokens.count", text: 123 },
			{ kind: "services.stop", name: "server", instanceId: "instance-1", futureOption: true },
			{ kind: "runtime.settings.get", checkHindsight: "yes" },
			{ kind: "browser.relayHost.status", sessionId: "session-1", probeHealth: "yes" },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("parses interaction responses and explicit TUI transfer", () => {
		expect(
			parseStudioRequest({
				...base,
				operation: {
					kind: "interaction.respond",
					interactionId: "interaction-1",
					commandId: "command-1",
					decision: "submit",
					value: true,
				},
			}).operation.kind,
		).toBe("interaction.respond");
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "tui.transfer", commandId: "command-1", interactionId: "interaction-1" },
			}).operation.kind,
		).toBe("tui.transfer");
	});

	test("parses fast and prewalk session operations", () => {
		for (const operation of [
			{ kind: "session.fast.set", enabled: true },
			{ kind: "session.prewalk.arm" },
			{ kind: "session.prewalk.arm", target: "@smol" },
			{ kind: "session.prewalk.disarm" },
		]) {
			expect(parseStudioRequest({ ...base, operation }).operation.kind as string).toBe(operation.kind);
		}
		for (const operation of [
			{ kind: "session.fast.set", enabled: "yes" },
			{ kind: "session.prewalk.arm", target: "" },
			{ kind: "session.prewalk.disarm", extra: true },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("parses session model and thinking operations", () => {
		for (const operation of [
			{ kind: "session.model.set", selector: "anthropic/claude-sonnet-4-5" },
			{ kind: "session.model.set", selector: "anthropic/claude-sonnet-4-5", thinking: "high" },
			{ kind: "session.thinking.set", level: "auto" },
			{ kind: "session.thinking.set", level: "off" },
		]) {
			expect(parseStudioRequest({ ...base, operation }).operation.kind as string).toBe(operation.kind);
		}
		for (const operation of [
			{ kind: "session.model.set", selector: "" },
			{ kind: "session.model.set", selector: "anthropic/claude-sonnet-4-5", thinking: "inherit" },
			{ kind: "session.thinking.set", level: "inherit" },
			{ kind: "session.thinking.set", extra: true },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("parses Plan save-and-quit and only the closed Runtime settings allowlist", () => {
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "mode.plan.review.saveAndQuit", path: "notes/plan.md" },
			}).operation,
		).toEqual({ kind: "mode.plan.review.saveAndQuit", path: "notes/plan.md" });
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "runtime.settings.get", keys: ["edit.autoRepair.enabled", "extendedContext"] },
			}).operation,
		).toMatchObject({ kind: "runtime.settings.get" });
		expect(
			parseStudioRequest({
				...base,
				operation: { kind: "runtime.settings.set", key: "edit.autoRepair.enabled", value: true, persist: false },
			}).operation,
		).toMatchObject({ kind: "runtime.settings.set", key: "edit.autoRepair.enabled" });
		for (const operation of [
			{ kind: "mode.plan.review.saveAndQuit", path: "../escape.md" },
			{ kind: "mode.plan.review.saveAndQuit", path: "." },
			{ kind: "mode.plan.review.saveAndQuit", path: " notes/plan.md " },
			{ kind: "mode.plan.review.saveAndQuit", path: '"notes/plan.md"' },
			{ kind: "mode.plan.review.saveAndQuit", path: "'notes/plan.md'" },
			{ kind: "runtime.settings.get", keys: ["unknown.setting"] },
			{ kind: "runtime.settings.set", key: "unknown.setting", value: true, persist: false },
			{ kind: "runtime.settings.set", key: "compaction.asyncEnabled", value: "yes", persist: false },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("rejects unknown fields and non-JSON argument values", () => {
		for (const operation of [
			{ kind: "interaction.respond", interactionId: "i", commandId: "c", decision: "maybe" },
			{ kind: "interaction.respond", interactionId: "i", commandId: "c", decision: "cancel", extra: true },
			{ kind: "operator.invoke", commandId: "builtin.force", arguments: Number.NaN },
			{ kind: "operator.invoke", commandId: "builtin.force", arguments: new Date() },
			{ kind: "tui.transfer", commandId: "", interactionId: "i" },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("parses TAN and OMFG composite operations with strict fields", () => {
		for (const operation of [
			{ kind: "tan.start", work: "review the tests" },
			{ kind: "omfg.generate", complaint: "avoid this mistake" },
			{ kind: "omfg.amend", candidateId: "candidate-1", feedback: "make it narrower" },
			{ kind: "omfg.commit", candidateId: "candidate-1", scope: "project", overwrite: false },
		]) {
			expect(parseStudioRequest({ ...base, operation }).operation.kind as string).toBe(operation.kind);
		}
		for (const operation of [
			{ kind: "tan.start", work: "" },
			{ kind: "omfg.generate", complaint: "", extra: true },
			{ kind: "omfg.amend", candidateId: "candidate-1", feedback: "" },
			{ kind: "omfg.commit", candidateId: "candidate-1", scope: "machine", overwrite: false },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});

	test("parses Agent Hub and Job operations and rejects unsafe lifecycle inputs", () => {
		for (const operation of [
			{ kind: "agent.list", includeTerminal: true },
			{ kind: "agent.spawn", definition: "researcher", assignment: "audit", isolation: "patch", effort: "hi" },
			{ kind: "agent.spawn", definition: "researcher", steps: ["inspect", "report"], model: ["openai/gpt-5"] },
			{ kind: "agent.send", agentId: "Child-1", expectedGeneration: 1, text: "continue", mode: "steer" },
			{
				kind: "agent.send",
				agentId: "Child-1",
				expectedGeneration: 1,
				text: "[图1]",
				mode: "prompt",
				images: [{ type: "image", mimeType: "image/png", data: "abc" }],
			},
			{ kind: "agent.transcript.read", agentId: "Child-1", limit: 50 },
			{ kind: "agent.conversation.read", agentId: "Child-1", limit: 50 },
			{ kind: "agent.subscribe", level: "events" },
			{ kind: "job.list", ownerAgentId: "Main", includeRecent: true },
			{ kind: "job.cancel", jobId: "job-1", expectedGeneration: 1 },
			{ kind: "job.subscribe" },
		]) {
			expect(parseStudioRequest({ ...base, operation }).operation.kind as string).toBe(operation.kind);
		}
		for (const operation of [
			{ kind: "agent.spawn", definition: "researcher", assignment: "audit", isolation: "none" },
			{ kind: "agent.spawn", definition: "researcher", assignment: "audit", effort: "high" },
			{ kind: "agent.spawn", definition: "researcher" },
			{ kind: "agent.spawn", definition: "researcher", assignment: "audit", steps: ["inspect"] },
			{ kind: "agent.spawn", definition: "researcher", steps: [] },
			{ kind: "agent.spawn", definition: "researcher", steps: ["inspect", " "] },
			{ kind: "agent.spawn", definition: "researcher", steps: ["x".repeat(65537)] },
			{ kind: "agent.spawn", definition: "researcher", assignment: "audit", model: ["a/b", "c/d"] },
			{ kind: "agent.get", agentId: "x".repeat(513) },
			{ kind: "agent.get", agentId: "" },
			{ kind: "agent.send", agentId: "Child-1", expectedGeneration: 1, text: " ", mode: "prompt" },
			{ kind: "agent.send", agentId: "Child-1", expectedGeneration: 1, text: "x".repeat(65537), mode: "prompt" },
			{ kind: "agent.send", agentId: "Child-1", expectedGeneration: 0, text: "continue", mode: "prompt" },
			{
				kind: "agent.send",
				agentId: "Child-1",
				expectedGeneration: 1,
				text: "continue",
				mode: "prompt",
				images: [null],
			},
			{ kind: "agent.kill", agentId: "Child-1", expectedGeneration: 1, force: true },
			{ kind: "agent.subscribe", level: "all" },
			{ kind: "job.cancel", jobId: "job-1", expectedGeneration: 0 },
			{ kind: "job.subscribe", extra: true },
		]) {
			expect(() => parseStudioRequest({ ...base, operation })).toThrow(StudioFrameError);
		}
	});
});
