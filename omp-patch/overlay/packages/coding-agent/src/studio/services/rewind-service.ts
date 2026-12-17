import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, isRecord, logger } from "@oh-my-pi/pi-utils";
import { ChangeJournal, type ChangeRecord } from "../../commit/selective/journal";
import { changedRegionsWithin, toLines } from "../../commit/selective/attribution";
import type { AgentSession } from "../../session/agent-session";
import type { SessionEntry } from "../../session/session-entries";
import { isUserRequestEntry } from "../../session/transcript/transcript-entry";
import { replaceFileAtomically, writeFileAtomically } from "../../utils/atomic-file";
import { StudioDomainError } from "../domain-error";
import type {
	SessionRewindExecuteInput,
	SessionRewindResult,
	SessionRewindUndoInput,
} from "../generated/contracts/commands";
import type { SessionRewindFileChange, SessionRewindPreview } from "../generated/contracts/runtime-views";
import { runtimeText } from "../locale";
import { persistActiveLeaf, StudioTreeService } from "./tree-service";
import type { SessionRewindTargetOptions } from "../generated/contracts/session-tree";
import { submissionFields } from "./turn-submissions";
import { USER_INTERRUPT_LABEL } from "../../session/messages";

const MAX_BYTES = 8 * 1024 * 1024;
const PREVIEW_TTL = 5 * 60_000;
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

type FileState = { text: string | null; mode: number };
type PlannedFile = { view: SessionRewindFileChange; restore?: string | null; diskHash?: string };
type Preview = { sessionId: string; expires: number; view: SessionRewindPreview; files: PlannedFile[] };
type SavedContent = string | null | { gzip: string };
type UndoFile = { path: string; before: SavedContent; after: SavedContent; mode: number };
type HistoryChange = { index: number; before: SessionEntry; after?: SessionEntry };
type HistoryCut = { changes: HistoryChange[]; inheritedThroughEntryId?: string };
type UndoRecord = {
	id: string;
	sessionId: string;
	createdAt: number;
	previousLeafId: string | null;
	newLeafId: string | null;
	status: "pending" | "completed" | "undone";
	files: UndoFile[];
	history?: HistoryCut;
};
type FileWrite = { path: string; before: FileState; after: string | null; afterMode?: number };

export class StudioRewindError extends StudioDomainError {
	constructor(
		readonly code:
			| "REWIND_CONFLICT"
			| "REWIND_UNREVERTIBLE"
			| "REWIND_ROLLBACK_FAILED"
			| "INVALID_ARGUMENT"
			| "COMMAND_BLOCKED"
			| "BUSY_STREAMING"
			| "BUSY_COMPACTING",
		message: string,
		details?: Record<string, unknown>,
	) {
		super(
			code === "REWIND_UNREVERTIBLE" || code === "REWIND_ROLLBACK_FAILED" ? "COMMAND_BLOCKED" : code,
			message,
			false,
			{ ...details, rewindCode: code },
		);
		this.name = "StudioRewindError";
	}
}

function conflict(): StudioRewindError {
	return new StudioRewindError(
		"REWIND_CONFLICT",
		runtimeText(
			"会话或文件已改变，请重新预览后再确认。",
			"The session or files changed. Preview again before confirming.",
		),
	);
}
function unsafe(): StudioRewindError {
	return new StudioRewindError(
		"INVALID_ARGUMENT",
		runtimeText(
			"只能恢复工作区内的普通文件，不能操作 .git、链接或目录。",
			"Only regular workspace files can be restored; .git, links and directories are not allowed.",
		),
	);
}
/** Count text lines without the extra empty token the journal needs to replay a final newline. */
function previewLines(text: string | null): string[] {
	return text ? toLines(text.endsWith("\n") ? text.slice(0, -1) : text) : [];
}

