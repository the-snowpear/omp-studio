import { recoverAskHtml } from "../../tools/ask";
import * as path from "node:path";
import { recordText, sessionConversationPaths, type ConversationStep } from "../../session/conversation-tree";
import { listSessionsReadOnly, readSessionPaths } from "../../session/session-listing";
import type { SessionEntry } from "../../session/session-entries";
import type { SessionManager } from "../../session/session-manager";
import type {
	SessionBranchGraph,
	SessionBranchGraphNode,
	SessionBranchComparison,
	SessionBranchComparisonEntry,
} from "../generated/contracts/session-tree";
import { sanitizePublicText } from "./conversation-sanitizer";
import { runtimeText } from "../locale";

type Row = { leaf: string; sessionId?: string; createdAt: string; steps: readonly ConversationStep[] };
const excerpt = (value: string) => sanitizePublicText(value, 240).text;

async function branches(manager: SessionManager) {
	const roots = manager.getTree();
	const active = manager.getLeafId();
	const rows: Row[] = sessionConversationPaths(roots, active).map(({ key, steps }) => ({
		leaf: key,
		createdAt: manager.getEntry(key)?.timestamp ?? "",
		steps,
	}));
	const file = manager.getSessionFile();
	if (!file) return rows;
	const storage = manager.getStorage();
	const listed = await listSessionsReadOnly(manager.getSessionDir(), storage);
	const byId = new Map(listed.map(s => [s.id, s]));
	const byPath = new Map(listed.map(s => [path.resolve(s.path), s.id]));
	const children = new Map<string, string[]>();
	const parents = new Map<string, string>();
	for (const s of listed) {
		if (s.continuationOf) continue;
		// CLI forks store the parent id. Studio also supports older file-path links.
		const link = s.parentSessionPath;
		const parent =
			s.branchOf ?? (link && (s.forkTrigger === "fork" && byId.has(link) ? link : byPath.get(path.resolve(link))));
		if (!parent || parent === s.id) continue;
		parents.set(s.id, parent);
		const siblings = children.get(parent) ?? [];
		siblings.push(s.id);
		children.set(parent, siblings);
	}
	const seen = new Set<string>();
	const queue = [manager.getSessionId()];
	while (queue.length) {
		const id = queue.pop()!;
		if (seen.has(id)) continue;
		seen.add(id);
		const parent = parents.get(id);
		if (parent) queue.push(parent);
		for (const child of children.get(id) ?? []) queue.push(child);
	}
	const family = [...seen].filter(id => id !== manager.getSessionId()).flatMap(id => byId.get(id) ?? []);
	const paths = await readSessionPaths(
		family.map(s => s.path),
		storage,
	);
	const info = new Map(family.map(s => [s.path, s]));
	for (const { key, steps } of paths) {
		const sibling = info.get(key)!;
		rows.push({ leaf: sibling.id, sessionId: sibling.id, steps, createdAt: sibling.created.toISOString() });
	}
	return rows;
}

function summary(
	entry: SessionEntry | undefined,
	step: ConversationStep,
):
	| { kind: SessionBranchGraphNode["kind"]; text: string; toolName?: string; toolCallId?: string; isError?: boolean }
	| undefined {
	if (step.prompt !== undefined) return { kind: "user", text: excerpt(step.prompt) };
	if (entry?.type === "compaction") return { kind: "compaction", text: excerpt(entry.summary) };
	if (entry?.type === "message") {
		const msg = entry.message;
		if (msg.role === "assistant") return { kind: "assistant", text: excerpt(step.reply ?? "") };
		if (msg.role === "toolResult")
			return {
				kind: msg.toolName === "ask" ? "ask" : "toolCall",
				text: excerpt(recordText(msg.content)),
				toolName: msg.toolName,
				toolCallId: msg.toolCallId,
				isError: msg.isError,
			};
	}
	if (step.reply !== undefined) return { kind: "assistant", text: excerpt(step.reply) };
}

const label = (kind: SessionBranchGraphNode["kind"]) =>
	({
		user: runtimeText("用户", "User"),
		assistant: runtimeText("助手", "Assistant"),
		thinking: runtimeText("思考", "Thinking"),
		assistantText: runtimeText("回复", "Reply"),
		toolCall: runtimeText("工具", "Tool"),
		ask: runtimeText("提问", "Ask"),
		compaction: runtimeText("压缩", "Compaction"),
	})[kind];

