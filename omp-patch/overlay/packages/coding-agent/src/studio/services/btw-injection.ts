import type { ImageContent } from "@oh-my-pi/pi-ai";
import type { AgentSession } from "../../session/agent-session";
import { BTW_INJECT_MESSAGE_TYPE } from "../../session/messages";
import { StudioBtwError } from "./btw-service";

export interface AsideQuestion {
	question: string;
	images?: ImageContent[];
}

/** Admission is final. A provider failure after it must never trigger duplicate steering. */
async function admit(
	session: AgentSession,
	sessionId: string,
	submit: (admitted: () => void) => Promise<boolean>,
	signal?: AbortSignal,
) {
	if (session.hasPendingDeferredExtensions) await session.loadDeferredExtensions();
	signal?.throwIfAborted();
	if (session.sessionManager.getSessionId() !== sessionId)
		throw new StudioBtwError("INTERACTION_STALE", "The main session changed before injection");
	const admission = Promise.withResolvers<void>();
	void submit(admission.resolve).then(
		() => admission.reject(new StudioBtwError("COMMAND_BLOCKED", "The main session did not admit the message")),
		admission.reject,
	);
	await admission.promise;
}

export function sendStudioBtwInjection(
	session: AgentSession,
	text: string,
	sessionId: string,
	images?: ImageContent[],
	signal?: AbortSignal,
) {
	return admit(
		session,
		sessionId,
		onPromptAdmitted =>
			session.promptCustomMessage(
				{
					customType: BTW_INJECT_MESSAGE_TYPE,
					content: images?.length ? [{ type: "text", text }, ...images] : text,
					display: true,
					attribution: "user",
				},
				{ queueChipText: text, streamingBehavior: "steer", throwOnDrop: true, onPromptAdmitted },
			),
		signal,
	);
}

/** Native follow-ups preserve ordering even if a new run begins as a side question is handed back. */
export async function returnAsideQuestions(
	session: AgentSession,
	sessionId: string,
	pending: AsideQuestion[],
	stopped: boolean,
) {
	const [first, ...rest] = pending;
	if (!first || session.sessionId !== sessionId) return;
	if (!stopped) {
		try {
			await admit(session, sessionId, onPromptAdmitted =>
				session.prompt(first.question, {
					images: first.images,
					expandPromptTemplates: false,
					runCommands: false,
					streamingBehavior: "followUp",
					throwOnDrop: true,
					onPromptAdmitted,
					followUps: rest.map(({ question, images }) => ({ text: question, richText: [question], images })),
				}),
			);
			return "sent" as const;
		} catch {
			// A failed admission leaves the original inputs available for explicit recovery.
		}
	}
	if (session.sessionId !== sessionId) return;
	for (const item of pending) session.holdStudioInput(item.question, item.images);
	return "held" as const;
}
