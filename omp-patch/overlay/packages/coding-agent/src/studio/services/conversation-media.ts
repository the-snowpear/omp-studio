import { parseImageMetadata } from "@oh-my-pi/pi-utils";
import { homedir } from "node:os";
import { projectToolMediaCore } from "../generated/contracts/transcript-projection";

export const runtimeMediaOptions = {
	homeDir: homedir(),
	dimensions(data: Uint8Array) {
		const metadata = parseImageMetadata(data);
		return metadata?.width && metadata.height ? { width: metadata.width, height: metadata.height } : undefined;
	},
};

/** Plain projection shared with history and cold archives. */
export function projectToolMedia(content: unknown, details: unknown, partial = false, toolName?: string) {
	return projectToolMediaCore(content, details, { ...runtimeMediaOptions, toolName, partial });
}
