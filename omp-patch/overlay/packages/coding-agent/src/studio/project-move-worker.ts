import { isAbsolute } from "node:path";
import { moveProject } from "../session/project-move";

interface MoveRequest {
	schemaVersion: 1;
	requestId: string;
	source: string;
	destination: string;
}

function parseRequest(raw: string): MoveRequest {
	if (Buffer.byteLength(raw) > 128 * 1024) throw new Error("Project move request exceeds its size limit");
	const value = JSON.parse(raw) as MoveRequest;
	if (value?.schemaVersion !== 1 || typeof value.requestId !== "string")
		throw new Error("Invalid project move request");
	for (const dir of [value.source, value.destination]) {
		if (typeof dir !== "string" || !isAbsolute(dir) || /[\u0000-\u001f]/u.test(dir)) {
			throw new Error("Project move requires absolute directory paths");
		}
	}
	return value;
}

/** Runs in the CLI profile with no AgentSession or Bridge listener. */
export async function runStudioProjectMoveWorker(): Promise<number> {
	let request: MoveRequest;
	try {
		request = parseRequest(await Bun.stdin.text());
	} catch (error) {
		process.stderr.write(error instanceof Error ? error.message : String(error));
		return 1;
	}
	const reply = { schemaVersion: 1, requestId: request.requestId };
	try {
		await moveProject(request.source, request.destination);
		await Bun.write(Bun.stdout, JSON.stringify({ ...reply, ok: true }));
	} catch (error) {
		await Bun.write(
			Bun.stdout,
			JSON.stringify({ ...reply, ok: false, message: error instanceof Error ? error.message : String(error) }),
		);
	}
	return 0;
}
