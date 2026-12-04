import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isEnoent, logger } from "@oh-my-pi/pi-utils";
import type { CommitContext, CommitOutcome, CommitRequest, PreparedSelection } from "../../commit/selective/apply";
import { commitSelection, prepareCommitSelection } from "../../commit/selective/apply";
import type { Draft, ScopeSpec, SelectionTarget } from "../../commit/selective/draft";
import { type DraftContext, draftFor as createNativeDraft } from "../../commit/selective/prelude-definition";
import { CHANGE_JOURNAL_FILE } from "../../session/artifacts-dir-entries";

export type { DraftContext } from "../../commit/selective/prelude-definition";
const MAX_DRAFTS = 8;
const MAX_DRAFT_BYTES = 64 * 1024 * 1024;
export const COMMIT_DRAFT_LEASE_MS = 5 * 60 * 1000;
const OWN_COMMITS_FILE = "studio-commits";

async function readOwnedCommits(artifactsDir: string | null | undefined): Promise<Set<string>> {
	if (!artifactsDir) return new Set();
	const read = (name: string) =>
		fs.readFile(path.join(artifactsDir, name), "utf8").catch(error => {
			if (isEnoent(error)) return "";
			throw error;
		});
	const commits = new Set((await read(OWN_COMMITS_FILE)).trim().split("\n").filter(Boolean));
	for (const line of (await read(CHANGE_JOURNAL_FILE)).split("\n")) {
		if (!line) continue;
		try {
			const record = JSON.parse(line);
			if (record?.type === "commit" && typeof record.sha === "string") commits.add(record.sha);
		} catch {
			/* A torn write does not invalidate the other journal entries. */
		}
	}
	return commits;
}

export type DraftSelectionAction =
	| { action: "take" | "drop"; target: SelectionTarget }
	| { action: "only"; globs: readonly string[] };

export interface StoredCommitDraft {
	readonly draft: Draft;
	readonly scope: ScopeSpec;
	readonly expiresAt: number;
	readonly lifetime: AbortController;
	prepared?: PreparedSelection;
}

/** Retains Studio drafts and their immutable previews across the GUI and eval tools. */
export class CommitDraftStore {
	#entries = new Map<string, StoredCommitDraft>();
	#timer: Timer | undefined;
	constructor(
		readonly now: () => number = Date.now,
		readonly onEmpty?: () => void,
		readonly artifactsDir?: string | null,
	) {}

