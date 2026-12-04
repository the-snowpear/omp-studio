import { afterEach, describe, expect, test } from "bun:test";
import { TempDir } from "@oh-my-pi/pi-utils";
import { Settings } from "../src/config/settings";
import { disposeAllVmContexts } from "../src/eval/js/context-manager";
import { executeJs } from "../src/eval/js/executor";
import type { ToolSession } from "../src/tools";

afterEach(async () => {
	await disposeAllVmContexts();
});

function createSession(cwd: string): ToolSession {
	return {
		cwd,
		hasUI: false,
		getSessionFile: () => null,
		getSessionSpawns: () => null,
		settings: Settings.isolated(),
		getToolByName: () => undefined,
	};
}

describe("Studio JS eval subprocess outbox ordering", () => {
	test("delivers all stdout text chunks before settling IPC result on normal completion", async () => {
		using dir = TempDir.createSync("@omp-studio-js-order-");
		const sessionId = `studio-js-order:${crypto.randomUUID()}`;
		const session = createSession(dir.path());

		for (let round = 0; round < 10; round++) {
			const chunks: string[] = [];
			let settled = false;
			let lateChunks = 0;
			const result = await executeJs(
				[
					`for (let i = 0; i < 25; i++) console.log("round-${round}-line-" + i);`,
					`console.log("round-${round}-tail");`,
				].join("\n"),
				{
					cwd: dir.path(),
					sessionId,
					session,
					timeoutMs: 30_000,
					onChunk: chunk => {
						if (settled) lateChunks++;
						chunks.push(chunk);
					},
				},
			);
			settled = true;

			expect(result.exitCode).toBe(0);
			expect(result.cancelled).toBe(false);
			expect(lateChunks).toBe(0);
			const joined = chunks.join("");
			expect(joined).toContain(`round-${round}-line-0`);
			expect(joined).toContain(`round-${round}-line-24`);
			expect(joined).toContain(`round-${round}-tail`);
			expect(result.output).toContain(`round-${round}-tail`);
		}
	});
});
