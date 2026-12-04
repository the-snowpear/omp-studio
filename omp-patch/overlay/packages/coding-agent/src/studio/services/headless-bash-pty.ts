import { PtySession } from "@oh-my-pi/pi-natives";
import {
	type BashInteractiveResult,
	type HeadlessPtyOptions,
	terminalEnv,
	watchInputWait,
} from "../../tools/bash-interactive";
import {
	resolveOutputMaxColumns,
	resolveOutputSinkArtifactMaxBytes,
	resolveOutputSinkHeadBytes,
} from "../../tools/output-meta";
import { OutputSink } from "../../tools/streaming-output";
import { StreamNewlineNormalizer } from "../../utils/stream-newlines";

/** A real PTY owned by a job, independent of custom UI, screen emulation or ANSI-derived state. */
export async function runHeadlessBashPty(options: HeadlessPtyOptions): Promise<BashInteractiveResult> {
	const session = new PtySession();
	const sink = new OutputSink({
		allocateArtifact: options.allocateArtifact,
		sanitizeOutput: options.sanitizeOutput,
		headBytes: resolveOutputSinkHeadBytes(options.settings),
		artifactMaxBytes: resolveOutputSinkArtifactMaxBytes(options.settings),
		maxColumns: resolveOutputMaxColumns(options.settings),
	});
	const newlines = new StreamNewlineNormalizer();
	let live = false;
	let pid: number | undefined;
	let inputWatch: { input(): void; stop(): void } | undefined;
	const publish = (waiting: boolean | null, notify = false) =>
		options.onState?.({ ...(pid === undefined ? {} : { pid }), waiting, notify, canInput: live });
	options.onControl?.({
		input(data) {
			if (!live) throw new Error("The PTY is no longer accepting input");
			session.write(data);
			inputWatch?.input();
		},
	});
	try {
		const result = await session.startArgv(
			{
				application: options.application,
				args: options.args,
				cwd: options.cwd,
				env: terminalEnv(options.env),
				timeoutMs: options.timeoutMs,
				signal: options.signal,
				cols: 120,
				rows: 40,
			},
			(error, chunk) => {
				if (error || !chunk) return;
				sink.push(newlines.push(chunk));
				options.onOutput?.(sink.preview());
			},
			(error, startedPid) => {
				if (error) return;
				pid = startedPid;
				live = true;
				options.onStart?.(startedPid);
				publish(null);
				inputWatch = watchInputWait(options.command, options.settings, session, { onState: publish });
			},
		);
		return { ...result, exitCode: result.exitCode, ...(await sink.dump()) };
	} finally {
		live = false;
		inputWatch?.stop();
		publish(false);
		await sink.dispose();
	}
}
