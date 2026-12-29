import { runtimeText } from "./locale";
import {
	isModelServicesQueryKind,
	MODEL_SERVICES_COMMAND_KINDS,
	type ModelAvailableOperation,
	type ModelServicesOperation,
} from "./generated/contracts/model-services";
export * from "./generated/contracts/model-services";

export function isModelServicesKind(kind: string): kind is ModelServicesOperation["kind"] {
	return isModelServicesQueryKind(kind) || (MODEL_SERVICES_COMMAND_KINDS as readonly string[]).includes(kind);
}

function modelInputError(message: string): never {
	throw Object.assign(new Error(message), { code: "INVALID_ARGUMENT" });
}
function modelInputText(value: unknown, max = 512): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= max && !value.includes("\0");
}
export type ModelDoseOperation = Extract<ModelServicesOperation, { kind: `models.doses.${string}` }>;
export type ModelInstructionOperation = Extract<ModelServicesOperation, { kind: `models.instructions.${string}` }>;

export function validateModelDoseOperation(operation: ModelDoseOperation): void {
	if (!modelInputText(operation.sessionId)) modelInputError(runtimeText("需要指定会话", "A session is required"));
	if (operation.kind === "models.doses.set" && operation.recipe !== null && !modelInputText(operation.recipe, 8192))
		modelInputError(runtimeText("请输入有效的剂量配方。", "Enter a valid dose recipe."));
}

export function validateModelInstructionOperation(operation: ModelInstructionOperation): void {
	if (!modelInputText(operation.sessionId)) modelInputError(runtimeText("需要指定会话", "A session is required"));
	if (operation.kind === "models.instructions.list") return;
	if (
		(operation.scope !== "user" && operation.scope !== "project") ||
		!modelInputText(operation.name, 255) ||
		!operation.name.endsWith(".md") ||
		/^[. ]|[\\/:*?"<>|\x00-\x1f]|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(operation.name)
	)
		modelInputError(
			runtimeText(
				"请指定用户或项目目录中的单个 .md 文件名。",
				"Use a single .md filename in the user or project directory.",
			),
		);
	if (
		operation.kind === "models.instructions.write" &&
		(!modelInputText(operation.content, 131072) || Buffer.byteLength(operation.content) > 128 * 1024)
	)
		modelInputError(
			runtimeText(
				"模型指令必须是非空文本，且不超过 128 KiB。",
				"Model instructions must be nonempty text up to 128 KiB.",
			),
		);
}

export function validateModelAuthAttemptId(attemptId: unknown): void {
	if (!modelInputText(attemptId, 128)) modelInputError("Invalid native sign-in attempt identifier");
}
/** Called only by the executing Runtime model service. */
export function validateModelAvailableOperation(
	operation: ModelAvailableOperation | Extract<ModelServicesOperation, { kind: "models.available.refresh" }>,
): void {
	if (!modelInputText(operation?.sessionId))
		modelInputError(runtimeText("需要指定模型所属会话", "A model session is required"));
	if (operation.kind === "models.available.refresh") return;
	if (operation.kind === "models.available.release") {
		if (!modelInputText(operation.snapshotId, 256)) modelInputError("A model snapshot is required");
		return;
	}
	if (operation.kind !== "models.available.read") modelInputError("Unknown model snapshot operation");
	if (
		operation.revalidate !== undefined &&
		(typeof operation.revalidate !== "boolean" || operation.cursor !== undefined)
	)
		modelInputError(
			runtimeText("只能在首次读取时请求刷新模型", "Only the first page can request model revalidation"),
		);
	if (operation.cursor !== undefined && !modelInputText(operation.cursor, 256))
		modelInputError("Invalid model snapshot cursor");
	if (
		operation.limit !== undefined &&
		(!Number.isSafeInteger(operation.limit) || operation.limit < (operation.cursor ? 0 : 1) || operation.limit > 200)
	)
		modelInputError("Model page size must be between 1 and 200");
	if (
		operation.providers !== undefined &&
		(!Array.isArray(operation.providers) ||
			operation.providers.length > 128 ||
			operation.providers.some(provider => !modelInputText(provider, 256)))
	)
		modelInputError("Invalid model provider selection");
	if (
		operation.cursor !== undefined &&
		(operation.providers !== undefined || (operation.limit !== undefined && operation.limit !== 0))
	)
		modelInputError("Continue a model snapshot with its cursor only");
}
/** Restoring a paused provider is an explicit global operator action, never a project override. */
export function validateModelAuthUnpauseOperation(
	operation: Extract<ModelServicesOperation, { kind: "models.auth.unpause" }>,
): void {
	if (
		!modelInputText(operation?.sessionId) ||
		!modelInputText(operation.providerId, 256) ||
		operation.scope !== "global" ||
		operation.confirmed !== true
	)
		modelInputError("Restoring a paused provider requires explicit global confirmation");
}
