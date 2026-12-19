import { expect, it } from "bun:test";
import { getBundledModels } from "@oh-my-pi/pi-catalog/models";
import { TempDir } from "@oh-my-pi/pi-utils";
import type { AgentSession } from "../src/session/agent-session";
import { StudioComposerAttachments } from "../src/studio/services/composer-attachment-service";
import { preparePromptAudio } from "../src/studio/services/prompt-audio";
import { SessionControlService, type SessionControlSession } from "../src/studio/services/session-control-service";
import { StudioSecretsService } from "../src/studio/services/secrets-service";

function wav() {
	const data = Buffer.alloc(3200);
	const header = Buffer.from(
		"524946460000000057415645666d74201000000001000100803e0000007d0000020010006461746100000000",
		"hex",
	);
	header.writeUInt32LE(data.length + 36, 4);
	header.writeUInt32LE(data.length, 40);
	return Buffer.concat([header, data]).toString("base64");
}

it("delivers imported audio with its own ordinal on prompts, steer and follow-up without putting bytes in rich text", async () => {
	using dir = TempDir.createSync("studio-audio-");
	const model = getBundledModels("stencil").find(model => model.input.includes("audio"));
	expect(model).toBeDefined();
	const seen: unknown[] = [];
	const session = {
		sessionId: "audio",
		sessionManager: { getArtifactsDir: () => dir.path() },
		model,
		isStreaming: false,
		isCompacting: false,
		queuedMessageCount: 0,
		prompt: async (_: string, input: unknown) => {
			seen.push(input);
			return true;
		},
		steer: async (_: string, _images: unknown, input: unknown) => {
			seen.push(input);
		},
		followUp: async (_: string, _images: unknown, input: unknown) => {
			seen.push(input);
		},
	} as unknown as AgentSession;
	const attachments = new StudioComposerAttachments(session);
	const control = new SessionControlService(session as SessionControlSession, {
		prepareAudio: rich => preparePromptAudio(session, rich),
	});
	const service = new StudioSecretsService(session, control);
	const data = wav();
	try {
		await attachments.import({ name: "voice.wav", uploadId: "a", data: data.slice(0, 128), final: false });
		const { uri } = await attachments.import({
			name: "voice.wav",
			uploadId: "a",
			data: data.slice(128),
			final: true,
		});
		const preview = await attachments.read(uri, 0);
		expect(preview.mimeType).toBe("audio/wav");
		expect(preview.data).toBe(data);
		const richText = ["listen ", { type: "audio", n: 1, link: uri }] as const;
		for (const mode of ["prompt", "steer", "followUp"] as const) {
			await service.execute({
				kind: "richText.submit",
				sessionId: "audio",
				mode,
				text: "listen $$AUD1$$",
				richText,
			});
			const result = seen.at(-1) as { richText: unknown };
			expect(result).toMatchObject({
				audios: [{ type: "audio", mimeType: "audio/wav", sourcePath: uri, data }],
				richText: ["listen ", { type: "audio", n: 1, link: uri }],
			});
			expect(JSON.stringify(result.richText)).not.toContain(data);
		}
		expect(seen.length).toBe(3);
		await expect(
			preparePromptAudio(
				{ sessionId: session.sessionId, sessionManager: session.sessionManager, model: undefined },
				richText,
			),
		).rejects.toMatchObject({
			code: "COMMAND_BLOCKED",
		});
	} finally {
		await attachments.dispose();
	}
});
