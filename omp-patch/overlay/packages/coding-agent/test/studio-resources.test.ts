import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { StudioResourceService } from "../src/studio/services/resource-service";
import { Settings } from "../src/config/settings";
import { LineJournal, runJobOutputs } from "../src/async/job-output";
import { validateResourceOperation } from "../src/studio/resources-protocol";
import { runtimeText } from "../src/studio/locale";

test("reads a caller-owned proc output stream and detects its replacement during a read", async () => {
	const journal = new LineJournal();
	journal.push("compiled\ntests passed\n");
	const job = { id: "build", ownerId: "main", generation: 1, outputs: runJobOutputs(journal, undefined) };
	let retained = job;
	const session = {
		sessionId: "s",
		studioToolSession: {
			cwd: process.cwd(),
			settings: Settings.isolated(),
			getSessionFile: () => undefined,
			getAgentId: () => "main",
			getSessionId: () => "s",
			asyncJobManager: { getJob: () => retained, getAllJobs: () => [job] },
		},
	};
	const service = new StudioResourceService(session as never);
	const input = { kind: "resource.read" as const, sessionId: "s", uri: "proc://build/streams/0" };
	validateResourceOperation(input);
	expect((await service.read({ ...input, uri: "proc://build/streams" })).text).toContain(input.uri);
	expect((await service.read(input)).text).toContain("tests passed");
	retained = { ...job, generation: 2 };
	await expect(service.read(input)).rejects.toThrow("no longer owned or retained");
});
test("native local resources paginate, bind versions and reject traversal and foreign sessions", async () => {
	const root = await mkdtemp(join(tmpdir(), "studio-resource-"));
	await mkdir(join(root, "local"));
	await writeFile(join(root, "local", "notes.txt"), Array.from({ length: 205 }, (_, i) => "line " + i).join("\n"));
	const session = {
		sessionId: "s",
		studioToolSession: {
			cwd: root,
			settings: Settings.isolated(),
			getArtifactsDir: () => root,
			getSessionId: () => "s",
			getSessionFile: () => undefined,
			skills: [],
			activeRules: [],
		},
	};
	const service = new StudioResourceService(session as never);
	const first = await service.read({ kind: "resource.read", sessionId: "s", uri: "local://notes.txt" });
	expect(first.nextOffset).toBe(100);
	const second = await service.read({
		kind: "resource.read",
		sessionId: "s",
		uri: "local://notes.txt",
		offset: 100,
		version: first.version,
	});
	expect(second.text.startsWith("line 100")).toBe(true);
	await writeFile(join(root, "local", "notes.txt"), "changed");
	await expect(
		service.read({
			kind: "resource.read",
			sessionId: "s",
			uri: "local://notes.txt",
			offset: 100,
			version: first.version,
		}),
	).rejects.toThrow(runtimeText("资源已变更；请从第一页重新读取。", "Resource changed; restart from the first page"));
	await expect(service.read({ kind: "resource.read", sessionId: "wrong", uri: "omp://" })).rejects.toThrow();
	await expect(service.read({ kind: "resource.read", sessionId: "s", uri: "local://../outside" })).rejects.toThrow();
});

test("resource viewer dispatches git and session internal URLs to their Runtime handlers", async () => {
	const root = await mkdtemp(join(tmpdir(), "studio-internal-resources-"));
	await writeFile(join(root, "README.md"), "resource fixture");
	execFileSync("git", ["init", "--quiet"], { cwd: root });
	execFileSync("git", ["add", "README.md"], { cwd: root });
	execFileSync(
		"git",
		[
			"-c",
			"user.name=Studio Test",
			"-c",
			"user.email=studio@example.test",
			"commit",
			"--quiet",
			"-m",
			"Fixture commit",
		],
		{ cwd: root },
	);
	const session = {
		sessionId: "s",
		studioToolSession: {
			cwd: root,
			settings: Settings.isolated(),
			getArtifactsDir: () => root,
			getSessionId: () => "s",
			getSessionFile: () => undefined,
			skills: [],
			activeRules: [],
		},
	};
	const service = new StudioResourceService(session as never);
	const git = await service.read({ kind: "resource.read", sessionId: "s", uri: "git://" });
	expect(git.uri).toBe("git://");
	expect(git.text).toContain("Fixture commit");
	const sessions = await service.read({ kind: "resource.read", sessionId: "s", uri: "session://" });
	expect(sessions.uri).toBe("session://");
	expect(sessions.text).toContain("Recent Sessions");
});
