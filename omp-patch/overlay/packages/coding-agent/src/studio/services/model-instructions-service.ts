import * as fs from "node:fs/promises";
import * as path from "node:path";
import { acquireFileLock, CONFIG_DIR_NAME, isEnoent } from "@oh-my-pi/pi-utils";
import { loadCapability } from "../../capability";
import { invalidate } from "../../capability/fs";
import {
	type ModelInstructionFile as NativeFile,
	modelInstructionCapability,
} from "../../capability/model-instruction";
import type { AgentSession } from "../../session/agent-session";
import {
	compileModelInstructions,
	parseModelInstructionFile,
	resolveModelInstructions,
} from "../../session/model-instructions";
import { writeFileAtomically } from "../../utils/atomic-file";
import { runtimeText } from "../locale";
import {
	type ModelInstructionEntry,
	type ModelInstructionFile,
	type ModelInstructionKey,
	type ModelInstructionList,
	type ModelInstructionOperation,
	type ModelInstructionSaved,
	validateModelInstructionOperation,
} from "../model-services-protocol";
import { SessionControlError } from "./session-control-service";

const version = (file: string, content: string) =>
	new Bun.CryptoHasher("sha256").update(file + "\0" + content).digest("hex");
const LIMIT = 128 * 1024;

async function statIfPresent(file: string) {
	try {
		return await fs.lstat(file);
	} catch (error) {
		if (!isEnoent(error)) throw error;
		return undefined;
	}
}

/** Only immediate children of the session's native config roots. No paths supplied by the client. */
async function directory(root: string, create: boolean): Promise<string> {
	const dir = path.join(root, "model-instructions");
	for (const part of [root, dir]) {
		if (create) await fs.mkdir(part, { recursive: true });
		const stat = await statIfPresent(part);
		if (stat && !stat.isDirectory())
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("模型指令目录不能是链接或文件。", "Model instruction directories cannot be links or files."),
			);
	}
	return dir;
}

async function readFile(file: string) {
	const stat = await statIfPresent(file);
	if (!stat) return undefined;
	if (!stat.isFile() || stat.size > LIMIT)
		throw new SessionControlError(
			"INVALID_ARGUMENT",
			runtimeText("仅支持不超过 128 KiB 的普通文件。", "Only regular files up to 128 KiB are supported."),
		);
	const bytes = await fs.readFile(file);
	if (bytes.includes(0) || bytes.length > LIMIT)
		throw new SessionControlError(
			"INVALID_ARGUMENT",
			runtimeText("请选择 UTF-8 文本文件。", "Select a UTF-8 text file."),
		);
	const content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	return { version: version(file, content), content, mode: stat.mode & 0o777 };
}

async function list(
	session: AgentSession,
	selector: string | undefined,
	cwd: string,
	agentDir: string,
): Promise<ModelInstructionList> {
	const model =
		selector === undefined
			? (session.retryFallbackPrimary() ?? session.model)
			: session.modelRegistry.getAvailable("all").find(row => `${row.provider}/${row.id}` === selector);
	if (selector !== undefined && !model)
		throw new SessionControlError(
			"INVALID_ARGUMENT",
			runtimeText("所选模型不可用。", "The selected model is unavailable."),
		);
	const directories = {
		user: await directory(agentDir, false),
		project: await directory(path.join(cwd, CONFIG_DIR_NAME), false),
	};
	const keys: ModelInstructionKey[] = [];
	for (const scope of ["user", "project"] as const) {
		const dir = directories[scope];
		invalidate(dir);
		if (!(await statIfPresent(dir))) continue;
		const entries = await fs.readdir(dir, { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (!entry.isFile() || !entry.name.endsWith(".md") || entry.name.startsWith(".")) continue;
			invalidate(path.join(dir, entry.name));
			keys.push({ scope, name: entry.name });
		}
	}
	// Use discovery's actual winners (including provider switches and ignored files), not a second glob implementation.
	const { all, warnings } = await loadCapability<NativeFile>(modelInstructionCapability.id, { cwd, agentDir });
	const byPath = new Map(all.map(item => [path.resolve(item.path), item]));
	const files = keys.map((key): ModelInstructionEntry => {
		const file = path.resolve(directories[key.scope], key.name);
		const native = byPath.get(file);
		if (!native) {
			const diagnostic = warnings.find(message => message.includes(file));
			return diagnostic ? { ...key, state: "invalid", diagnostic } : { ...key, state: "inactive" };
		}
		const state = native._shadowed
			? "shadowed"
			: resolveModelInstructions(compileModelInstructions([native]), model).length
				? "matched"
				: "unmatched";
		return { ...key, at: native.at, state };
	});
	return { selector: model ? `${model.provider}/${model.id}` : null, directories, files };
}

export async function executeModelInstructions(
	session: AgentSession,
	operation: ModelInstructionOperation,
): Promise<ModelInstructionList | ModelInstructionFile | ModelInstructionSaved> {
	validateModelInstructionOperation(operation);
	const cwd = session.sessionManager.getCwd();
	const agentDir = session.settings.getAgentDir();
	const checkSession = () => {
		if (
			session.sessionId !== operation.sessionId ||
			session.sessionManager.getCwd() !== cwd ||
			session.settings.getAgentDir() !== agentDir
		)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("会话或工作区已切换，请重读指令。", "Session or workspace changed. Reload instructions."),
			);
	};
	checkSession();
	if (operation.kind === "models.instructions.list") {
		const result = await list(session, operation.selector, cwd, agentDir);
		checkSession();
		return result;
	}
	const { name, scope } = operation;
	const root = scope === "user" ? agentDir : path.join(cwd, CONFIG_DIR_NAME);
	const file = path.join(root, "model-instructions", name);
	if (operation.kind === "models.instructions.read") {
		await directory(root, false);
		const current = await readFile(file);
		checkSession();
		if (!current)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("文件已不存在，请刷新。", "File no longer exists. Reload instructions."),
			);
		return { scope, name, version: current.version, content: current.content };
	}
	const { content } = operation;
	try {
		parseModelInstructionFile(content, file);
	} catch (error) {
		throw new SessionControlError("INVALID_ARGUMENT", error instanceof Error ? error.message : String(error));
	}
	const dir = await directory(root, true);
	const lock = await acquireFileLock(file);
	try {
		const current = await readFile(file);
		checkSession();
		if ((current?.version ?? null) !== operation.version)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("文件已存在或版本已变化，请重新打开。", "File exists or changed. Reopen it before saving."),
			);
		if (current) await writeFileAtomically(file, content, current.mode);
		else await fs.writeFile(file, content, { flag: "wx", mode: 0o600 });
		invalidate(file);
		invalidate(dir);
	} finally {
		lock.release();
	}
	checkSession();
	await session.forceHeadFold();
	return { scope, name, saved: true, version: version(file, content) };
}
