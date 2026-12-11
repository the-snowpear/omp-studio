import { once } from "node:events";
import { parentPort } from "node:worker_threads";
import type { AgentToolContext } from "@oh-my-pi/pi-agent-core";
import { AsyncJobManager } from "../../src/async/job-manager";
import { Settings } from "../../src/config/settings";
import { releaseShellSessions } from "../../src/exec/bash-executor";
import type { StudioUiGateway } from "../../src/studio/remote-extension-ui";
import { type StudioThreadGlobals, studioThreadService } from "../../src/studio/services/studio-thread-service";
import { setCurrentThreadId } from "../../src/thread/identity";
import type { SubagentMainApi, SubagentWorkerApi } from "../../src/thread/protocol";
import { RpcLink } from "../../src/thread/rpc";
import type { ToolSession } from "../../src/tools";
import { BashTool } from "../../src/tools/bash";
import { createDefaultToolUiContext } from "../../src/tools/context";

const port = parentPort!;
const [cwd] = (await once(port, "message")) as [string];
const threadId = "w1";
const endpoint = { send() {}, listen: () => () => {} };
const main = new RpcLink<SubagentMainApi, SubagentWorkerApi>(endpoint, { name: "pty-test-main" });
const worker = new RpcLink<SubagentWorkerApi, SubagentMainApi>(endpoint, { name: "pty-test-worker" });
setCurrentThreadId(threadId);
const globals = studioThreadService.globals!({ threadId, link: main }) as StudioThreadGlobals;
await studioThreadService.boot!(
	{ ...globals, watch: () => ({ paused: false, interaction: {} as StudioUiGateway }) } satisfies StudioThreadGlobals,
	worker,
);

async function runPrompt(cwd: string) {
	const sessionId = "studio-worker-pty";
	const manager = new AsyncJobManager({});
	const session: ToolSession = {
		cwd,
		hasUI: true,
		getSessionFile: () => null,
		getSessionId: () => sessionId,
		getSessionSpawns: () => "*",
		getAgentId: () => "Child",
		asyncJobManager: manager,
		settings: Settings.isolated({}),
	};
	const prompt = Promise.withResolvers<boolean>();
	const stopWatching = manager.onJobsChanged(() => {
		if (manager.getRunningJobs().some(job => job.progressText?.includes("WORKER_PTY_READY"))) prompt.resolve(true);
	});
	try {
		const command = [
			"test -t 0 || { printf '%s\\n' WORKER_PTY_UNAVAILABLE; exit 1; }",
			"printf '%s\\n' WORKER_PTY_READY",
			"IFS= read -r answer || exit 1",
			"printf 'WORKER_PTY_INPUT=%s\\n' \"$answer\"",
		].join("\n");
		const ui = createDefaultToolUiContext(sessionId);
		const result = await new BashTool(session).execute(
			"worker-pty",
			{ command, pty: true, timeout: 10 },
			undefined,
			undefined,
			{ hasUI: ui !== undefined, ui } as unknown as AgentToolContext,
		);
		const job = manager.getJob(result.details!.async!.jobId)!;
		if (await Promise.race([prompt.promise, job.promise.then(() => false)])) {
			await job.process!.input!("worker-answer\r");
		}
		await job.promise;
		return { status: job.status, output: job.resultText ?? job.progressText ?? "", error: job.errorText };
	} finally {
		stopWatching();
		await manager.dispose({ timeoutMs: 1000 });
		releaseShellSessions(sessionId);
	}
}

port.postMessage(await runPrompt(cwd));
