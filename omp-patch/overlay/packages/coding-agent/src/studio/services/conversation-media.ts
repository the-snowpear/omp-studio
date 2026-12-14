import { projectWorkTape, workTapeResultDetails, type WorkTapeDetails } from "../generated/contracts/work-tape";
import { parseImageMetadata } from "@oh-my-pi/pi-utils";
import {
	CONVERSATION_LIMITS,
	type ConversationToolImage,
	type JsonValue,
	type ContentOmission,
} from "../conversation-protocol";
import { publicJsonProjection, sanitizeJsonValue, utf8ByteLength } from "./conversation-sanitizer";

const MEDIA_BUDGET = 192 * 1024;
const MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Preserve bounded native image blocks for both live and persisted projections. */
export function projectToolMedia(
	content: unknown,
	rawDetails: unknown,
	partial = false,
): {
	data?: JsonValue;
	omission?: ContentOmission;
	images?: ConversationToolImage[];
	workTape?: WorkTapeDetails;
	truncated: boolean;
} {
	const media: JsonValue[] = [];
	const images: ConversationToolImage[] = [];
	let bytes = 0;
	let omitted = 0;
	if (Array.isArray(content))
		for (const block of content) {
			if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "image") continue;
			const reference = (
				block as { computerFrame?: { frameId?: unknown; sessionId?: unknown; toolCallId?: unknown } }
			).computerFrame;
			if (
				reference &&
				typeof reference.frameId === "string" &&
				typeof reference.sessionId === "string" &&
				media.length < 50
			) {
				media.push({
					type: "image",
					mimeType: "image/png",
					computerFrame: {
						frameId: reference.frameId,
						sessionId: reference.sessionId,
						...(typeof reference.toolCallId === "string" ? { toolCallId: reference.toolCallId } : {}),
					},
				});
				continue;
			}
			const { mimeType, data } = block as { mimeType?: unknown; data?: unknown };
			if (
				typeof mimeType !== "string" ||
				!MIME_TYPES.has(mimeType) ||
				typeof data !== "string" ||
				data.length === 0 ||
				data.length > MEDIA_BUDGET ||
				data.length % 4 !== 0 ||
				!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)
			) {
				omitted++;
				continue;
			}
			const sizeInfo = parseImageMetadata(Buffer.from(data, "base64"));
			const image = {
				type: "image" as const,
				mimeType,
				data,
				...(sizeInfo ? { width: sizeInfo.width, height: sizeInfo.height } : {}),
			};
			const size = utf8ByteLength(JSON.stringify(image));
			if (media.length >= 8 || bytes + size > MEDIA_BUDGET) {
				omitted++;
				continue;
			}
			media.push(image);
			images.push(image);
			bytes += size;
		}
	const tape = projectWorkTape(rawDetails);
	const workTape = Object.keys(tape).length ? tape : undefined;
	rawDetails = workTapeResultDetails(rawDetails, tape);
	const details: ReturnType<typeof publicJsonProjection> = partial
		? sanitizeJsonValue(rawDetails, { maxBytes: CONVERSATION_LIMITS.JSON_VALUE_MAX_BYTES - bytes - 1024 })
		: publicJsonProjection(rawDetails);
	if (media.length === 0 && omitted === 0)
		return {
			...(details.value === undefined ? {} : { data: details.value }),
			...(details.omission && { omission: details.omission }),
			...(workTape ? { workTape } : {}),
			truncated: rawDetails !== undefined && details.truncated,
		};
	const source = details.value;
	const data: Record<string, JsonValue> =
		source && typeof source === "object" && !Array.isArray(source)
			? Object.fromEntries(Object.entries(source as Record<string, JsonValue>))
			: source === undefined
				? {}
				: { details: source };
	data.media = media;
	if (omitted > 0) data.mediaOmitted = omitted;
	return {
		data,
		...(details.omission
			? { omission: details.omission }
			: omitted
				? { omission: { state: "unavailable" as const, reason: "binary_image" as const } }
				: {}),
		...(workTape ? { workTape } : {}),
		...(images.length ? { images } : {}),
		truncated: omitted > 0 || (rawDetails !== undefined && details.truncated),
	};
}