	#prune(): void {
		for (const [id, entry] of this.#entries) {
			if (entry.expiresAt <= this.now() || entry.draft.consumed) this.release(id);
		}
	}

	#schedule(): void {
		if (this.#timer) clearTimeout(this.#timer);
		this.#timer = undefined;
		if (this.#entries.size === 0) {
			queueMicrotask(() => {
				if (this.#entries.size === 0) this.onEmpty?.();
			});
			return;
		}
		const next = Math.min(...[...this.#entries.values()].map(entry => entry.expiresAt));
		this.#timer = setTimeout(
			() => {
				this.#timer = undefined;
				this.#prune();
				this.#schedule();
			},
			Math.max(1, next - this.now()),
		);
		this.#timer.unref();
	}

	#bytes(entry: StoredCommitDraft): number {
		return entry.draft.retainedBytes + 2 * (entry.prepared?.bytes ?? 0);
	}

	#fit(keep: string, bytes: number): void {
		if (bytes > MAX_DRAFT_BYTES) throw new Error("Draft is too large to retain; narrow the repository changes.");
		let total = bytes;
		for (const [id, entry] of this.#entries) if (id !== keep) total += this.#bytes(entry);
		for (const [id, entry] of this.#entries) {
			if (this.#entries.size + (this.#entries.has(keep) ? 0 : 1) <= MAX_DRAFTS && total <= MAX_DRAFT_BYTES) break;
			if (id === keep || entry.draft.busy) continue;
			total -= this.#bytes(entry);
			this.release(id);
		}
		if (total > MAX_DRAFT_BYTES || (!this.#entries.has(keep) && this.#entries.size >= MAX_DRAFTS)) {
			throw new Error("All commit draft slots are busy; finish or release a draft.");
		}
	}

	remember(draft: Draft, scope: ScopeSpec): StoredCommitDraft {
		this.#prune();
		this.#fit(draft.id, draft.retainedBytes);
		const entry: StoredCommitDraft = {
			draft,
			scope,
			expiresAt: this.now() + COMMIT_DRAFT_LEASE_MS,
			lifetime: new AbortController(),
		};
		this.#entries.set(draft.id, entry);
		this.#schedule();
		return entry;
	}

	get(id: string, revision?: number): StoredCommitDraft {
		this.#prune();
		const entry = this.#entries.get(id);
		if (!entry) throw new Error(`Draft ${id} expired or was committed; prepare a new draft.`);
		if (revision !== undefined) entry.draft.assertRevision(revision);
		return entry;
	}

	select(id: string, action: DraftSelectionAction, revision?: number): { entry: StoredCommitDraft; report: string } {
		const entry = this.get(id, revision);
		const before = entry.draft.revision;
		const report =
			action.action === "only" ? entry.draft.only(action.globs) : entry.draft[action.action](action.target);
		if (entry.draft.revision !== before) entry.prepared = undefined;
		return { entry, report };
	}

	async preview(id: string, revision: number, signal?: AbortSignal): Promise<PreparedSelection> {
		const entry = this.get(id, revision);
		const combined = signal ? AbortSignal.any([signal, entry.lifetime.signal]) : entry.lifetime.signal;
		const prepared = await prepareCommitSelection(entry.draft, combined);
		combined.throwIfAborted();
		if (this.get(id, revision) !== entry) throw new Error("Draft expired while preparing the preview.");
		this.#fit(id, entry.draft.retainedBytes + 2 * prepared.bytes);
		entry.prepared = prepared;
		return prepared;
	}

	prepared(id: string, revision: number, previewId: string): PreparedSelection {
		const entry = this.get(id, revision);
		if (!entry.prepared || entry.prepared.id !== previewId || entry.prepared.revision !== revision) {
			throw new Error("Preview expired or selection changed; preview again.");
		}
		return entry.prepared;
	}

	async commit(
		id: string,
		request: CommitRequest,
		context: CommitContext,
		confirmation?: { revision: number; previewId: string },
	): Promise<CommitOutcome> {
		const entry = this.get(id, confirmation?.revision);
		const prepared = confirmation ? this.prepared(id, confirmation.revision, confirmation.previewId) : undefined;
		const signal = context.signal ? AbortSignal.any([context.signal, entry.lifetime.signal]) : entry.lifetime.signal;
		try {
			const ownCommits = request.amend ? await readOwnedCommits(this.artifactsDir) : undefined;
			const outcome = await commitSelection(entry.draft, request, {
				...context,
				signal,
				prepared,
				assertAmend:
					ownCommits &&
					(head => {
						if (!head || !ownCommits.has(head))
							throw new Error("HEAD was not made by this session's commit flow.");
					}),
			});
			if (this.artifactsDir) {
				await fs.appendFile(path.join(this.artifactsDir, OWN_COMMITS_FILE), `${outcome.sha}\n`).catch(error => {
					logger.warn("Could not record the session's selective commit", { error: String(error) });
				});
			}
			return outcome;
		} finally {
			if (entry.draft.consumed) this.release(id);
		}
	}

	release(id: string): boolean {
		const entry = this.#entries.get(id);
		if (!entry) return false;
		this.#entries.delete(id);
		entry.lifetime.abort(new Error("Commit draft released or expired."));
		this.#schedule();
		return true;
	}

	clear(): void {
		for (const id of this.#entries.keys()) this.release(id);
		this.#schedule();
	}
}

const draftStores = new Map<string, CommitDraftStore>();

/** Process lifetime supplies Runtime isolation; native session/agent/artifact identity supplies session isolation. */
export function commitDraftStoreFor(context: DraftContext): CommitDraftStore {
	if (!context.sessionId) throw new Error("A shared commit draft requires a native session identity.");
	const key = JSON.stringify([context.sessionId, context.agent, context.artifactsDir]);
	let store = draftStores.get(key);
	if (!store) {
		store = new CommitDraftStore(
			Date.now,
			() => {
				if (draftStores.get(key) === store) draftStores.delete(key);
			},
			context.artifactsDir,
		);
		draftStores.set(key, store);
	}
	return store;
}

/** Draft the repository's changes once, then make that same draft available to every native surface. */
export async function draftFor(context: DraftContext, scope?: ScopeSpec): Promise<Draft> {
	const draft = await createNativeDraft(context, scope);
	if (context.sessionId) commitDraftStoreFor(context).remember(draft, scope);
	return draft;
}
