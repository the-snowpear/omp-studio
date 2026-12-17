import { advanceToolOutputGap } from "../generated/contracts/transcript-projection";
import { mergeWorkTape } from "../generated/contracts/work-tape";
import { type ConversationRuntimeEvent, type ToolOutputGap } from "../conversation-protocol";

export const REWRITE_INTERVAL_MS = 250;
const REWRITE_BYTES = 64 * 1024;

type Updated = Extract<ConversationRuntimeEvent, { kind: "conversation.tool.updated" }>;
export type ToolSnapshot = Omit<
	Updated,
	"kind" | "sessionId" | "turnId" | "messageId" | "toolCallId" | "jobId" | "updateMode"
>;

function tail(text: string, limit: number) {
	const raw = Buffer.from(text);
	if (raw.length <= limit) return { text };
	let start = raw.length - limit;
	while ((raw[start] & 0xc0) === 0x80) start++;
	return { text: raw.subarray(start).toString(), gap: { mode: "tail" as const, elidedHeadBytes: start } };
}

/** One producer's snapshots. Only text actually emitted advances the append
 * baseline. A pending replacement can be superseded without losing metadata. */
export class ConversationToolStream {
	#sent?: string;
	#sentGap?: ToolOutputGap;
	#lastReplace = -Infinity;
	#pending?: ToolSnapshot;
	#held?: { output: string; outputGap?: ToolOutputGap; truncated?: boolean };
	#images?: Updated["images"];
	#replies?: Updated["replies"];

	get pending() {
		return !!this.#pending || !!this.#held;
	}
	get text() {
		return this.#pending?.output ?? this.#held?.output ?? this.#sent;
	}

	queue(snapshot: ToolSnapshot): number {
		const previous = this.#pending;
		const merged = mergeWorkTape(previous, snapshot);
		const { images, replies, output, outputGap, truncated, progress, askPreview, toolProjection, presentation } =
			snapshot;
		const pending: ToolSnapshot = {
			...merged,
			progress: progress ?? previous?.progress,
			askPreview: askPreview ?? previous?.askPreview,
			presentation: presentation ?? previous?.presentation,
			toolProjection: toolProjection ?? previous?.toolProjection,
			images: images && !Bun.deepEquals(images, this.#images) ? images : previous?.images,
			replies: replies && !Bun.deepEquals(replies, this.#replies) ? replies : previous?.replies,
			output: output ?? previous?.output,
			outputGap: output === undefined ? previous?.outputGap : outputGap,
			truncated: output === undefined ? previous?.truncated : truncated,
		};
		this.#pending = pending;
		if (output !== undefined) this.#held = undefined;
		if (output === undefined || output === this.#sent) return 0;
		return this.#sent !== undefined && output.startsWith(this.#sent)
			? output.length - this.#sent.length
			: output.length;
	}

	flush(now: number, force: boolean, emit: (snapshot: ToolSnapshot & { updateMode: "append" | "replace" }) => void) {
		const { output, outputGap, truncated, ...meta } = this.#pending ?? {};
		this.#pending = undefined;
		const current = output !== undefined ? { output, outputGap, truncated } : this.#held;
		const text = current?.output;
		const changed = text !== undefined && text !== this.#sent;
		const append = changed && this.#sent !== undefined && text.startsWith(this.#sent);
		const rewrite = changed && this.#sent !== undefined && !append && meta.presentation !== "reply";
		const delay = this.#lastReplace + REWRITE_INTERVAL_MS - now;
		const hold = rewrite && !force && delay > 0;
		this.#held = hold ? current : undefined;
		const snapshot = { ...meta, updateMode: "append" } as ToolSnapshot & { updateMode: "append" | "replace" };
		if (changed && !hold) {
			const slice = rewrite ? tail(text, REWRITE_BYTES) : { text: append ? text.slice(this.#sent!.length) : text };
			snapshot.output = slice.text;
			snapshot.updateMode = append ? "append" : "replace";
			const gap = advanceToolOutputGap(undefined, current?.outputGap, true, slice.gap?.elidedHeadBytes ?? 0);
			if (gap) snapshot.outputGap = gap;
			if (gap || current?.truncated) snapshot.truncated = true;
			if (!append || current?.outputGap) this.#sentGap = current?.outputGap;
			this.#sent = text;
			if (!append) this.#lastReplace = now;
		}
		if (snapshot.images) this.#images = snapshot.images;
		if (snapshot.replies) this.#replies = snapshot.replies;
		if (
			snapshot.output !== undefined ||
			Object.entries(meta).some(
				([key, value]) => key !== "toolProjection" && key !== "presentation" && value !== undefined,
			)
		)
			emit(snapshot);
		return hold ? delay : undefined;
	}

	/** Re-reading a running job is bounded independently of its producer cursor. */
	preview() {
		const text = this.text;
		if (text === undefined) return {};
		const sample = tail(text, 256 * 1024);
		const upstreamGap =
			this.#pending?.output !== undefined
				? this.#pending.outputGap
				: this.#held
					? this.#held.outputGap
					: this.#sentGap;
		const gap = advanceToolOutputGap(undefined, upstreamGap, true, sample.gap?.elidedHeadBytes ?? 0);
		return { output: sample.text, ...(gap && { truncated: true, outputGap: gap }) };
	}
}
