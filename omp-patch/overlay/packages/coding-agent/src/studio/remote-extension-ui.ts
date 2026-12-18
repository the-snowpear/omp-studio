import { nativeFormAnswer } from "./services/form-presentation";
import * as crypto from "node:crypto";
import type { ImageContent } from "@oh-my-pi/pi-ai";
import type { ToolCallContext } from "@oh-my-pi/pi-agent-core";
import type { ApprovalUI } from "../tools/approval";
import { parseHtmlForm } from "../tools/html-form/parse";
import { presentHtmlForm } from "./services/form-presentation";
import { validateAskAnswerPayload } from "./ask-attachments-protocol";
import { runtimeText } from "./locale";
import type {
	AutocompleteProviderFactory,
	ExtensionAskDialogQuestion,
	ExtensionAskDialogResult,
	ExtensionAskDialogResultItem,
	ExtensionApprovalAnswer,
	ExtensionApprovalPrompt,
	ExtensionCustomFactory,
	ExtensionCustomOptions,
	ExtensionFormDialogOptions,
	ExtensionFormDialogResult,
	ExtensionFormDismissal,
	ExtensionTheme,
	ExtensionUIContext,
	ExtensionUIDialogOptions,
	ExtensionUISelectItem,
	ExtensionUiFactory,
	ExtensionWidgetContent,
	ExtensionWidgetOptions,
	TerminalInputHandler,
} from "../extensibility/extensions/types";
import { getExtensionUISelectOptionLabel } from "../extensibility/extensions/types";
import { builtinThemes } from "@oh-my-pi/pi-tui/theme/loader";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import type { ThemeJson } from "@oh-my-pi/pi-tui/theme/schema";
import { createTheme } from "@oh-my-pi/pi-tui/theme/theme";
import { extensionTheme } from "../ui/extensions/render-output";
import type { ToolUiFactory } from "../tools/context";
import { ignoreSettle } from "../thread/services/support";
import { StudioInteractionError, type StudioInteractionGateway } from "./services/interaction-port";

/**
 * Option identity used by the Studio Remote UI for the Ask "Other (type
 * your own)" entry; the Renderer maps it back to the custom-input editor.
 */
export const REMOTE_CUSTOM_INPUT_ID = "custom-input";
const OPTION_ID_PREFIX = "option:";

function toolCallCommandId(toolCall: ToolCallContext | undefined, sessionId?: string): string {
	const prefix = `studio-tool:${sessionId ? `${sessionId}:` : ""}`;
	if (toolCall === undefined) return `${prefix}${crypto.randomUUID()}`;
	const current = toolCall.toolCalls[toolCall.index];
	return `${prefix}${current?.id ?? crypto.randomUUID()}`;
}

export type StudioUiGateway = Pick<
	StudioInteractionGateway,
	| "select"
	| "ask"
	| "form"
	| "declinableFormDialog"
	| "confirm"
	| "input"
	| "approve"
	| "editor"
	| "cancelCommand"
	| "notify"
> &
	Partial<Pick<StudioInteractionGateway, "searchSelect">> & { readonly generation?: number };

function isOtherOption(option: ExtensionUISelectItem): boolean {
	return typeof option === "string" ? option === "Other (type your own)" : option.label === "Other (type your own)";
}

