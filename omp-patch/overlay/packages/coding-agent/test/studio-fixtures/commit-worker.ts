import { parentPort } from "node:worker_threads";
import { createCommitPrelude } from "../../src/commit/selective/prelude-definition";
import { Settings } from "../../src/config/settings";
import { studioThreadService } from "../../src/studio/services/studio-thread-service";
import { setCurrentThreadId } from "../../src/thread/identity";
import type { SubagentMainApi, SubagentWorkerApi } from "../../src/thread/protocol";
import { RpcLink } from "../../src/thread/rpc";
import type { ToolSession } from "../../src/tools";

// Exercise the production bootstrap inside a fresh worker isolate.
const endpoint = { send() {}, listen: () => () => {} };
const main = new RpcLink<SubagentMainApi, SubagentWorkerApi>(endpoint, { name: "commit-test-main" });
const worker = new RpcLink<SubagentWorkerApi, SubagentMainApi>(endpoint, { name: "commit-test-worker" });
setCurrentThreadId("w1");
await studioThreadService.boot!(studioThreadService.globals!({ threadId: "w1", link: main }), worker);
const port = parentPort!;
port.on("message", async (input: { cwd: string; artifacts: string; sessionId: string; amend: boolean }) => {
	const session = {
		cwd: input.cwd,
		settings: Settings.isolated({ "commit.enabled": true }),
		getSessionFile: () => null,
		getSessionId: () => input.sessionId,
		getArtifactsDir: () => input.artifacts,
		getAgentId: () => "Child",
	} as ToolSession;
	const prelude = createCommitPrelude(session);
	const invocation = { session, toolCallId: "worker-eval-commit" };
	try {
		const draft = await prelude.invoke!({ action: "draft" }, invocation);
		const result = await prelude.invoke!(
			{
				action: "commit",
				draft: (draft.details as { id: string }).id,
				subject: "child revision",
				amend: input.amend,
			},
			invocation,
		);
		port.postMessage({ ok: true, details: result.details });
	} catch (error) {
		port.postMessage({ ok: false, message: (error as Error).message });
	}
});
