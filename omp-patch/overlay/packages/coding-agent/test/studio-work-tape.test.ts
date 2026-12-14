import { expect, test } from "bun:test";
import { TempDir } from "@oh-my-pi/pi-utils";
import { resetSettingsForTest, Settings } from "../src/config/settings";
import { SessionManager } from "../src/session/session-manager";
import { projectConversationBranch } from "../src/studio/services/session-transcript-service";
import { executeBash } from "../src/exec/bash-executor";
import { persistedShellTrace } from "../src/tools/shell-viz";
import { projectWorkTape, workTapeResultDetails } from "../src/studio/generated/contracts/work-tape";

test("the recorded work tape names the fast programs actually run and retains their exit status", async () => {
	const dir = TempDir.createSync("@studio-tape-");
	try {
		resetSettingsForTest();
		await Settings.init({ inMemory: true, cwd: dir.path() });
		const result = await executeBash("git --version; git --version", {
			cwd: dir.path(),
			timeout: 10000,
			onTrace() {},
		});
		expect(result.exitCode).toBe(0);
		const trace = persistedShellTrace(result.trace!)!;
		const tape = projectWorkTape({ trace });
		expect(tape.programChain?.map(step => [step.program, step.exitCode])).toEqual([
			["git", 0],
			["git", 0],
		]);
		expect(tape.activeStep?.command).toBe("git --version");
		expect(tape.programChain?.every(step => step.durationMs !== undefined)).toBe(true);
		expect(workTapeResultDetails({ trace })).not.toHaveProperty("trace");
	} finally {
		resetSettingsForTest();
		await dir.remove();
	}
});

test("Eval reports helper outcomes, a live phase and pending agents, and caps legacy file changes", () => {
	const details = {
		cells: [
			{
				index: 1,
				status: "running",
				statusEvents: [
					{ op: "phase", title: "Waiting on review" },
					{ op: "read", path: "input.md", chars: 31 },
					{ op: "agent", id: "reviewer", status: "running" },
					{ op: "agent", id: "old", status: "completed" },
				],
			},
		],
		changes: Array.from({ length: 40 }, (_, i) => ({ tool: "write", args: { path: "file" + i } })),
		changesOmitted: 2,
	};
	expect(projectWorkTape(details)).toMatchObject({
		changedFilesCount: 42,
		changesOmitted: 10,
		waitingPhase: "Waiting on review",
		waitingAgentIds: ["reviewer"],
	});
	expect(projectWorkTape(details).evalHelpers?.[1]).toMatchObject({ op: "read", target: "input.md", result: "31" });
	expect((workTapeResultDetails(details) as { changes: unknown[] }).changes).toHaveLength(32);
});

test("a reloaded Eval step uses the finished job with the matching identity", async () => {
	const manager = SessionManager.inMemory();
	try {
		const stamp = Date.now();
		manager.appendMessage({
			role: "toolResult",
			toolCallId: "cell-call",
			toolName: "eval",
			isError: false,
			timestamp: stamp,
			content: [{ type: "text", text: "Started" }],
			details: { async: { jobId: "eval-1", state: "running" } },
		});
		manager.appendCustomEntry("job_result", {
			toolCallId: "cell-call",
			toolName: "eval",
			result: {
				content: [{ type: "text", text: "Finished review" }],
				details: {
					async: { jobId: "eval-1", state: "completed" },
					changes: [{ tool: "edit", args: { path: "review.md" } }],
				},
			},
		});
		const [step] = projectConversationBranch(manager.getBranch());
		expect(step).toMatchObject({
			kind: "message",
			content: [
				{ type: "toolCall" },
				{ type: "toolResult", output: "Finished review", data: { changedFilesCount: 1 } },
			],
		});
	} finally {
		await manager.close();
	}
});
