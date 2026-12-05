import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { TempDir, getSessionsDir } from "@oh-my-pi/pi-utils";
import { sessionDirForCwd } from "../src/session/session-paths";

test("Studio project worker moves compressed session headers, sidecars and stable pins, and rolls back a bucket conflict", async () => {
	const temp = TempDir.createSync("@studio-project-move-");
	try {
		const root = await fs.realpath(temp.path());
		const agentDir = path.join(root, "agent");
		const source = path.join(root, "before");
		const destination = path.join(root, "longer folder after");
		const id = crypto.randomUUID();
		const archive = path.join(agentDir, "archive", "sessions");
		const bucket = path.join(archive, path.basename(sessionDirForCwd(source, getSessionsDir(agentDir))));
		const movedBucket = path.join(archive, path.basename(sessionDirForCwd(destination, getSessionsDir(agentDir))));
		const pathFor = (cwd: string) => path.join(cwd, "archived.jsonl.gz");
		const body = "\n" + JSON.stringify({ type: "message", id: "message", text: "雪" }) + "\n";
		const original = JSON.stringify({ type: "session", id, cwd: source }) + body;
		await Bun.write(pathFor(bucket), Bun.gzipSync(Buffer.from(original)));
		await Bun.write(
			path.join(bucket, "archived", "changes.jsonl"),
			JSON.stringify({ type: "change", path: path.join(source, "keep.txt") }) + "\n",
		);
		const pins = path.join(agentDir, "session-pins.json");
		await Bun.write(pins, JSON.stringify([id]));
		await Bun.write(path.join(source, "keep.txt"), "preserved");
		async function move() {
			const child = Bun.spawn(
				[process.execPath, path.join(import.meta.dir, "../src/cli.ts"), "__omp_worker_project_move"],
				{
					cwd: root,
					env: { ...process.env, OMP_AGENT_DIR: agentDir, PI_CODING_AGENT_DIR: agentDir },
					stdin: new Blob([JSON.stringify({ schemaVersion: 1, requestId: id, source, destination })]),
					stdout: "pipe",
					stderr: "inherit",
				},
			);
			const [code, result] = await Promise.all([child.exited, new Response(child.stdout).json()]);
			expect(code).toBe(0);
			return result;
		}

		await fs.mkdir(movedBucket);
		expect(await move()).toMatchObject({ requestId: id, ok: false });
		expect(await Bun.file(path.join(source, "keep.txt")).text()).toBe("preserved");
		expect(Buffer.from(Bun.gunzipSync(await Bun.file(pathFor(bucket)).bytes())).toString()).toBe(original);
		await fs.rmdir(movedBucket);
		expect(await move()).toMatchObject({ requestId: id, ok: true });
		const after = Buffer.from(Bun.gunzipSync(await Bun.file(pathFor(movedBucket)).bytes())).toString();
		expect(after).toBe(JSON.stringify({ type: "session", id, cwd: destination }) + body);
		expect(await Bun.file(path.join(movedBucket, "archived", "changes.jsonl")).json()).toEqual({
			type: "change",
			path: path.join(destination, "keep.txt"),
		});
		expect(await Bun.file(pins).json()).toEqual([id]);
		expect(await Bun.file(path.join(destination, "keep.txt")).text()).toBe("preserved");
		expect(await Bun.file(pathFor(bucket)).exists()).toBe(false);
	} finally {
		await temp.remove();
	}
});
