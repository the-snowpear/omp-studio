import { expect, test } from "bun:test";
import { TempDir } from "@oh-my-pi/pi-utils";

test("a Studio worker runs an interactive Bash job and accepts PTY input", async () => {
	await using dir = await TempDir.create("@studio-worker-pty-");
	await Bun.write(
		dir.join("prompt.ts"),
		`if (!process.stdin.isTTY) {
	console.log("WORKER_PTY_UNAVAILABLE");
	process.exit(0);
}
console.log("WORKER_PTY_READY");
process.stdin.setEncoding("utf8");
process.stdin.on("data", value => {
	const answer = String(value).trim();
	if (answer) {
		console.log("WORKER_PTY_INPUT=" + answer);
		process.exit(0);
	}
});`,
	);
	const worker = new Worker(new URL("./studio-fixtures/pty-worker.ts", import.meta.url));
	try {
		const reply = Promise.withResolvers<{ status: string; output: string }>();
		worker.onmessage = event => reply.resolve(event.data);
		worker.onerror = event => reply.reject(new Error(event.message));
		worker.postMessage(dir.absolute());
		const result = await reply.promise;
		expect(result.status).toBe("completed");
		expect(result.output).toContain("WORKER_PTY_INPUT=worker-answer");
	} finally {
		worker.terminate();
	}
}, 25000);
