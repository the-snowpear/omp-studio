import type { AudioContent } from "@oh-my-pi/pi-ai";
import type { RichTextPart } from "@oh-my-pi/pi-wire";
import type { AgentSession } from "../../session/agent-session";
import { prepareAudioContent } from "../../utils/audio";
import { runtimeText } from "../locale";
import { MAX_ATTACHMENT_BYTES, resolveImportedMedia } from "./composer-attachment-service";
import { SessionControlError } from "./session-control-service";

/** Audio has a separate ordinal from images. Only explicitly imported session assets carry bytes. */
export async function preparePromptAudio(
	session: Pick<AgentSession, "sessionId" | "sessionManager" | "model">,
	parts: readonly RichTextPart[],
) {
	if (!session.model?.input.includes("audio")) {
		throw new SessionControlError(
			"COMMAND_BLOCKED",
			runtimeText(
				"当前模型不支持音频输入，请切换模型或移除音频。",
				"Choose a model with audio input or remove the audio attachment.",
			),
		);
	}
	const richText: RichTextPart[] = [];
	const audios: AudioContent[] = [];
	let bytes = 0;
	for (const part of parts) {
		if (typeof part === "string" || part.type !== "audio") {
			richText.push(part);
			continue;
		}
		const link = part.link;
		const { path, size } = await resolveImportedMedia(session, link, true);
		bytes += size;
		if (bytes > MAX_ATTACHMENT_BYTES)
			throw new SessionControlError(
				"INVALID_ARGUMENT",
				runtimeText(
					"每条消息的音频总量不能超过 64 MiB。",
					"Audio attachments must total 64 MiB or less per message.",
				),
			);
		const { audio, waveform } = await prepareAudioContent(path, { sourcePath: link });
		audios.push(audio);
		richText.push({
			type: "audio",
			n: audios.length,
			link,
			...(waveform && { waveform }),
			...(audio.durationSeconds !== undefined && { duration: audio.durationSeconds }),
		});
	}
	return { richText, audios };
}
