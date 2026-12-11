import type { ConversationCompactionItem } from "../conversation-protocol";

export function compactionMetadata(
	method: unknown,
	cold?: boolean,
): Pick<ConversationCompactionItem, "method" | "nativeMethod" | "cold"> {
	const marker = cold === undefined ? {} : { cold };
	if (method === "spotlight" || method === "shake" || method === "handoff" || method === "idle")
		return { ...marker, method };
	return typeof method === "string" && method ? { ...marker, method: "normal", nativeMethod: method } : marker;
}