export async function readSessionBranchGraph(manager: SessionManager): Promise<SessionBranchGraph> {
	const rows = await branches(manager);
	const activeLeafId = manager.getLeafId();
	const active = new Set(manager.getBranch().map(e => e.id));
	const seen = new Map<string, SessionBranchGraphNode>();
	const calls = new Map<string, { blockIndex: number; messageId: string; hasAskForm: boolean }>();
	let emptyBranchesFiltered = 0;
	for (const [lane, row] of rows.entries()) {
		let parentId: string | null = null;
		let lastShared: string | undefined;
		let hasMessage = false;
		for (const step of row.steps) {
			const entry = manager.getEntry(step.id);
			const content = summary(entry, step);
			if (!content) continue;
			hasMessage = true;
			const previous = seen.get(step.id);
			if (previous) {
				seen.set(step.id, { ...previous, branchCount: previous.branchCount + 1 });
				if (entry) lastShared = step.id;
				parentId = step.id;
				continue;
			}
			const call = content.toolCallId && calls.get(content.toolCallId);
			const node: SessionBranchGraphNode = {
				id: step.id,
				messageId: step.id,
				...(!entry && row.sessionId && { ownerSessionId: row.sessionId }),
				parentId,
				kind: content.kind,
				label: content.toolName ?? label(content.kind),
				preview: content.text,
				createdAt: entry?.timestamp ?? row.createdAt,
				lane,
				branchCount: 1,
				onActivePath: active.has(step.id),
				...(content.toolName && { toolName: content.toolName, toolCallId: content.toolCallId }),
				...(content.kind === "ask" && { hasAskForm: !!call && call.hasAskForm }),
				...(content.kind === "toolCall" && call && { messageId: call.messageId, blockIndex: call.blockIndex }),
			};
			seen.set(step.id, node);
			parentId = step.id;
			if (entry?.type === "message" && entry.message.role === "assistant") {
				for (const [blockIndex, block] of entry.message.content.entries()) {
					if (block.type !== "text" && block.type !== "thinking" && block.type !== "toolCall") continue;
					if (block.type === "toolCall")
						calls.set(block.id, {
							messageId: step.id,
							blockIndex,
							hasAskForm: block.name === "ask" && recoverAskHtml(block.arguments) !== undefined,
						});
					const kind = block.type === "text" ? "assistantText" : block.type;
					const id = step.id + ":" + blockIndex;
					seen.set(id, {
						...node,
						id,
						parentId: step.id,
						kind,
						label: block.type === "toolCall" ? block.name : label(kind),
						blockIndex,
						preview: excerpt(
							block.type === "text" ? block.text : block.type === "thinking" ? block.thinking : block.name,
						),
						...(block.type === "toolCall" && { toolName: block.name, toolCallId: block.id }),
					});
				}
			}
		}
		if (!hasMessage) emptyBranchesFiltered++;
		if (row.sessionId && lastShared) {
			const node = seen.get(lastShared)!;
			seen.set(lastShared, { ...node, forkedSessionIds: [...(node.forkedSessionIds ?? []), row.sessionId] });
		}
	}
	return {
		sessionId: manager.getSessionId(),
		activeLeafId,
		nodes: [...seen.values()],
		emptyBranchesFiltered,
		supportsFineGrainedRewind: true,
	};
}

export async function compareSessionBranches(
	manager: SessionManager,
	forkPointId: string,
	branchLeafIds?: readonly string[],
): Promise<SessionBranchComparison> {
	const rows = await branches(manager);
	const wanted = branchLeafIds && new Set(branchLeafIds);
	const compared: SessionBranchComparison["branches"][number][] = [];
	for (const row of rows) {
		const lastVisible = row.steps.findLast(s => summary(manager.getEntry(s.id), s) !== undefined);
		if (wanted && !wanted.has(row.leaf) && (!lastVisible || !wanted.has(lastVisible.id))) continue;
		const forkIndex = row.steps.findIndex(s => s.id === forkPointId);
		if (forkIndex < 0 && forkPointId !== "root") continue;
		const entries: SessionBranchComparisonEntry[] = [];
		for (const step of row.steps.slice(forkIndex + 1)) {
			const entry = manager.getEntry(step.id);
			const content = summary(entry, step);
			if (content)
				entries.push({
					id: step.id,
					kind: content.kind,
					role: entry?.type === "message" ? entry.message.role : content.kind,
					preview: content.text,
					...(content.toolName && { toolName: content.toolName, isError: content.isError }),
				});
		}
		if (!entries.length) continue;
		const firstPrompt = entries.find(e => e.role === "user")?.preview ?? "";
		compared.push({
			branchLeafId: row.leaf,
			...(row.sessionId && { forkedSessionId: row.sessionId }),
			label: firstPrompt || entries[0]!.preview || label("assistant"),
			firstPrompt,
			createdAt: row.createdAt,
			entries,
		});
	}
	return { forkPointId, branches: compared };
}
