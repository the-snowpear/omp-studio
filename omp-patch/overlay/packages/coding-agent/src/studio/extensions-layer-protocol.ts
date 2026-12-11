import { runtimeText } from "./locale";
import type { ExtensionLayerOperation } from "./generated/contracts/extensions-layer";

export function checkExtensionLayerInput(value: unknown): asserts value is ExtensionLayerOperation {
	const op = value as Partial<Extract<ExtensionLayerOperation, { kind: "extensions.layers.set" }>>;
	if (op.sessionId !== undefined && (typeof op.sessionId !== "string" || !op.sessionId))
		throw new Error(runtimeText("会话 ID 无效。", "Invalid session ID."));
	if (op.scope !== undefined && op.scope !== "global" && op.scope !== "project")
		throw new Error(runtimeText("扩展配置层无效。", "Invalid extension scope."));
	if (
		op.kind === "extensions.layers.set" &&
		(!op.scope || typeof op.id !== "string" || !op.id.trim() || op.id.length > 512 || typeof op.enabled !== "boolean")
	) {
		throw new Error(runtimeText("扩展配置更新无效。", "Invalid extension layer update."));
	}
}
