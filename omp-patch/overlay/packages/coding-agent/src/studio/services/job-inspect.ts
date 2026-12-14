import { projectWorkTape } from "../generated/contracts/work-tape";
import type { AgentSession } from "../../session/agent-session";
import { refreshWorkerJobStreams } from "../../thread/services/async-jobs";
import type { JobInspection } from "../runtime-features-protocol";
import { shortenHomePath } from "./conversation-sanitizer";
import { SessionControlError } from "./session-control-service";
import { projectJobActions } from "./job-actions";
import { taskJobProgress } from "./job-service";
import { cleanJobText, liveJobStream, outputTail, shellOutput } from "./job-output";
import type { StudioOperatorStateSnapshot } from "../bridge-protocol";
import { runtimeText } from "../locale";
export * from "./job-output";

const MAX_COMMAND_CHARS = 8 * 1024;
const MAX_PIDS = 64;

/** `jobs.inspect`: upstream `AgentSession.inspectAsyncJob`, projected to the Studio contract. */
export async function inspectStudioJob(
	session: AgentSession,
	jobId: string,
	streamId?: string,
): Promise<JobInspection> {
	let inspection = session.inspectAsyncJob(jobId);
	if (inspection === undefined) {
		throw new SessionControlError("INVALID_ARGUMENT", `Job "${jobId}" is not in this session's job tree`);
	}
	const job = session.asyncJobManager?.getJob(jobId);
	const ownerSessionId = session.sessionId;
	// Read the same sanitized journal as proc://, then recheck the session and generation in refresh.
	const primary = job && (!streamId || streamId === "out") ? await shellOutput(job, 128, true) : undefined;
	const refresh = async (selected?: string) => {
		if (!job) return;
		await refreshWorkerJobStreams(job, selected);
		const updated = session.inspectAsyncJob(jobId);
		if (
			!updated ||
			session.sessionId !== ownerSessionId ||
			session.asyncJobManager?.getJob(jobId)?.generation !== job.generation
		)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("作业已变更，请刷新后重试。", "The job changed. Refresh and try again."),
			);
		inspection = updated;
	};
	if (job) {
		await refresh(streamId === "out" ? undefined : streamId);
	}
	if (job) session.asyncJobManager?.widgets?.requestCaption(job);
	const caption = job && session.asyncJobManager?.widgets?.caption(job);
	const stdout = primary?.text ?? inspection.output;
	const selectedId =
		streamId ?? liveJobStream(stdout, primary?.modified ?? inspection.outputModified, inspection.streams)?.id;
	if (!streamId && selectedId) await refresh(selectedId);
	const stream = inspection.streams?.find(row => row.id === selectedId);
	if (streamId && streamId !== "out" && !stream)
		throw new SessionControlError("INVALID_ARGUMENT", "This output stream is no longer available");
	const rawOutput = stream ? stream.tail() : stdout;
	const output = rawOutput === undefined ? "" : outputTail(cleanJobText(shortenHomePath(rawOutput)));
	const command = inspection.command === undefined ? "" : cleanJobText(inspection.command).slice(0, MAX_COMMAND_CHARS);
	const actions = job ? projectJobActions(job, true) : undefined;
	const taskSteps = job ? taskJobProgress(job).taskSteps : undefined;
	return {
		...projectWorkTape(job?.latestDetails),
		jobId,
		waitingForInput: job?.status === "running" && job.latestDetails?.pty?.waiting === true,
		...(job?.latestDetails?.pty
			? {
					inputDetection: job.latestDetails.pty.waiting === null ? ("unknown" as const) : ("known" as const),
					canInput: job.status === "running" && job.latestDetails.pty.canInput && job.process?.input !== undefined,
					inputGeneration: job.startTime,
				}
			: {}),
		...(inspection.streams?.length
			? {
					streams: inspection.streams.map(({ id, kind, producer, consumer, bytes, open, modified }) => ({
						id,
						kind,
						producer,
						consumer,
						bytes,
						open,
						modified,
					})),
				}
			: {}),
		...(stream ? { selectedStreamId: stream.id, binary: rawOutput === undefined } : {}),
		...(streamId === "out" ? { selectedStreamId: "out" } : {}),
		...(job?.intent ? { purpose: cleanJobText(job.intent) } : {}),
		...(caption ? { caption: cleanJobText(caption) } : {}),
		...(command ? { command } : {}),
		...(inspection.cwd ? { cwd: shortenHomePath(inspection.cwd) } : {}),
		pids: inspection.pids.filter(pid => Number.isSafeInteger(pid) && pid > 0).slice(0, MAX_PIDS),
		...(typeof inspection.exitCode === "number" && Number.isFinite(inspection.exitCode)
			? { exitCode: inspection.exitCode }
			: {}),
		...(output ? { output } : {}),
		...(inspection.artifactId ? { artifactId: inspection.artifactId } : {}),
		...(inspection.widget ? { widget: inspection.widget } : {}),
		...(actions ? { actions } : {}),
		...(taskSteps ? { taskSteps } : {}),
	};
}

/** Durable job metadata crosses native worker RPC; no thread-local console registry is required. */
export function readStudioPtyInputWaits(
	session: AgentSession,
): NonNullable<StudioOperatorStateSnapshot["ptyInputWaits"]> {
	const waits: NonNullable<StudioOperatorStateSnapshot["ptyInputWaits"]> = [];
	for (const job of session.asyncJobManager?.getRunningJobs() ?? []) {
		const pty = job.latestDetails?.pty;
		if (pty?.waiting === true && session.inspectAsyncJob(job.id))
			waits.push({
				sessionId: session.sessionId,
				sourceSessionId: pty.sessionId,
				...(job.ownerId === undefined ? {} : { ownerAgentId: job.ownerId }),
				jobId: job.id,
				jobGeneration: job.startTime,
				toolCallId: pty.toolCallId,
				command: pty.command,
				...(pty.pid === undefined ? {} : { pid: pty.pid }),
				waiting: true,
				notify: pty.notify,
			});
	}
	return waits;
}

export async function inputStudioJob(
	session: AgentSession,
	jobId: string,
	expectedGeneration: number,
	data: string,
): Promise<{ sent: true }> {
	const inspection = session.inspectAsyncJob(jobId);
	const job = session.asyncJobManager?.getJob(jobId);
	if (
		!inspection ||
		!job ||
		job.startTime !== expectedGeneration ||
		job.status !== "running" ||
		!job.latestDetails?.pty?.canInput ||
		!job.process?.input
	)
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText(
				"PTY 已结束或所属作业已改变，请刷新后重试",
				"The PTY ended or its job changed; refresh before sending input",
			),
		);
	await job.process.input(data);
	return { sent: true };
}
