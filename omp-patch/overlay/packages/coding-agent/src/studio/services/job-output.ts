import type { AsyncJob, AsyncJobManagerApi } from "../../async/job-manager";
import { primaryOutputSource, jobOutputSources } from "../../async/job-output";
import { utf8ByteLength } from "./conversation-sanitizer";
import type { ShellStream } from "../../tools/shell-steps";

/** Output shared by job and associated Actions-log inspectors. */
export const JOB_INSPECT_OUTPUT_TAIL_BYTES = 16 * 1024;

/** Follow the source that is writing now. The native jobs panel gives stdout 1.5 s to continue. */
export function liveJobStream(
	output: string | undefined,
	modified: number | undefined,
	streams: readonly ShellStream[] | undefined,
	now = Date.now(),
): ShellStream | undefined {
	if (modified !== undefined && now - modified < 1500) return undefined;
	let newest: ShellStream | undefined;
	for (const stream of streams ?? []) {
		if (!stream.open && (stream.bytes === 0 || output)) continue;
		if (!newest || stream.modified > newest.modified) newest = stream;
	}
	return output && (newest?.modified ?? 0) <= (modified ?? 0) ? undefined : newest;
}

/** Drop terminal escapes for display only; job state is never parsed from terminal output. */
export function cleanJobText(text: string): string {
	// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping control characters is the point
	return Bun.stripANSI(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

/** Last maxBytes UTF-8 bytes, cut at a nearby line start when possible. */
export function outputTail(text: string, maxBytes = JOB_INSPECT_OUTPUT_TAIL_BYTES): string {
	if (utf8ByteLength(text) <= maxBytes) return text;
	const bytes = new TextEncoder().encode(text);
	let start = bytes.byteLength - maxBytes;
	while (start < bytes.byteLength && ((bytes[start] ?? 0) & 0b1100_0000) === 0b1000_0000) start += 1;
	const tail = new TextDecoder().decode(bytes.subarray(start));
	const newline = tail.indexOf("\n");
	return newline >= 0 && newline < 512 ? tail.slice(newline + 1) : tail;
}

/** Commands ending in & publish to the proc journal, not to job.progressText. */
export async function shellOutput(job: AsyncJob, max: number, stdoutOnly = false) {
	if (job.origin !== "shellChild" || !job.outputs) return;
	const sources = await jobOutputSources(job);
	const source = stdoutOnly ? sources.find(row => row.id === 0) : primaryOutputSource(sources, () => 0);
	if (!source || source.binary || !source.lines) return;
	const page = await source.readLines(source.firstKeptLine, max, { newest: true });
	if (page?.lines.length && !page.binary) return { text: page.lines.join("\n"), modified: source.modified };
}

const lastLines = new WeakMap<AsyncJob, string>();

export function shellLatestLine(job: AsyncJob): string | undefined {
	return lastLines.get(job);
}

type DeliveredTail = { uri: string; endTime: number; text: string };
const delivered = new WeakMap<AsyncJobManagerApi, Map<string, DeliveredTail>>();

/** Only a tail already delivered to this owner survives expiry. A clear, replacement or owner change invalidates it. */
export function expiredJobTail(manager: AsyncJobManagerApi, ownerId: string | undefined, jobId: string) {
	const tail = delivered.get(manager)?.get(jobId);
	if (!tail || manager.getJob(jobId)) return;
	const row = manager.getEvictedJob(jobId, { ownerId });
	if (row?.reason === "expired" && row.delivered && row.endTime === tail.endTime) return tail;
}

/** One timer per active manager, only while a native shell child has an output journal. */
export function watchShellOutput(manager: AsyncJobManagerApi, changed: () => void): () => void {
	const recent = new Map<string, DeliveredTail>();
	delivered.set(manager, recent);
	const remember = () => {
		for (const job of manager.getRecentJobs(32).reverse()) {
			const tail = job.resultTail;
			if (!tail || job.origin !== "shellChild" || job.endTime === undefined || !tail.lines.length) continue;
			if (recent.get(job.id)?.endTime === job.endTime) continue;
			recent.delete(job.id);
			recent.set(job.id, {
				uri: tail.uri,
				endTime: job.endTime,
				text: outputTail(cleanJobText(tail.lines.join("\n"))),
			});
			if (recent.size > 32) recent.delete(recent.keys().next().value!);
		}
	};
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const active = () => manager.getRunningJobs().filter(job => job.origin === "shellChild" && job.outputs);
	const schedule = () => {
		if (!stopped && !timer && active().length) timer = setTimeout(refresh, 1000);
	};
	const refresh = async () => {
		let dirty = false;
		await Promise.all(
			active().map(async job => {
				// Worker disposal can race with an observation. A lost read must not clear a good line.
				const output = await shellOutput(job, 2).catch(() => undefined);
				if (stopped || !output || manager.getJob(job.id) !== job || job.status !== "running") return;
				const line = cleanJobText(output.text.slice(-4096))
					.trimEnd()
					.split(/[\r\n]/u)
					.at(-1)
					?.slice(0, 512);
				if (!line || line === lastLines.get(job)) return;
				lastLines.set(job, line);
				dirty = true;
			}),
		);
		if (dirty && !stopped) changed();
		timer = undefined;
		schedule();
	};
	const unsubscribe = manager.onJobsChanged(schedule);
	const unsubscribeSettled = manager.onJobSettled(remember);
	schedule();
	return () => {
		stopped = true;
		clearTimeout(timer);
		unsubscribe();
		unsubscribeSettled();
		delivered.delete(manager);
	};
}