function hash(text: string | null): string {
	return text === null ? "absent" : new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
function pack(text: string | null): SavedContent {
	return text !== null && text.length > 4096
		? { gzip: Buffer.from(Bun.gzipSync(Buffer.from(text))).toString("base64") }
		: text;
}
function unpack(content: SavedContent): string | null {
	return typeof content === "object" && content !== null
		? UTF8.decode(Bun.gunzipSync(Buffer.from(content.gzip, "base64")))
		: content;
}
function inside(root: string, file: string): boolean {
	const relative = path.relative(root, file);
	return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** No command-text interpretation: native bash/eval result identities reveal external execution. */
function hasUntrackedShell(entries: readonly SessionEntry[]): boolean {
	const results = new Map(
		entries.flatMap(entry =>
			entry.type === "message" && entry.message.role === "toolResult"
				? [[entry.message.toolCallId, entry.message] as const]
				: [],
		),
	);
	const untracked = (name: string, details: unknown): boolean => {
		if (name === "eval" || name === "bash_interactive") return true;
		if (name !== "bash") return false;
		const trace = isRecord(details) && isRecord(details.trace) ? details.trace : undefined;
		if (!trace || !Array.isArray(trace.units)) return true; // PTY/user shell or legacy result.
		return trace.units.some(
			unit =>
				!isRecord(unit) ||
				!Array.isArray(unit.nodes) ||
				unit.nodes.some(
					node =>
						isRecord(node) &&
						(node.res === "external" ||
							(node.k === "simple" &&
								node.state !== "skipped" &&
								node.state !== "pending" &&
								node.res === undefined)),
				),
		);
	};
	return entries.some(entry => {
		if (entry.type !== "message") return false;
		const message = entry.message;
		if (message.role === "bashExecution") return true;
		if (message.role === "assistant")
			return message.content.some(
				block => block.type === "toolCall" && untracked(block.name, results.get(block.id)?.details),
			);
		return message.role === "toolResult" && untracked(message.toolName, message.details);
	});
}

/** Rewind owns disk safety and transactions; it has no Time Travel dependency. */
export class StudioRewindService {
	#previews = new Map<string, Preview>();
	#busy = false;
	constructor(
		private readonly session: AgentSession,
		private readonly tree = new StudioTreeService(session),
	) {}

	#idle(): void {
		if (this.session.isStreaming)
			throw new StudioRewindError(
				"BUSY_STREAMING",
				runtimeText("请等待输出完成后再回退。", "Wait for streaming to finish before rewinding."),
			);
		if (this.session.isCompacting)
			throw new StudioRewindError(
				"BUSY_COMPACTING",
				runtimeText("请等待压缩完成后再回退。", "Wait for compaction to finish before rewinding."),
			);
	}
	#artifacts(): string {
		const dir = this.session.sessionManager.getArtifactsDir();
		if (!dir)
			throw new StudioRewindError(
				"COMMAND_BLOCKED",
				runtimeText("回退需要持久化会话。", "Rewind requires a persisted session."),
			);
		return dir;
	}
	#target(targetId: string, options: SessionRewindTargetOptions) {
		const manager = this.session.sessionManager;
		const branch = manager.getBranch();
		const at = branch.findIndex(entry => entry.id === targetId);
		const granularity = options.granularity ?? "turn";
		const target = manager.getEntry(targetId);
		const unavailable = () =>
			new StudioRewindError(
				"INVALID_ARGUMENT",
				runtimeText("该回退选点不在可用的会话记录中。", "The selected rewind point is unavailable."),
			);
		if (!target || (granularity === "turn" && (at < 0 || !isUserRequestEntry(target)))) throw unavailable();
		const message = target.type === "message" ? target.message : undefined;
		let keepPart: number | undefined;
		if (granularity === "thinking" || granularity === "assistantText" || granularity === "toolCall") {
			if (message?.role !== "assistant") throw unavailable();
			keepPart =
				options.blockIndex ??
				(granularity === "toolCall" && options.toolCallId
					? message.content.findIndex(block => block.type === "toolCall" && block.id === options.toolCallId)
					: -1);
			const block = message.content[keepPart];
			if (
				block?.type !== (granularity === "assistantText" ? "text" : granularity) ||
				(options.toolCallId !== undefined && (block.type !== "toolCall" || block.id !== options.toolCallId))
			)
				throw unavailable();
		} else if (
			options.blockIndex !== undefined ||
			(options.toolCallId !== undefined && message?.role !== "toolResult")
		)
			throw unavailable();
		if (granularity === "message" && !message && !isUserRequestEntry(target) && target.type !== "compaction")
			throw unavailable();
		const exactLeaf = granularity === "message" && isUserRequestEntry(target);
		const landing =
			granularity === "turn" ? target.parentId : exactLeaf ? target.id : this.session.resolveForkLeaf(target.id);
		let path = landing === null ? [] : manager.getBranch(landing);
		if (keepPart !== undefined && message?.role === "assistant") {
			const calls = new Set(
				message.content.slice(0, keepPart + 1).flatMap(block => (block.type === "toolCall" ? [block.id] : [])),
			);
			const cutAt = path.findIndex(entry => entry.id === target.id);
			path = path.filter(
				(entry, index) =>
					index <= cutAt ||
					(entry.type === "message" && entry.message.role === "toolResult" && calls.has(entry.message.toolCallId)),
			);
		}
		const kept = new Set(path.map(entry => entry.id));
		const dropped = branch.filter(entry => !kept.has(entry.id));
		const lastTurn = path.findLast(isUserRequestEntry)?.id;
		let owner: string | undefined;
		const dropsPartOfTurn = branch.some(entry => {
			if (isUserRequestEntry(entry)) owner = entry.id;
			return owner === lastTurn && entry.type === "message" && !kept.has(entry.id);
		});
		const partialTurnId =
			granularity !== "turn" && (keepPart !== undefined || dropsPartOfTurn) ? lastTurn : undefined;
		return { branch, dropped, target, landing, keepPart, exactLeaf, partialTurnId };
	}

	/** Only the private suffix can go. A sibling below the selection still owns its entire prefix. */
	#historyCut(dropped: readonly SessionEntry[], landing: string | null): HistoryCut {
		const manager = this.session.sessionManager;
		const entries = manager.getEntriesView();
		const removed = new Set(dropped.map(entry => entry.id));
		const protectedIds = new Set<string>();
		for (const entry of entries) {
			if (
				removed.has(entry.id) ||
				entry.type === "model_usage" ||
				entry.type === "custom" ||
				entry.type === "sampling_change"
			)
				continue;
			let parent = entry.parentId;
			while (parent && !protectedIds.has(parent)) {
				protectedIds.add(parent);
				removed.delete(parent);
				parent = manager.getEntry(parent)?.parentId ?? null;
			}
		}
		const changes: HistoryChange[] = [];
		for (const [index, before] of entries.entries()) {
			const reparent = before.parentId !== null && removed.has(before.parentId);
			const reset = before.activeLeafId != null && removed.has(before.activeLeafId);
			if (removed.has(before.id) && before.type !== "model_usage") {
				// Reserve the turn identity so its old journal writes never match a later time-window fallback.
				const after: SessionEntry | undefined = isUserRequestEntry(before)
					? {
							type: "custom",
							customType: "studio-rewound-turn",
							...submissionFields(before),
							data: before.id,
							id: crypto.randomUUID(),
							parentId: landing,
							activeLeafId: landing,
							timestamp: before.timestamp,
						}
					: manager.discardedUsage(before, landing);
				changes.push({ index, before, after });
			} else if (reparent || reset || removed.has(before.id)) {
				changes.push({
					index,
					before,
					after: { ...before, ...(reparent && { parentId: landing }), activeLeafId: landing },
				});
			}
		}
		return { changes, inheritedThroughEntryId: manager.getHeader()?.inheritedThroughEntryId };
	}

	/** Invert the sparse edit in journal order, leaving later cursor and bookkeeping appends intact. */
	#applyCut(cut: HistoryCut, restore: boolean): Promise<void> {
		const manager = this.session.sessionManager;
		return manager.replaceHistoryAtomically(
			entries => {
				const result: SessionEntry[] = [];
				let cursor = 0;
				for (const { index, before, after } of cut.changes) {
					while ((restore ? result.length : cursor) < index) {
						if (!entries[cursor]) throw conflict();
						result.push(entries[cursor++]!);
					}
					const expected = restore ? after : before;
					if (expected && entries[cursor++]?.id !== expected.id) throw conflict();
					const replacement = restore ? before : after;
					if (replacement) result.push(replacement);
				}
				for (; cursor < entries.length; cursor++) result.push(entries[cursor]!);
				if (!restore) {
					const removed = new Set(
						cut.changes.filter(change => change.before.id !== change.after?.id).map(change => change.before.id),
					);
					if (result.some(entry => entry.parentId && removed.has(entry.parentId))) throw conflict();
				}
				return result;
			},
			restore ? cut.inheritedThroughEntryId : undefined,
		);
	}

	/** Resolve every existing parent afresh; missing ancestors are permitted for recreation. */
	async #safePath(input: string): Promise<{ absolute: string; relative: string }> {
		if (input.includes("\0")) throw unsafe();
		const cwd = path.resolve(this.session.sessionManager.getCwd());
		const absolute = path.resolve(cwd, input);
		if (!inside(cwd, absolute)) throw unsafe();
		const relative = path.relative(cwd, absolute);
		if (
			relative.split(/[\\/]/).some(part => part.replace(/[ .]+$/, "").toLowerCase() === ".git" || part.includes(":"))
		)
			throw unsafe();
		const root = await fs.realpath(cwd);
		let cursor = cwd;
		for (const part of relative.split(path.sep)) {
			cursor = path.join(cursor, part);
			try {
				const stat = await fs.lstat(cursor);
				if (stat.isSymbolicLink() || (cursor === absolute ? !stat.isFile() : !stat.isDirectory())) throw unsafe();
				if (!inside(root, await fs.realpath(cursor))) throw unsafe();
			} catch (error) {
				if (!isEnoent(error)) throw error;
			}
		}
		return { absolute, relative: relative.split(path.sep).join("/") };
	}
	async #read(input: string): Promise<FileState> {
		const { absolute } = await this.#safePath(input);
		try {
			const stat = await fs.lstat(absolute);
			if (!stat.isFile() || stat.isSymbolicLink()) throw unsafe();
			if (stat.size > MAX_BYTES)
				throw new StudioRewindError(
					"REWIND_UNREVERTIBLE",
					runtimeText(
						"文件超过 8 MiB，不能自动恢复。",
						"Files larger than 8 MiB cannot be restored automatically.",
					),
					{ reason: "too_large" },
				);
			const bytes = await Bun.file(absolute).bytes();
			if (bytes.byteLength > MAX_BYTES || bytes.includes(0))
				throw new StudioRewindError(
					"REWIND_UNREVERTIBLE",
					runtimeText(
						"二进制或超大文件不能自动恢复。",
						"Binary or oversized files cannot be restored automatically.",
					),
					{ reason: bytes.byteLength > MAX_BYTES ? "too_large" : "binary" },
				);
			try {
				return { text: UTF8.decode(bytes), mode: stat.mode & 0o777 };
			} catch {
				throw new StudioRewindError(
					"REWIND_UNREVERTIBLE",
					runtimeText("二进制文件不能自动恢复。", "Binary files cannot be restored automatically."),
					{ reason: "binary" },
				);
			}
		} catch (error) {
			if (isEnoent(error)) return { text: null, mode: 0o644 };
			throw error;
		}
	}

	async preview(
		input: { sessionId: string; targetId: string } & SessionRewindTargetOptions,
	): Promise<SessionRewindPreview> {
		const manager = this.session.sessionManager;
		if (input.sessionId !== manager.getSessionId()) throw conflict();
		const { branch, dropped, target, landing, partialTurnId } = this.#target(input.targetId, input);
		const leaf = manager.getLeafId();
		const turns = new Set(dropped.filter(isUserRequestEntry).map(entry => entry.id));
		const journal = ChangeJournal.at(this.#artifacts());
		const records = await journal.read();
		const start = dropped.length ? Date.parse(dropped[0]!.timestamp) : Infinity;
		let end = -Infinity;
		for (const entry of branch) {
			const at = Date.parse(entry.timestamp);
			if (Number.isFinite(at)) end = Math.max(end, at);
		}
		const selected = new Map<ChangeRecord, "exact" | "approximate" | "partial">();
		const byPath = new Map<string, ChangeRecord[]>();
		const rewoundTurns = new Set<string>();
		for (const entry of manager.getEntriesView()) {
			if (entry.type === "custom" && entry.customType === "studio-rewound-turn" && typeof entry.data === "string")
				rewoundTurns.add(entry.data);
		}
		for (const record of records) {
			if (record.turnEntryId && rewoundTurns.has(record.turnEntryId)) continue;
			if (record.turnEntryId && manager.getEntry(record.turnEntryId) !== undefined) {
				if (turns.has(record.turnEntryId)) selected.set(record, "exact");
				else if (record.turnEntryId === partialTurnId) selected.set(record, "partial");
			} else if (record.at >= start && record.at <= end) {
				// Old journals can contain a child's turn ID, which is not part of the root tree.
				selected.set(record, partialTurnId ? "partial" : "approximate");
			}
			const key = path.resolve(manager.getCwd(), record.path);
			const list = byPath.get(key) ?? [];
			list.push(record);
			byPath.set(key, list);
		}
		const files: PlannedFile[] = [];
		for (const [file, chain] of byPath) {
			const first = chain.findIndex(record => selected.has(record));
			if (first < 0) continue;
			const last = chain.findLastIndex(record => selected.has(record));
			const span = chain.slice(first, last + 1);
			const approximate = span.some(record => selected.get(record) === "approximate");
			let view: SessionRewindFileChange = {
				path: path.relative(manager.getCwd(), file).split(path.sep).join("/"),
				action: "restore",
				status: "unrevertible",
				added: 0,
				removed: 0,
				...(approximate ? { approximate: true } : {}),
			};
			try {
				view = { ...view, path: (await this.#safePath(file)).relative };
				if (span.some(record => selected.get(record) === "partial")) {
					files.push({ view: { ...view, status: "unrevertible", reason: "partial_turn" } });
					continue;
				}
				const prefix = chain.slice(0, last + 1);
				const writes = await journal.snapshots(prefix);
				const offset = prefix.length - (writes?.length ?? 0);
				if (
					!writes ||
					offset > first ||
					writes
						.slice(first - offset)
						.some(
							(write, index, selectedWrites) => index > 0 && selectedWrites[index - 1]!.after !== write.before,
						) ||
					span.some(
						(record, index) =>
							record.edit === undefined || !selected.has(record) || (index > 0 && record.gap !== undefined),
					)
				) {
					throw new StudioRewindError(
						"REWIND_UNREVERTIBLE",
						runtimeText(
							"记录包含二进制、超大文件或断裂的修改历史。",
							"The journal contains binary, oversized or incomplete file history.",
						),
						{
							reason: span.some(record => record.edit === undefined) ? "binary_or_too_large" : "history_gap",
						},
					);
				}
				const restore = writes[first - offset]!.before;
				const expected = writes.at(-1)!.after;
				if (
					[restore, expected].some(
						text => text !== null && (Buffer.byteLength(text) > MAX_BYTES || text.includes("\0")),
					)
				)
					throw new StudioRewindError(
						"REWIND_UNREVERTIBLE",
						runtimeText(
							"二进制或超大文件不能自动恢复。",
							"Binary or oversized files cannot be restored automatically.",
						),
						{ reason: "binary_or_too_large" },
					);
				const disk = await this.#read(file);
				const from = previewLines(disk.text);
				const to = previewLines(restore);
				const regions = changedRegionsWithin(from, to, 1024) ?? [{ i1: 0, i2: from.length, j1: 0, j2: to.length }];
				view = {
					...view,
					action: restore === null ? "delete" : expected === null ? "recreate" : "restore",
					status: disk.text === restore ? "already_reverted" : disk.text === expected ? "clean" : "conflict",
					added: regions.reduce((n, r) => n + r.j2 - r.j1, 0),
					removed: regions.reduce((n, r) => n + r.i2 - r.i1, 0),
				};
				files.push({ view, restore, diskHash: hash(disk.text) });
			} catch (error) {
				files.push({
					view: {
						...view,
						reason:
							error instanceof StudioRewindError
								? error.code === "INVALID_ARGUMENT"
									? "unsafe_path"
									: String(error.details?.reason ?? "history_gap")
								: "unreadable",
					},
				});
			}
		}
		if (
			manager !== this.session.sessionManager ||
			input.sessionId !== manager.getSessionId() ||
			leaf !== manager.getLeafId()
		)
			throw conflict();
		const token = crypto.randomUUID();
		const view: SessionRewindPreview = {
			targetId: target.id,
			previousLeafId: leaf,
			newLeafId: landing,
			...(input.granularity && { granularity: input.granularity }),
			...(input.blockIndex !== undefined && { blockIndex: input.blockIndex }),
			...(input.toolCallId && { toolCallId: input.toolCallId }),
			...(input.reopenAsk !== undefined && { reopenAsk: input.reopenAsk }),
			droppedTurns: turns.size,
			droppedMessages: dropped.filter(entry => entry.type === "message" || entry.type === "custom_message").length,
			droppedTurnIds: [...turns],
			files: files.map(file => file.view),
			hasUntrackedShellCommands: hasUntrackedShell(dropped),
			approximate: files.some(file => file.view.approximate),
			previewToken: token,
		};
		for (const [key, preview] of this.#previews) if (preview.expires < Date.now()) this.#previews.delete(key);
		while (this.#previews.size >= 20) this.#previews.delete(this.#previews.keys().next().value!);
		this.#previews.set(token, { sessionId: input.sessionId, expires: Date.now() + PREVIEW_TTL, view, files });
		return view;
	}

	async #save(record: UndoRecord): Promise<void> {
		const dir = path.join(this.#artifacts(), "rewind-undo");
		await fs.mkdir(dir, { recursive: true });
		await writeFileAtomically(path.join(dir, `${record.id}.json`), JSON.stringify(record));
	}
	async #prune(): Promise<void> {
		const dir = path.join(this.#artifacts(), "rewind-undo");
		const records: UndoRecord[] = [];
		for (const file of await fs.readdir(dir))
			if (/^[\da-f-]+\.json$/.test(file)) {
				const record = (await Bun.file(path.join(dir, file)).json()) as UndoRecord;
				if (record.sessionId === this.session.sessionId && record.status !== "pending") records.push(record);
			}
		records.sort((a, b) => b.createdAt - a.createdAt);
		for (const record of records.slice(10)) await fs.unlink(path.join(dir, `${record.id}.json`));
	}
	async #write(write: FileWrite): Promise<void> {
		let { absolute } = await this.#safePath(write.path);
		if (hash((await this.#read(write.path)).text) !== hash(write.before.text)) throw conflict();
		if (write.after === null) {
			await this.#safePath(write.path);
			if (write.before.text !== null) await fs.unlink(absolute);
			return;
		}
		const cwd = path.resolve(this.session.sessionManager.getCwd());
		let parent = cwd;
		for (const part of path.relative(cwd, path.dirname(absolute)).split(path.sep).filter(Boolean)) {
			parent = path.join(parent, part);
			await this.#safePath(write.path);
			try {
				await fs.mkdir(parent);
			} catch (error) {
				if (!isRecord(error) || error.code !== "EEXIST") throw error;
			}
		}
		const staged = `${absolute}.${crypto.randomUUID()}.rewind-tmp`;
		try {
			await writeFileAtomically(staged, write.after, write.afterMode ?? write.before.mode);
			absolute = (await this.#safePath(write.path)).absolute;
			if (hash((await this.#read(write.path)).text) !== hash(write.before.text)) throw conflict();
			await replaceFileAtomically(staged, absolute);
		} finally {
			// Never follow a parent link introduced during the operation, even during cleanup.
			try {
				await this.#safePath(staged);
				await fs.unlink(staged);
			} catch (error) {
				if (!isEnoent(error)) logger.warn("Rewind staging cleanup failed", { error: String(error) });
			}
		}
	}
	async #navigate(leafId: string | null): Promise<void> {
		const manager = this.session.sessionManager;
		const target = leafId ?? manager.getLeafId() ?? manager.getEntries()[0]?.id;
		if (target) {
			const result = await this.session.navigateTree(target, {
				exactLeaf: true,
				restoreRoot: leafId === null,
				allowAskReopen: false,
				requireIdle: true,
			});
			if (result.cancelled || result.aborted)
				throw new StudioRewindError(
					"COMMAND_BLOCKED",
					runtimeText("历史导航已取消。", "History navigation was cancelled."),
				);
		}
		await persistActiveLeaf(manager);
	}
	async #rollback(writes: readonly FileWrite[], leafId: string | null): Promise<void> {
		const errors: unknown[] = [];
		for (const write of [...writes].reverse()) {
			try {
				if (hash((await this.#read(write.path)).text) === hash(write.before.text)) continue;
				await this.#write({
					path: write.path,
					before: { text: write.after, mode: write.afterMode ?? write.before.mode },
					after: write.before.text,
					afterMode: write.before.mode,
				});
			} catch (error) {
				errors.push(error);
			}
		}
		if (this.session.sessionManager.getLeafId() !== leafId) {
			try {
				await this.#navigate(leafId);
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length)
			throw new StudioRewindError(
				"REWIND_ROLLBACK_FAILED",
				runtimeText(
					"回滚未能全部完成；原始快照已保留，请勿继续编辑。",
					"Rollback could not complete; original snapshots were retained. Do not continue editing.",
				),
				{ errors: errors.map(String) },
			);
	}

	#checkedPreview(input: SessionRewindExecuteInput) {
		const preview = input.previewToken ? this.#previews.get(input.previewToken) : undefined;
		if (
			input.previewToken &&
			(!preview ||
				preview.expires < Date.now() ||
				preview.sessionId !== this.session.sessionId ||
				preview.view.targetId !== input.targetId ||
				preview.view.granularity !== input.granularity ||
				preview.view.blockIndex !== input.blockIndex ||
				preview.view.toolCallId !== input.toolCallId ||
				preview.view.previousLeafId !== this.session.sessionManager.getLeafId())
		)
			throw conflict();
		return preview;
	}

	async execute(input: SessionRewindExecuteInput, commandId = "rewind"): Promise<SessionRewindResult> {
		if (this.session.isStreaming && input.stopInFlight) {
			this.#target(input.targetId, input);
			this.#checkedPreview(input);
			const { previewToken: _token, ...selection } = input;
			let result: SessionRewindResult;
			await this.session.withQueueDrainPaused(async () => {
				await this.session.abort({ reason: USER_INTERRUPT_LABEL, preserveQueuedInput: true });
				// An abort may append a terminal message. Only file restoration must re-confirm a changed baseline.
				result = await this.session.runIdleHistoryTransaction(() =>
					this.#execute(input.restoreFiles ? input : selection, commandId),
				);
			});
			return result!;
		}
		this.#idle();
		return this.session.runIdleHistoryTransaction(() => this.#execute(input, commandId));
	}

	async #execute(input: SessionRewindExecuteInput, commandId: string): Promise<SessionRewindResult> {
		this.#idle();
		if (this.#busy) throw conflict();
		this.#busy = true;
		try {
			const manager = this.session.sessionManager;
			const { exactLeaf, keepPart, dropped, landing } = this.#target(input.targetId, input);
			let preview = this.#checkedPreview(input);
			if (!preview) {
				const fresh = await this.preview({ ...input, sessionId: manager.getSessionId() });
				preview = this.#previews.get(fresh.previewToken)!;
			}
			const selected = new Set(
				input.restoreFiles
					? (input.selectedPaths ??
							preview.files.filter(file => file.view.status === "clean").map(file => file.view.path))
					: [],
			);
			const writes: FileWrite[] = [];
			for (const selectedPath of selected) {
				const file = preview.files.find(candidate => candidate.view.path === selectedPath);
				if (!file || file.restore === undefined || file.view.status === "unrevertible") throw unsafe();
				const disk = await this.#read(file.view.path);
				if (!input.allowStaleOverwrite && hash(disk.text) !== file.diskHash) throw conflict();
				// An explicit selection only authorizes a conflict the operator actually previewed.
				if (file.view.status === "conflict" && !input.previewToken && !input.allowStaleOverwrite) throw conflict();
				if (disk.text !== file.restore) writes.push({ path: file.view.path, before: disk, after: file.restore });
			}
			this.#idle();
			if (preview.view.previousLeafId !== manager.getLeafId() || preview.sessionId !== manager.getSessionId())
				throw conflict();
			const record: UndoRecord = {
				id: crypto.randomUUID(),
				sessionId: manager.getSessionId(),
				createdAt: Date.now(),
				previousLeafId: manager.getLeafId(),
				newLeafId: preview.view.newLeafId,
				status: "pending",
				// The branch map always supplies an explicit granularity. Its operations remain navigations.
				...(input.granularity === undefined &&
					!input.summarizeBranch && { history: this.#historyCut(dropped, landing) }),
				files: writes.map(write => ({
					path: write.path,
					before: pack(write.before.text),
					after: pack(write.after),
					mode: write.before.mode,
				})),
			};
			await this.#save(record); // Durable recovery for conversation-only rewinds too, before any workspace write.
			const written: FileWrite[] = [];
			let cutApplied = false;
			try {
				for (const write of writes) {
					this.#idle();
					await this.#write(write);
					written.push(write);
				}
				const result = await this.tree.navigate(commandId, {
					targetId: input.targetId,
					exactLeaf,
					keepPart,
					reopenAsk: input.reopenAsk ?? false,
					summarize: input.summarizeBranch,
					customInstructions: input.summaryInstructions,
				});
				if (result.cancelled || result.aborted)
					throw new StudioRewindError("COMMAND_BLOCKED", runtimeText("回退已取消。", "Rewind was cancelled."));
				record.newLeafId = manager.getLeafId();
				if (record.history?.changes.length) {
					if (record.newLeafId !== landing) throw conflict();
					await this.#applyCut(record.history, false);
					cutApplied = true;
				}
				record.status = "completed";
				await this.#save(record);
				await this.#prune().catch(error => logger.warn("Rewind undo retention failed", { error: String(error) }));
				return {
					rewindId: record.id,
					previousLeafId: record.previousLeafId,
					newLeafId: record.newLeafId,
					...(result.editorText === undefined ? {} : { editorText: result.editorText }),
					...(result.editorRichText === undefined ? {} : { editorRichText: result.editorRichText }),
					editorImages: result.editorImages ?? [],
					...(result.askReanswerCommitted && { askReanswerCommitted: true }),
					fileRevert: {
						restoredPaths: written.map(write => write.path),
						skippedPaths: preview.files
							.filter(file => !written.some(write => write.path === file.view.path))
							.map(file => file.view.path),
					},
				};
			} catch (error) {
				if (cutApplied) await this.#applyCut(record.history!, true);
				await this.#rollback(written, record.previousLeafId);
				await fs.unlink(path.join(this.#artifacts(), "rewind-undo", `${record.id}.json`));
				throw error;
			}
		} finally {
			this.#busy = false;
		}
	}

	undo(input: SessionRewindUndoInput): Promise<SessionRewindResult> {
		this.#idle();
		return this.session.runIdleHistoryTransaction(() => this.#undo(input));
	}

	async #undo(input: SessionRewindUndoInput): Promise<SessionRewindResult> {
		this.#idle();
		if (this.#busy) throw conflict();
		if (!/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(input.rewindId)) throw unsafe();
		this.#busy = true;
		try {
			const manager = this.session.sessionManager;
			const record = (await Bun.file(path.join(this.#artifacts(), "rewind-undo", `${input.rewindId}.json`))
				.json()
				.catch(error => {
					if (!isEnoent(error)) throw error;
					throw new StudioRewindError(
						"REWIND_CONFLICT",
						runtimeText(
							"撤销记录已不存在或已过期。",
							"This rewind can no longer be undone. Its undo record is missing or expired.",
						),
					);
				})) as UndoRecord;
			if (
				record.sessionId !== manager.getSessionId() ||
				record.status !== "completed" ||
				record.newLeafId !== manager.getLeafId()
			)
				throw conflict();
			const writes: FileWrite[] = [];
			if (input.restoreFiles !== false)
				for (const file of record.files) {
					const before = await this.#read(file.path);
					if (hash(before.text) !== hash(unpack(file.after))) throw conflict();
					writes.push({ path: file.path, before, after: unpack(file.before), afterMode: file.mode });
				}
			// The existing durable record contains both sides; nothing is written until all paths pass.
			await this.#save(record);
			const written: FileWrite[] = [];
			try {
				for (const write of writes) {
					this.#idle();
					await this.#write(write);
					written.push(write);
				}
				const cut = record.history;
				if (cut?.changes.length) await this.#applyCut(cut, true);
				try {
					await this.#navigate(record.previousLeafId);
					await this.#save({ ...record, status: "undone", history: undefined });
				} catch (error) {
					if (cut?.changes.length) {
						if (manager.getLeafId() !== record.newLeafId) await this.#navigate(record.newLeafId);
						await this.#applyCut(cut, false);
					}
					throw error;
				}
				return {
					rewindId: record.id,
					previousLeafId: record.newLeafId,
					newLeafId: record.previousLeafId,
					undone: true,
					fileRevert: {
						restoredPaths: writes.map(write => write.path),
						skippedPaths: input.restoreFiles === false ? record.files.map(file => file.path) : [],
					},
				};
			} catch (error) {
				await this.#rollback(written, record.newLeafId);
				throw error;
			}
		} finally {
			this.#busy = false;
		}
	}
}
