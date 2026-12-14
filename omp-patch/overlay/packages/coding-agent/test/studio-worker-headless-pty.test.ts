import { expect, test } from "bun:test";
import { TempDir } from "@oh-my-pi/pi-utils";

test("a Studio worker runs an interactive Bash job and accepts PTY input", async () => {
	await using dir = await TempDir.create("@studio-worker-pty-");
	const worker = new Worker(new URL("./studio-fixtures/pty-worker.ts", import.meta.url));
	try {
		const reply = Promise.withResolvers<{ status: string; output: string; error?: string }>();
		worker.onmessage = event => reply.resolve(event.data);
		worker.onerror = event => reply.reject(new Error(event.message));
		worker.postMessage(dir.absolute());
		const result = await reply.promise;
		expect(result.status, [result.error, result.output].filter(Boolean).join("\n")).toBe("completed");
		expect(result.output).toContain("WORKER_PTY_INPUT=worker-answer");
	} finally {
		worker.terminate();
	}
}, 25000);
