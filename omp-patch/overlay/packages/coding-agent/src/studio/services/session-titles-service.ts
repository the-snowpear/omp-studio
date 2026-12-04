import { splitCardTitle } from "../../utils/title-card";
import * as fs from "node:fs/promises";
import { sanitizeText } from "@oh-my-pi/pi-utils";
import { LRUCache } from "@oh-my-pi/pi-utils/lru";
import type { AgentSession } from "../../session/agent-session";
import { type FileEntry, type SessionTitleSource, TITLE_CHANGE_ENTRY_TYPE } from "../../session/session-entries";
import { parseSessionContent, visitEntriesFromFile } from "../../session/session-loader";
import { SessionManager } from "../../session/session-manager";
import { FileSessionStorage, type SessionStorage } from "../../session/session-storage";
import type {
	SessionTitleCard,
	SessionTitleRow,
	SessionTitlesOperation,
	SessionTitlesResult,
} from "../session-titles-protocol";
import { SessionControlError } from "./session-control-service";
function clean(value: string, max: number): string {
	return sanitizeText(value)
		.replace(/[\x00-\x1f]/g, " ")
		.trim()
		.slice(0, max);
}
function card(value: SessionTitleCard | undefined): SessionTitleCard | undefined {
	if (!value || typeof value.code !== "string" || !/^[A-Z0-9]{1,6}$/.test(value.code)) return;
	return {
		code: value.code,
		...(typeof value.emoji === "string" && value.emoji.length <= 32 && clean(value.emoji, 32)
			? { emoji: clean(value.emoji, 32) }
			: {}),
		...(typeof value.nf === "string" && /^nf-[a-z0-9_-]{1,125}$/.test(value.nf) ? { nf: value.nf } : {}),
	};
}
function cardForTitle(title: string | undefined, entries: readonly FileEntry[]): SessionTitleCard | undefined {
	if (!title) return undefined;
	const parsed = splitCardTitle(title);
	if (parsed) return { code: parsed.code, emoji: parsed.icon };
	// Legacy Studio sessions kept the card beside the title.
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i]!;
		if (entry.type !== TITLE_CHANGE_ENTRY_TYPE) continue;
		if (entry.title !== title || !("card" in entry) || !entry.card || typeof entry.card !== "object")
			return undefined;
		const old = entry.card as Record<string, unknown>;
		if (typeof old.code !== "string") return undefined;
		return {
			code: old.code,
			...(typeof old.emoji === "string" ? { emoji: old.emoji } : {}),
			...(typeof old.nf === "string" ? { nf: old.nf } : {}),
		};
	}
	return undefined;
}

/** Read only title metadata without acquiring session ownership or writing migrations. */
export async function peekSessionTitle(
	filePath: string,
	storage: SessionStorage = new FileSessionStorage(),
): Promise<{ sessionId: string; title?: string; source?: SessionTitleSource; card?: SessionTitleCard }> {
	const [prefix, suffix] = await storage.readTextSlices(filePath, 64 * 1024, 64 * 1024);
	const loaded = parseSessionContent(prefix);
	const header = loaded.entries[0];
	if (loaded.invalidHeader || !header || header.type !== "session")
		throw new Error("The saved session is incomplete or damaged; title inspection cannot continue");
	let card = cardForTitle(header.title, []);
	if (header.title && !card) {
		const tail = parseSessionContent(suffix.slice(suffix.indexOf("\n") + 1)).entries;
		let latest = tail.findLast(entry => entry.type === TITLE_CHANGE_ENTRY_TYPE);
		if (!latest) {
			await visitEntriesFromFile(
				filePath,
				entry => {
					if (entry.type === TITLE_CHANGE_ENTRY_TYPE) latest = entry;
				},
				storage,
			);
		}
		if (latest) card = cardForTitle(header.title, [latest]);
	}
	return {
		sessionId: header.id,
		...(header.title ? { title: header.title } : {}),
		...(header.titleSource ? { source: header.titleSource } : {}),
		...(card ? { card } : {}),
	};
}

export class StudioSessionTitlesService {
	readonly #cache = new LRUCache<string, { identity: string; row: SessionTitleRow }>({ max: 128 });
	constructor(readonly session: AgentSession) {}
	async execute(operation: SessionTitlesOperation): Promise<SessionTitlesResult> {
		const check = () => {
			if (operation.sessionId !== this.session.sessionId)
				throw new SessionControlError("COMMAND_BLOCKED", "Session changed during title inspection");
		};
		check();
		const manager = this.session.sessionManager;
		const targets =
			operation.targetSessionIds.includes(operation.sessionId) && operation.targetSessionIds.length === 1
				? []
				: await SessionManager.list(manager.getCwd(), manager.getSessionDir());
		check();
		const rows: SessionTitleRow[] = [];
		for (const id of operation.targetSessionIds) {
			check();
			if (id === operation.sessionId) {
				const title = manager.getSessionName(),
					nativeCard = card(cardForTitle(title, manager.getEntries()));
				rows.push({
					sessionId: id,
					state: "available",
					...(title ? { title: clean(splitCardTitle(title)?.title ?? title, 1024) } : {}),
					...(manager.titleSource ? { source: manager.titleSource } : {}),
					...(title && nativeCard ? { card: nativeCard } : {}),
				});
				continue;
			}
			const target = targets.find(row => row.id === id);
			if (!target) {
				rows.push({ sessionId: id, state: "missing" });
				continue;
			}
			try {
				const stat = await fs.stat(target.path);
				check();
				const identity = stat.dev + ":" + stat.ino + ":" + stat.size + ":" + stat.mtimeMs + ":" + stat.ctimeMs,
					cached = this.#cache.get(target.path);
				if (cached?.identity === identity && cached.row.sessionId === id && cached.row.title !== undefined) {
					rows.push(cached.row);
					continue;
				}
				const saved = await peekSessionTitle(target.path);
				check();
				const after = await fs.stat(target.path);
				check();
				if (
					saved.sessionId !== id ||
					after.size !== stat.size ||
					after.mtimeMs !== stat.mtimeMs ||
					after.ctimeMs !== stat.ctimeMs
				)
					throw new Error("Session changed while reading title metadata; refresh to try again");
				const nativeCard = card(saved.card),
					title = saved.title && clean(saved.title, 1024);
				const row: SessionTitleRow = {
					sessionId: id,
					state: "available",
					...(title ? { title } : {}),
					...(saved.source ? { source: saved.source } : {}),
					...(title && nativeCard ? { card: nativeCard } : {}),
				};
				this.#cache.set(target.path, { identity, row });
				rows.push(row);
			} catch (cause) {
				check();
				rows.push({
					sessionId: id,
					state: "unavailable",
					reason:
						clean(cause instanceof Error ? cause.message : String(cause), 512) || "Title metadata unavailable",
				});
			}
		}
		check();
		return { rows };
	}
}
