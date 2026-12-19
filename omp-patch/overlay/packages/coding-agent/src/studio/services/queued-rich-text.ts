import { diffLineRuns } from "@oh-my-pi/pi-natives";
import { flattenRichText, isRichTextAtom, type RichTextAtom, type RichTextPart } from "@oh-my-pi/pi-wire";
import { richTextToPlainCopy } from "../../atoms";

interface QueueTextSpan {
	from: number;
	to: number;
	at: number;
}

function queueTextTokens(text: string, peer: string): { lines: string; offsets: number[] } {
	const available = new Set(peer.split(""));
	const tokens: string[] = [];
	const offsets: number[] = [];
	for (let offset = 0; offset < text.length; offset++) {
		const unit = text[offset]!;
		// These units cannot match. Skipping them reduces work on large replacements.
		if (!available.has(unit)) continue;
		tokens.push(unit === "\n" ? "LF" : unit);
		offsets.push(offset);
	}
	return { lines: tokens.join("\n"), offsets };
}

/** Match UTF-16 units through the native exact token diff. */
function queueTextSpans(original: string, text: string): QueueTextSpan[] {
	const before = queueTextTokens(original, text);
	const after = queueTextTokens(text, original);
	if (!before.offsets.length) return [];
	const spans: QueueTextSpan[] = [];
	let oldIndex = 0;
	let newIndex = 0;
	for (const run of diffLineRuns(before.lines, after.lines)) {
		if (run.added) newIndex += run.count;
		else if (run.removed) oldIndex += run.count;
		else {
			for (let i = 0; i < run.count; i++) {
				const from = before.offsets[oldIndex++]!;
				const at = after.offsets[newIndex++]!;
				const previous = spans.at(-1);
				if (previous?.to === from && previous.at + (from - previous.from) === at) previous.to++;
				else spans.push({ from, to: from + 1, at });
			}
		}
	}
	return spans;
}

/** Keep only positions that agree when the edit is read from either end. */
function stableQueueTextSpans(original: string, text: string): QueueTextSpan[] {
	const forward = queueTextSpans(original, text);
	const reverse = (value: string) => value.split("").reverse().join("");
	const backward = queueTextSpans(reverse(original), reverse(text))
		.reverse()
		.map(({ from, to, at }) => ({
			from: original.length - to,
			to: original.length - from,
			at: text.length - at - (to - from),
		}));
	const shared: QueueTextSpan[] = [];
	let left = 0;
	let right = 0;
	while (left < forward.length && right < backward.length) {
		const a = forward[left]!;
		const b = backward[right]!;
		const from = Math.max(a.from, b.from);
		const to = Math.min(a.to, b.to);
		if (from < to && a.at - a.from === b.at - b.from) shared.push({ from, to, at: a.at + from - a.from });
		if (a.to <= b.to) left++;
		if (b.to <= a.to) right++;
	}
	return shared;
}

function hasHiddenAtomAnchor(original: string, span: QueueTextSpan, offset: number): boolean {
	// A zero-width secret needs an unchanged neighboring word, including its word boundary.
	const left = original.slice(span.from, offset);
	const right = original.slice(offset, span.to);
	const leftWord = /(?:^|\s)(\S+)\s*$/u.exec(left);
	const rightWord = /^\s*\S+/u.exec(right);
	if (leftWord && /[^\s\p{P}]/u.test(leftWord[1]!)) {
		if (leftWord.index > 0 || /^\s/u.test(leftWord[0]) || span.from === 0 || /\s/u.test(original[span.from - 1]!))
			return true;
	}
	if (rightWord && /[^\s\p{P}]/u.test(rightWord[0])) {
		return rightWord[0].length < right.length || span.to === original.length || /\s/u.test(original[span.to]!);
	}
	return false;
}

function atomBoundaryPreserved(
	atom: RichTextAtom,
	original: string,
	from: number,
	text: string,
	at: number,
	width: number,
): boolean {
	if (atom.type === "paste") return true;
	const before = text[at - 1] ?? "";
	const after = text[at + width] ?? "";
	const sameBefore = before === (original[from - 1] ?? "");
	const sameAfter = after === (original[from + width] ?? "");
	// A plain-text edit can change the spelling of a reference at its edge.
	// A match inside that replacement must not retain the old reference.
	if (atom.type === "secret") {
		return (sameBefore || !before || /[\s"'`(<=]/u.test(before)) && (sameAfter || !/[a-z0-9._-]/u.test(after));
	}
	return (sameBefore || !before || /\s/u.test(before)) && (sameAfter || !after || /\s/u.test(after));
}

/** Reuse original atoms at preserved positions in the queue's plain-text editor. */
export function editQueuedRichText(parts: readonly RichTextPart[], text: string): readonly RichTextPart[] {
	// A textarea normalizes CRLF in the visible draft. Retain the original atom data.
	const visible = parts.map(richTextToPlainCopy);
	if (!text.includes("\r")) {
		for (const [index, value] of visible.entries()) visible[index] = value.replace(/\r\n?/g, "\n");
	}
	// The queue chip trims the projected document. Clamp each part to those visible bounds.
	const projection = visible.join("");
	const original = projection.trim();
	const leadingSpace = projection.length - projection.trimStart().length;
	const visibleOffset = (offset: number) => Math.min(original.length, Math.max(0, offset - leadingSpace));
	if (original === text) return parts;
	if (!parts.some(isRichTextAtom)) return [text];
	const spans = stableQueueTextSpans(original, text);
	const result: RichTextPart[] = [];
	let offset = 0;
	let written = 0;
	let index = 0;
	const append = (part: RichTextAtom, at: number, width: number) => {
		if (at > written) result.push(text.slice(written, at));
		result.push(part);
		written = at + width;
	};
	const keepMedia = (part: RichTextAtom, at: number) => {
		if (part.type === "image" || part.type === "video" || part.type === "audio") append(part, at, 0);
		else if (part.type === "paste") {
			for (const child of flattenRichText(part.content)) if (isRichTextAtom(child)) keepMedia(child, at);
		}
	};
	for (const [partIndex, part] of parts.entries()) {
		const partLength = visible[partIndex]!.length;
		const from = visibleOffset(offset);
		offset += partLength;
		const to = visibleOffset(offset);
		const width = to - from;
		if (isRichTextAtom(part)) {
			while (spans[index] && (spans[index]!.to < from || (width > 0 && spans[index]!.to === from))) index++;
			const span = spans[index];
			if (span && span.from <= from && to <= span.to) {
				const at = span.at + from - span.from;
				const survives = width
					? atomBoundaryPreserved(part, original, from, text, at, width)
					: !partLength && hasHiddenAtomAnchor(original, span, from);
				if (survives) append(part, at, width);
				else keepMedia(part, at);
			} else {
				// Attachments have no characters the textarea can remove. Keep them at the edit boundary.
				const previous = spans[index - 1];
				keepMedia(part, Math.max(written, previous ? previous.at + previous.to - previous.from : 0));
			}
		}
	}
	if (written < text.length) result.push(text.slice(written));
	return flattenRichText(result);
}