function mapSelectValue(value: string | string[] | undefined, options: ExtensionUISelectItem[]): string | undefined {
	if (value === undefined) return undefined;
	const ids = typeof value === "string" ? [value] : value;
	if (ids.length === 0) return undefined;
	if (ids.length > 1) {
		throw new StudioInteractionError(
			"INVALID_ARGUMENT",
			"Select interaction returned multiple values for a single-choice prompt",
		);
	}
	const id = ids[0]!;
	if (id === REMOTE_CUSTOM_INPUT_ID) return "Other (type your own)";
	if (id.startsWith(OPTION_ID_PREFIX)) {
		const index = Number(id.slice(OPTION_ID_PREFIX.length));
		if (Number.isSafeInteger(index) && index >= 0 && index < options.length) {
			return getExtensionUISelectOptionLabel(options[index]!);
		}
		// An out-of-range option reference is a protocol fault, not an answer;
		// echoing it back as free text would surface "option:99" to the tool.
		throw new StudioInteractionError("INVALID_ARGUMENT", "Select interaction returned an unknown option id");
	}
	// Studio Ask card submits the typed custom answer as plain text.
	if (id.trim().length > 0) return id;
	throw new StudioInteractionError("INVALID_ARGUMENT", "Select interaction returned an unknown option id");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function mapAskDialogValue(
	value: unknown,
	questions: ExtensionAskDialogQuestion[],
	acceptImages = false,
): ExtensionAskDialogResult {
	validateAskAnswerPayload(value);
	if (!acceptImages && value.results.some(row => row.customInputImages?.length || row.noteImages?.length))
		throw new StudioInteractionError("INVALID_ARGUMENT", "This interaction does not accept images");
	if (!isRecord(value) || !Array.isArray(value.results) || value.results.length !== questions.length) {
		throw new StudioInteractionError(
			"INVALID_ARGUMENT",
			"Ask interaction returned a result count that does not match the requested questions",
		);
	}
	const mapped: ExtensionAskDialogResultItem[] = [];
	for (let index = 0; index < questions.length; index++) {
		const question = questions[index]!;
		const raw = value.results[index];
		if (!isRecord(raw) || raw.id !== question.id) {
			throw new StudioInteractionError(
				"INVALID_ARGUMENT",
				"Ask interaction returned results that do not match the requested question order",
			);
		}
		if (!Array.isArray(raw.selectedOptions) || raw.selectedOptions.some(entry => typeof entry !== "string")) {
			throw new StudioInteractionError("INVALID_ARGUMENT", "Ask interaction returned invalid selected options");
		}
		const labels = question.options.map(option => option.label);
		for (const selected of raw.selectedOptions) {
			if (!labels.includes(selected)) {
				throw new StudioInteractionError("INVALID_ARGUMENT", "Ask interaction returned an unknown option");
			}
		}
		const customInput = raw.customInput;
		if (customInput !== undefined && (typeof customInput !== "string" || customInput.trim().length === 0)) {
			throw new StudioInteractionError("INVALID_ARGUMENT", "Ask interaction returned an invalid custom input");
		}
		if (
			raw.noteOption !== undefined &&
			(customInput !== undefined || !raw.selectedOptions.includes(raw.noteOption))
		) {
			throw new StudioInteractionError("INVALID_ARGUMENT", "The note must belong to a selected option");
		}
		mapped.push({
			id: question.id,
			question: question.question,
			options: labels,
			multi: question.multi === true,
			selectedOptions: raw.selectedOptions as string[],
			...(typeof customInput === "string" ? { customInput } : {}),
			...(typeof raw.note === "string" ? { note: raw.note } : {}),
			...(typeof raw.noteOption === "string" ? { noteOption: raw.noteOption } : {}),
			...(raw.customInputImages ? { customInputImages: raw.customInputImages as ImageContent[] } : {}),
			...(raw.noteImages ? { noteImages: raw.noteImages as ImageContent[] } : {}),
		});
	}
	return { kind: "submit", results: mapped };
}

/**
 * Remote Extension UI adapter for the Studio headless Runtime. Every
 * blocking dialog (select / confirm / input / editor / askDialog) becomes a
 * Remote interaction card on the Bridge. Non-blocking UI capabilities
 * (notify, status, widgets, custom components, terminal input, theme/title
 * manipulation) are safe no-ops or explicit "not supported" failures — they
 * never touch the Bridge.
 */
export class StudioRemoteExtensionUiContext implements ExtensionUIContext, ApprovalUI {
	readonly ptyMode = "headless" as const;
	// Stock React rendering keeps the original transcript; TUI component redraws have no effect.
	rerenderMessage(_timestamp: number): void {}
	refreshTranscript(_ids: readonly string[]): void {}
	getLinkClicksAvailable(): boolean {
		return true;
	}
	#fallbackTheme: ExtensionTheme | undefined;
	readonly #gatewayGeneration: number | undefined;
	readonly searchSelect?: ExtensionUIContext["searchSelect"];

	constructor(
		private readonly gateway: StudioUiGateway,
		private readonly commandId: string,
		private readonly toolCallId?: string,
	) {
		this.#gatewayGeneration = gateway.generation;
		// Worker proxies keep the native select/input fallback. Only a local gateway can own a live source.
		if (gateway.searchSelect)
			this.searchSelect = (title, source, options) =>
				this.#runWithCancel(() => gateway.searchSelect!(this.commandId, title, source), options);
	}

	#assertCurrent(): void {
		if (this.#gatewayGeneration !== undefined && this.gateway.generation !== this.#gatewayGeneration) {
			throw new StudioInteractionError("INTERACTION_STALE", "The dialog's Runtime generation changed");
		}
	}

	async select(
		title: string,
		options: ExtensionUISelectItem[],
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		const remoteOptions = options.map((option, index) => ({
			id: isOtherOption(option) ? REMOTE_CUSTOM_INPUT_ID : `${OPTION_ID_PREFIX}${index}`,
			label: getExtensionUISelectOptionLabel(option),
			...(typeof option === "object" && option.icon && { icon: option.icon }),
			...(typeof option === "object" && option.description !== undefined ? { description: option.description } : {}),
		}));
		const value = await this.#runWithCancel(
			() =>
				this.gateway.select({
					commandId: this.commandId,
					title,
					options: remoteOptions,
					...(dialogOptions?.initialIndex === undefined ? {} : { initialIndex: dialogOptions.initialIndex }),
					...(dialogOptions?.selectionMarker === undefined
						? {}
						: { selectionMarker: dialogOptions.selectionMarker }),
					...(dialogOptions?.checkedIndices === undefined ? {} : { checkedIndices: dialogOptions.checkedIndices }),
					...(dialogOptions?.markableCount === undefined ? {} : { markableCount: dialogOptions.markableCount }),
				}),
			dialogOptions,
		);
		return mapSelectValue(value, options);
	}

	askDialog = async (
		questions: ExtensionAskDialogQuestion[],
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<ExtensionAskDialogResult | undefined> => {
		const remoteQuestions = questions.map(question => ({
			id: question.id,
			question: question.question,
			...(question.header?.trim() ? { header: question.header.trim() } : {}),
			options: question.options.map((option, index) => ({
				id: `${OPTION_ID_PREFIX}${index}`,
				label: option.label,
				...(option.description !== undefined ? { description: option.description } : {}),
				...(option.preview !== undefined ? { preview: option.preview } : {}),
			})),
			...(question.multi !== undefined ? { multiple: question.multi } : {}),
			...(question.recommended !== undefined ? { recommended: question.recommended } : {}),
		}));
		const value = await this.#runWithCancel(
			() =>
				this.gateway.ask({
					commandId: this.commandId,
					title: runtimeText("Agent 提问", "Agent Question"),
					questions: remoteQuestions,
					acceptImages: dialogOptions?.acceptImages === true,
				}),
			dialogOptions,
		);
		if (value === undefined) return undefined;
		return mapAskDialogValue(value, questions, dialogOptions?.acceptImages === true);
	};

	formDialog = async (
		html: string,
		dialogOptions?: ExtensionFormDialogOptions,
	): Promise<ExtensionFormDialogResult | undefined> => {
		this.#assertCurrent();
		dialogOptions?.signal?.throwIfAborted();
		const form = dialogOptions?.parsedForm ?? parseHtmlForm(html);
		const presentation = await presentHtmlForm(form, {
			cwd: dialogOptions?.cwd ?? process.cwd(),
			acceptImages: dialogOptions?.acceptImages === true,
			...(dialogOptions?.signal === undefined ? {} : { signal: dialogOptions.signal }),
		});
		dialogOptions?.signal?.throwIfAborted();
		// No Runtime deadline: the stable Renderer form session resets the native inactivity timer on input.
		const answered = await this.#runWithCancel(
			() =>
				this.gateway.form({
					commandId: this.commandId,
					title: runtimeText("Agent 提问", "Agent Question"),
					form: presentation,
					signal: dialogOptions?.signal,
					...(dialogOptions?.timeout === undefined ? {} : { timeoutMs: dialogOptions.timeout }),
				}),
			dialogOptions,
		);
		if (answered?.timedOut) dialogOptions?.onTimeout?.();
		return answered && nativeFormAnswer(answered);
	};

	declinableFormDialog = async (
		html: string,
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<ExtensionFormDialogResult | ExtensionFormDismissal> => {
		try {
			this.#assertCurrent();
			dialogOptions?.signal?.throwIfAborted();
			const form = await presentHtmlForm(parseHtmlForm(html), {
				cwd: process.cwd(),
				acceptImages: dialogOptions?.acceptImages === true,
				signal: dialogOptions?.signal,
			});
			const answered = await this.#runWithCancel(
				() =>
					this.gateway.declinableFormDialog({
						commandId: this.commandId,
						title: runtimeText("MCP 请求信息", "MCP information request"),
						form: { ...form, declinable: true },
						declinable: true,
						signal: dialogOptions?.signal,
						...(dialogOptions?.timeout === undefined ? {} : { timeoutMs: dialogOptions.timeout }),
					}),
				dialogOptions,
			);
			if (typeof answered !== "string" && (answered.timedOut || answered.abandoned)) return "cancel";
			return typeof answered === "string" ? answered : nativeFormAnswer(answered);
		} catch (error) {
			if (dialogOptions?.signal?.aborted) return "cancel";
			throw error;
		}
	};

	async confirm(title: string, message: string, dialogOptions?: ExtensionUIDialogOptions): Promise<boolean> {
		return await this.#runWithCancel(
			() => this.gateway.confirm({ commandId: this.commandId, title, message }),
			dialogOptions,
		);
	}

	async input(
		title: string,
		placeholder?: string,
		dialogOptions?: ExtensionUIDialogOptions,
	): Promise<string | undefined> {
		return await this.#runWithCancel(
			() =>
				this.gateway.input({
					commandId: this.commandId,
					title,
					...(placeholder === undefined ? {} : { placeholder }),
					...(dialogOptions?.secret === true ? { secret: true } : {}),
				}),
			dialogOptions,
		);
	}

	async approve(
		prompt: ExtensionApprovalPrompt,
		options?: ExtensionUIDialogOptions,
	): Promise<ExtensionApprovalAnswer> {
		const [title = "Approve tool call?"] = prompt.full.split("\n", 1);
		const tool = prompt.tool;
		const nested = tool !== undefined && this.toolCallId !== undefined && tool.toolCallId !== this.toolCallId;
		const commandId = nested ? `${this.commandId}:approval:${tool.toolCallId}` : this.commandId;
		const risk = { read: "low", write: "medium", exec: "high" } as const;
		return await this.#runWithCancel(
			() =>
				this.gateway.approve({
					commandId,
					title,
					approvalType: tool?.name ?? "tool",
					details: {
						summary: prompt.full,
						compact: prompt.compact,
						...(tool && {
							toolName: tool.name,
							toolCallId: tool.toolCallId,
							...(nested ? { parentToolCallId: this.toolCallId } : {}),
							source: tool.source,
							risk: risk[tool.tier],
						}),
					},
					...(prompt.session === undefined ? {} : { session: prompt.session }),
					...(prompt.grants === undefined ? {} : { grants: prompt.grants }),
				}),
			options,
			commandId,
		);
	}

	async editor(
		title: string,
		prefill?: string,
		dialogOptions?: ExtensionUIDialogOptions,
		editorOptions?: { promptStyle?: boolean },
	): Promise<string | undefined> {
		return await this.#runWithCancel(
			() =>
				this.gateway.editor({
					commandId: this.commandId,
					title,
					...(prefill === undefined ? {} : { content: prefill }),
					...(editorOptions?.promptStyle === undefined ? {} : { promptStyle: editorOptions.promptStyle }),
				}),
			dialogOptions,
		);
	}

	notify(message: string, type?: "info" | "warning" | "error"): void {
		ignoreSettle(this.gateway.notify(message, type));
	}

	onTerminalInput(_handler: TerminalInputHandler): () => void {
		return () => {};
	}

	setStatus(_key: string, _text: string | undefined): void {
		// Non-blocking UI is a safe no-op on the Remote surface.
	}

	setWorkingMessage(_message?: string): void {
		// Non-blocking UI is a safe no-op on the Remote surface.
	}

	setWidget(_key: string, _content: ExtensionWidgetContent, _options?: ExtensionWidgetOptions): void {
		// Widgets are not supported on the Remote surface.
	}

	setFooter(_factory: ExtensionUiFactory | undefined): void {
		// Custom footer components are not supported on the Remote surface.
	}

	setHeader(_factory: ExtensionUiFactory | undefined): void {
		// Custom header components are not supported on the Remote surface.
	}

	setTitle(_title: string): void {
		// Title control is not supported on the Remote surface.
	}

	custom<T>(_factory?: ExtensionCustomFactory<T>, options?: ExtensionCustomOptions): Promise<T> {
		options?.signal?.throwIfAborted();
		throw new Error(
			runtimeText("Studio 暂不支持扩展自定义终端界面。", "Studio does not support custom terminal extension UI."),
		);
	}

	setEditorText(_text: string): void {
		// Editor injection is not supported on the Remote surface.
	}

	pasteToEditor(_text: string): void {
		// Editor injection is not supported on the Remote surface.
	}

	getEditorText(): string {
		return "";
	}

	addAutocompleteProvider(_factory: AutocompleteProviderFactory): void {
		// Autocomplete composition is not supported on the Remote surface.
	}

	get theme(): ExtensionTheme {
		// The module-level `theme` singleton is only assigned after TUI theme
		// initialization; headless Studio contexts fall back to a static
		// default so Ask helpers (e.g. the "Done selecting" label) never
		// dereference an uninitialized global.
		if (this.#fallbackTheme === undefined) {
			const firstDefault = Object.values(builtinThemes())[0];
			this.#fallbackTheme = extensionTheme(createTheme(firstDefault as ThemeJson));
		}
		return this.#fallbackTheme;
	}

	getAllThemes(): Promise<{ name: string; path: string | undefined }[]> {
		return Promise.resolve([]);
	}

	getTheme(_name: string): Promise<ExtensionTheme | undefined> {
		return Promise.resolve(undefined);
	}

	setTheme(_theme: string | Theme): Promise<{ success: boolean; error?: string }> {
		return Promise.resolve({ success: false, error: "Theme switching is not supported by the Studio remote UI" });
	}

	getToolsExpanded(): boolean {
		return false;
	}

	setToolsExpanded(_expanded: boolean): void {
		// Tool expansion is not supported on the Remote surface.
	}

	/**
	 * Abort / timeout handling: cancel the Remote interaction and surface an
	 * AbortError so the Ask fallback converges and no card is left behind.
	 */
	async #runWithCancel<T>(
		run: () => Promise<T>,
		dialogOptions?: ExtensionUIDialogOptions,
		commandId = this.commandId,
	): Promise<T> {
		this.#assertCurrent();
		const signal = dialogOptions?.signal;
		if (signal === undefined) {
			const value = await run();
			this.#assertCurrent();
			return value;
		}
		const abortOutcome = (): "aborted" | "expired" => {
			const reason = signal.reason;
			return reason instanceof DOMException && reason.name === "TimeoutError" ? "expired" : "aborted";
		};
		// No dialog was opened yet: never cancel another concurrent request.
		if (signal.aborted) throw new DOMException("Aborted", "AbortError");
		let cancelled = false;
		const onAbort = () => {
			cancelled = true;
			const outcome = abortOutcome();
			this.#cancel(commandId, outcome === "expired" ? "Interaction expired" : "Interaction aborted", outcome);
		};
		signal.addEventListener("abort", onAbort, { once: true });
		try {
			const value = await run();
			if (cancelled || signal.aborted) throw new DOMException("Aborted", "AbortError");
			this.#assertCurrent();
			return value;
		} catch (error) {
			if (cancelled) throw new DOMException("Aborted", "AbortError");
			throw error;
		} finally {
			signal.removeEventListener("abort", onAbort);
		}
	}

	#cancel(commandId: string, reason: string, outcome: "aborted" | "expired" = "aborted"): void {
		try {
			this.#assertCurrent();
			this.gateway.cancelCommand(commandId, reason, outcome);
		} catch {
			// Interaction already resolved or closed; nothing to cancel.
		}
	}
}

/**
 * Tool UI factory for the Studio headless Runtime (plan §2.4): each tool
 * call gets a Remote UI context bound to an internal `studio-tool:<id>`
 * commandId reused across that call's questions.
 */
export function createStudioRemoteUiFactory(gateway: StudioUiGateway): ToolUiFactory {
	return (toolCall, sessionId) =>
		new StudioRemoteExtensionUiContext(
			gateway,
			toolCallCommandId(toolCall, sessionId),
			toolCall?.toolCalls[toolCall.index]?.id,
		);
}
