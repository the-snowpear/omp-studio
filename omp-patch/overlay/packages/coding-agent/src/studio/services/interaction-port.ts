import {
	SEARCH_SELECT_DEFAULT_DEBOUNCE_MS,
	type ExtensionUISearchSource,
} from "../../extensibility/extensions/search-select";
import type { RuntimeViewOperation } from "../generated/contracts/runtime-views";
import type { InteractionOption } from "../generated/contracts/interactions";
import { StudioInteractionSearch } from "./interaction-search";
import { StudioDomainError } from "../domain-error";
import type {
	StudioInteractionRequiredEvent,
	StudioInteractionResolvedEvent,
	StudioOperation,
	StudioPendingInteraction,
	StudioRemoteInteractionRequest,
} from "../bridge-protocol";
import type { StudioRuntimeCommandArbiter } from "../command-arbiter";
import type { CfgApproval } from "../../internal-urls/cfg-protocol";
import type {
	ExtensionApprovalAnswer,
	ExtensionApprovalGrant,
	ExtensionFormDismissal,
} from "../../extensibility/extensions/types";
import { fieldError, isArrayChoice, textValue, type HtmlFormValue } from "../../tools/html-form/data";
import { spansText, type ChoiceOption } from "../../tools/html-form/parse";
import { isRecord } from "@oh-my-pi/pi-utils";
import type { FormOptionNote, FormSubmitValue, InteractionForm, InteractionFormField } from "../form-protocol";
import { validateAskImages } from "../ask-attachments-protocol";
import { runtimeText } from "../locale";
import { truncateUtf8 } from "./conversation-sanitizer";

const FORM_SUMMARY_MAX_BYTES = 480;
/** Private cancellation cause; external answers settle the broker, not the Studio dialog. */
type CancellationOutcome = "aborted" | "expired" | "external";
export interface StudioExternalApprovalResolution {
	by: "extension";
	toolCallId: string;
	parentToolCallId?: string;
	toolName?: string;
	approved: boolean;
	reason?: string;
}
export type StudioApprovalResolutionNotice = StudioExternalApprovalResolution & {
	interactionId?: string;
	commandId: string;
	leaseGeneration?: number;
	closedPending?: boolean;
};
export type StudioInteractionResolution = StudioInteractionResolvedEvent & {
	resolutionSource?: "extension";
	toolCallId?: string;
	parentToolCallId?: string;
	approved?: boolean;
};
type InteractionInput<T = StudioRemoteInteractionRequest> = T extends StudioRemoteInteractionRequest
	? Omit<T, "interactionId">
	: never;

export interface StudioFormInput {
	commandId: string;
	title: string;
	form: InteractionForm;
	declinable?: boolean;
	timeoutMs?: number;
	/** Local native cancellation only; never projected into the pending request or Bridge DTO. */
	signal?: AbortSignal;
}

/** A tool approval request; `session`/`grants` mirror the upstream approval prompt's extra choices. */
export interface StudioApprovalInput {
	commandId: string;
	title: string;
	approvalType: string;
	details: unknown;
	session?: string;
	grants?: readonly ExtensionApprovalGrant[];
}

/**
 * Map a submitted approval value to an answer. `true` is the legacy "approve"
 * submit; only choices the request offered are honoured, anything else denies.
 */
export function approvalAnswerFromValue(
	value: unknown,
	offered: Pick<StudioApprovalInput, "session" | "grants">,
): ExtensionApprovalAnswer {
	if (value === true || value === "once") return "once";
	if (value === "session" && offered.session !== undefined) return "session";
	if (typeof value === "object" && value !== null) {
		const { grant, always } = value as { grant?: unknown; always?: unknown };
		if (offered.grants?.some(item => item.scope === grant)) {
			return { grant: grant as ExtensionApprovalGrant["scope"], always: always === true };
		}
	}
	return "deny";
}

export interface StudioInteractionPort {
	confirm(input: { commandId: string; title: string; message: string; destructive?: boolean }): Promise<boolean>;
	select(input: {
		commandId: string;
		title: string;
		options: InteractionOption[];
		multiple?: boolean;
		initialIndex?: number;
		selectionMarker?: "radio" | "checkbox";
		checkedIndices?: readonly number[];
		markableCount?: number;
	}): Promise<string | string[] | undefined>;
	input(input: {
		commandId: string;
		title: string;
		placeholder?: string;
		secret?: boolean;
		riskAcknowledgement?: boolean;
	}): Promise<string | undefined>;
	editor(input: {
		commandId: string;
		title: string;
		content?: string;
		language?: string;
		promptStyle?: boolean;
	}): Promise<string | undefined>;
	/**
	 * Structured tool approval. `session` and `grants` are the extra choices
	 * offered; an answer outside them, a cancel or a denial resolves `deny`.
	 */
	approve(input: StudioApprovalInput): Promise<ExtensionApprovalAnswer>;
	ask(input: {
		commandId: string;
		title: string;
		acceptImages?: boolean;
		questions: Array<{
			id: string;
			question: string;
			header?: string;
			options: Array<{ id: string; label: string; description?: string; preview?: string }>;
			multiple?: boolean;
			recommended?: number;
		}>;
	}): Promise<unknown>;
	form(input: StudioFormInput): Promise<FormSubmitValue | undefined>;
	declinableFormDialog(input: StudioFormInput): Promise<FormSubmitValue | ExtensionFormDismissal>;
}

/** One executing-service check, before resolving the interaction; a failed submission leaves the card open. */
export function formResultFromValue(value: unknown, form: InteractionForm, abandoned = false): FormSubmitValue {
	if (!isRecord(value) || !isRecord(value.data)) {
		throw new StudioInteractionError("INVALID_ARGUMENT", "Form interaction requires submitted data");
	}
	const data: Record<string, HtmlFormValue> = Object.fromEntries(form.hidden);
	const byName = new Map<string, InteractionFormField[]>();
	for (const field of form.fields) {
		if (!field.name) continue;
		const fields = byName.get(field.name) ?? [];
		fields.push(field);
		byName.set(field.name, fields);
	}
	const cards = new Map((form.cards ?? []).filter(card => card.name).map(card => [card.name, card]));
	const timedOut = value.timedOut === true;
	for (const [name, fields] of byName) {
		const raw = Object.hasOwn(value.data, name) ? value.data[name] : undefined;
		// Native card answers are applied after field answers and may overwrite a shared name.
		if (typeof raw === "boolean" && cards.has(name)) continue;
		if (raw === undefined) {
			const error = !timedOut && !abandoned && fields.length === 1 ? fieldError(fields[0]!, undefined) : undefined;
			if (error) throw new StudioInteractionError("INVALID_ARGUMENT", `${fields[0]!.question}: ${error}`);
			continue; // Unchecked controls contribute nothing: hidden/earlier values are not erased.
		}
		if (
			!(
				typeof raw === "string" ||
				(typeof raw === "number" && Number.isFinite(raw)) ||
				(Array.isArray(raw) && raw.every(entry => typeof entry === "string"))
			)
		) {
			throw new StudioInteractionError("INVALID_ARGUMENT", `Invalid value for ${fields[0]!.question}`);
		}
		const submitted = raw as HtmlFormValue;
		const field = [...fields].reverse().find(candidate => {
			if (candidate.kind === "text")
				return (
					typeof submitted === "string" ||
					(typeof submitted === "number" && (candidate.type === "number" || candidate.type === "range"))
				);
			if (isArrayChoice(candidate) !== Array.isArray(submitted) || typeof submitted === "number") return false;
			const picked = Array.isArray(submitted) ? submitted : [submitted];
			return (
				candidate.other ||
				picked.every(pick => candidate.options.some(option => !option.disabled && option.value === pick))
			);
		});
		const hidden = Object.hasOwn(data, name) && data[name] === submitted;
		if (!field && !hidden)
			throw new StudioInteractionError("INVALID_ARGUMENT", `Invalid choice for ${fields[0]!.question}`);
		// Duplicate names deliberately collapse in native data. Their overwritten individual drafts cannot
		// be revalidated from that record; do not reinterpret one field's final value as every field's answer.
		const normalized = field?.kind === "text" ? textValue(field, String(submitted)) : submitted;
		const error =
			!timedOut && !abandoned && fields.length === 1
				? fieldError(fields[0]!, field ? normalized : undefined)
				: undefined;
		if (error) throw new StudioInteractionError("INVALID_ARGUMENT", `${fields[0]!.question}: ${error}`);
		Object.defineProperty(data, name, { value: normalized, enumerable: true, configurable: true, writable: true });
	}
	for (const [name, card] of cards) {
		const verdict = Object.hasOwn(value.data, name) ? value.data[name] : undefined;
		if (verdict === undefined) continue;
		if (typeof verdict === "boolean") {
			Object.defineProperty(data, name, { value: verdict, enumerable: true, configurable: true, writable: true });
		} else if (!byName.has(name) && !(Object.hasOwn(data, name) && data[name] === verdict)) {
			throw new StudioInteractionError(
				"INVALID_ARGUMENT",
				runtimeText(
					`请选择“${card.yes}”或“${card.no}”，也可以跳过：${card.question}`,
					`Choose “${card.yes}” or “${card.no}”, or skip: ${card.question}`,
				),
			);
		}
	}
	const notes: FormOptionNote[] = [];
	let imageCount = 0;
	let imageBytes = 0;
	function readImages(raw: unknown) {
		if (raw === undefined) return undefined;
		if (!form.acceptImages)
			throw new StudioInteractionError(
				"INVALID_ARGUMENT",
				runtimeText("此表单不接受图片", "This form does not accept images"),
			);
		try {
			validateAskImages(raw);
		} catch (error) {
			throw new StudioInteractionError("INVALID_ARGUMENT", error instanceof Error ? error.message : String(error));
		}
		imageCount += raw.length;
		imageBytes += raw.reduce((sum, image) => sum + image.data.length, 0);
		if (imageCount > 8 || imageBytes > 512 * 1024)
			throw new StudioInteractionError(
				"INVALID_ARGUMENT",
				runtimeText("表单附件超出大小限制", "Form attachments exceed the response budget"),
			);
		return raw;
	}
	const images: NonNullable<FormSubmitValue["images"]> = Object.create(null);
	if (value.images !== undefined) {
		if (!isRecord(value.images))
			throw new StudioInteractionError("INVALID_ARGUMENT", runtimeText("表单图片格式无效", "Invalid form images"));
		for (const [name, raw] of Object.entries(value.images)) {
			const answer = data[name];
			const fields = byName.get(name) ?? [];
			const acceptsFieldImages = fields.some(
				field =>
					field.kind === "text" ||
					(field.other &&
						(typeof answer === "string" || Array.isArray(answer)) &&
						(Array.isArray(answer) ? answer : [answer]).some(
							pick => !field.options.some(option => option.value === pick),
						)),
			);
			if (!acceptsFieldImages || !Object.hasOwn(data, name))
				throw new StudioInteractionError(
					"INVALID_ARGUMENT",
					runtimeText("图片必须对应自由文本答案", "Form images require a free-text answer"),
				);
			const accepted = readImages(raw);
			if (accepted?.length) images[name] = accepted;
		}
	}
	if (Array.isArray(value.notes)) {
		for (const note of value.notes) {
			if (!isRecord(note) || typeof note.name !== "string" || typeof note.text !== "string") continue;
			const card = cards.get(note.name);
			const text = note.text.trim();
			if (card && (note.value === undefined || typeof note.value === "boolean")) {
				const picked = Object.hasOwn(data, card.name) ? data[card.name] : undefined;
				if (picked !== note.value) continue;
				const attachments = readImages(note.images);
				if (text || attachments?.length)
					notes.push({
						name: card.name,
						question: card.question,
						option: picked === undefined ? "Skip" : picked ? card.yes : card.no,
						...(note.value === undefined ? {} : { value: note.value }),
						text,
						...(attachments?.length ? { images: attachments } : {}),
					});
				continue;
			}
			const unchosen = note.unchosen === true && form.acceptUnchosenNotes;
			if (unchosen ? typeof note.option !== "string" : typeof note.value !== "string") continue;
			const fields = byName.get(note.name) ?? [];
			const label = (option: ChoiceOption) => spansText(option.label).replace(/\s+/g, " ").trim() || option.value;
			const matchesOption = (option: ChoiceOption) =>
				!option.disabled &&
				(unchosen || option.value === note.value) &&
				(note.option === undefined || label(option) === note.option);
			const field = fields.find(
				candidate =>
					candidate.kind === "choice" &&
					(note.question === undefined || candidate.question === note.question) &&
					candidate.options.some(matchesOption),
			);
			if (field?.kind !== "choice") continue;
			const option = field.options.find(matchesOption)!;
			const picked = data[field.name];
			if (
				!unchosen &&
				fields.length === 1 &&
				!(Array.isArray(picked) ? picked.includes(option.value) : picked === option.value)
			)
				continue;
			const attachments = readImages(note.images);
			if (text || attachments?.length)
				notes.push({
					name: field.name,
					question: field.question,
					option: label(option),
					...(unchosen ? { unchosen: true } : { value: option.value }),
					text,
					...(attachments?.length ? { images: attachments } : {}),
				});
		}
	}
	return {
		data,
		...(Object.keys(images).length ? { images } : {}),
		...(notes.length ? { notes } : {}),
		...(timedOut ? { timedOut: true } : {}),
		...(abandoned ? { abandoned: true } : {}),
	};
}

type SearchRead = Extract<RuntimeViewOperation, { kind: "interaction.search.read" }>;

/** Both payloads stay private, including while a dialog waits behind another. */
interface InteractionPayload {
	form?: InteractionForm;
	search?: StudioInteractionSearch<unknown>;
}

interface PendingInteraction extends InteractionPayload {
	request: StudioRemoteInteractionRequest;
	owner: "gui" | "tui";
	leaseGeneration: number;
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
}

interface WaitingInteraction extends InteractionPayload {
	input: InteractionInput;
	deferred: PromiseWithResolvers<unknown>;
}

export class StudioInteractionError extends StudioDomainError {
	constructor(
		readonly code: "INTERACTION_STALE" | "NOT_OWNER" | "INVALID_ARGUMENT",
		message: string,
		readonly resolutionSource?: "extension",
	) {
		super(code, message);
		this.name = "StudioInteractionError";
	}
}

/** Late-bound bridge between the Runtime-owned TUI and the active bridge dispatcher. */
export class StudioInteractionGateway implements StudioInteractionPort {
	#port: StudioRemoteInteractionPort | undefined;
	#onBoundExternalResolution: ((resolution: StudioApprovalResolutionNotice) => void) | undefined;
	#generation = 0;

	get generation(): number {
		return this.#generation;
	}

	constructor(
		readonly onNotice?: (message: string, level: "info" | "warning" | "error") => void,
		readonly onExternalApprovalResolution?: (resolution: StudioApprovalResolutionNotice) => void,
	) {}

	/** Fed by the native typed tool_approval_resolved event, never inferred from UI text. */
	notifyExternalApprovalResolution(
		input: StudioExternalApprovalResolution,
	): StudioApprovalResolutionNotice | undefined {
		const resolution = this.#port?.notifyExternalApprovalResolution(input);
		if (resolution) {
			this.onExternalApprovalResolution?.(resolution);
			this.#onBoundExternalResolution?.(resolution);
		}
		return resolution;
	}

	notify(message: string, level: "info" | "warning" | "error" = "info"): void {
		this.onNotice?.(message, level);
	}

	bind(
		port: StudioRemoteInteractionPort,
		onExternalResolution?: (resolution: StudioApprovalResolutionNotice) => void,
	): void {
		if (this.#port !== undefined && this.#port !== port) {
			throw new StudioInteractionError("INTERACTION_STALE", "Another interaction bridge is already bound");
		}
		if (this.#port !== port) {
			this.#port = port;
			this.#generation++;
		}
		this.#onBoundExternalResolution = onExternalResolution;
	}

	unbind(port: StudioRemoteInteractionPort): void {
		if (this.#port !== port) return;
		port.cancel("Interaction bridge generation ended");
		this.#port = undefined;
		this.#onBoundExternalResolution = undefined;
		this.#generation++;
	}

	pending(): StudioPendingInteraction | undefined {
		return this.#port?.pending();
	}

	approveConfiguration(
		input: { commandId: string; title: string; details: unknown },
		timeoutMs: number,
	): Promise<CfgApproval> {
		return this.#requirePort().approveConfiguration(input, timeoutMs);
	}

	confirm(input: { commandId: string; title: string; message: string; destructive?: boolean }): Promise<boolean> {
		return this.#requirePort().confirm(input);
	}

	select(input: {
		commandId: string;
		title: string;
		options: InteractionOption[];
		multiple?: boolean;
		initialIndex?: number;
		selectionMarker?: "radio" | "checkbox";
		checkedIndices?: readonly number[];
		markableCount?: number;
	}): Promise<string | string[] | undefined> {
		return this.#requirePort().select(input);
	}

	input(input: {
		commandId: string;
		title: string;
		placeholder?: string;
		secret?: boolean;
		riskAcknowledgement?: boolean;
	}): Promise<string | undefined> {
		return this.#requirePort().input(input);
	}

	editor(input: {
		commandId: string;
		title: string;
		content?: string;
		language?: string;
		promptStyle?: boolean;
	}): Promise<string | undefined> {
		return this.#requirePort().editor(input);
	}

	approveTextTools(input: Pick<StudioApprovalInput, "commandId" | "title" | "details">): Promise<boolean> {
		return this.#requirePort().approveTextTools(input);
	}

	approve(input: StudioApprovalInput): Promise<ExtensionApprovalAnswer> {
		return this.#requirePort().approve(input);
	}

	ask(input: {
		commandId: string;
		title: string;
		acceptImages?: boolean;
		questions: Array<{
			id: string;
			question: string;
			header?: string;
			options: Array<{ id: string; label: string; description?: string; preview?: string }>;
			multiple?: boolean;
			recommended?: number;
		}>;
	}): Promise<unknown> {
		return this.#requirePort().ask(input);
	}

	form(input: StudioFormInput): Promise<FormSubmitValue | undefined> {
		return this.#requirePort().form(input);
	}

	declinableFormDialog(input: StudioFormInput): Promise<FormSubmitValue | ExtensionFormDismissal> {
		return this.#requirePort().declinableFormDialog(input);
	}

	searchSelect<T>(commandId: string, title: string, source: ExtensionUISearchSource<T>) {
		return this.#requirePort().searchSelect(commandId, title, source);
	}

	readSearch(input: SearchRead) {
		return this.#requirePort().readSearch(input);
	}

	readForm(interactionId: string, leaseGeneration: number): { form: InteractionForm } {
		return this.#requirePort().readForm(interactionId, leaseGeneration);
	}

	cancel(reason = "Runtime interaction was cancelled", outcome: "aborted" | "expired" = "aborted"): void {
		if (this.#port === undefined) return;
		this.#port.cancel(reason, outcome);
	}

	cancelCommand(
		commandId: string,
		reason = "Runtime interaction was cancelled",
		outcome: CancellationOutcome = "aborted",
	): void {
		this.#port?.cancelCommand(commandId, reason, outcome);
	}

	respondFromTui(operation: Extract<StudioOperation, { kind: "interaction.respond" }>): void {
		this.#requirePort().respond(operation, "tui");
	}

	#requirePort(): StudioRemoteInteractionPort {
		if (this.#port === undefined) {
			throw new StudioInteractionError("INTERACTION_STALE", "No interaction bridge is active");
		}
		return this.#port;
	}
}

/** Bridge-backed Runtime interaction port. It owns no presentation state. */
export class StudioRemoteInteractionPort implements StudioInteractionPort {
	#pending: PendingInteraction | undefined;
	#waiting: WaitingInteraction[] = [];
	// The broker closes its dialog before publishing the typed resolution. Keep
	// only its cancelled identity briefly; never retain prompt text or form data.
	readonly #abortedApprovals = new Map<
		string,
		{ commandId: string; interactionId?: string; leaseGeneration?: number; parentToolCallId?: string }
	>();

	constructor(
		private readonly arbiter: StudioRuntimeCommandArbiter,
		private readonly onOpen: (pending: StudioPendingInteraction, event: StudioInteractionRequiredEvent) => void,
		private readonly onClose: (event: StudioInteractionResolution) => void,
	) {}

	pending(): StudioPendingInteraction | undefined {
		const pending = this.#pending;
		if (pending === undefined) return undefined;
		return {
			request: structuredClone(pending.request),
			owner: pending.owner,
			leaseGeneration: pending.leaseGeneration,
		};
	}

	async confirm(input: {
		commandId: string;
		title: string;
		message: string;
		destructive?: boolean;
	}): Promise<boolean> {
		const value = await this.#request({ kind: "confirm", ...input });
		return value === true;
	}

	async select(input: {
		commandId: string;
		title: string;
		options: InteractionOption[];
		multiple?: boolean;
		initialIndex?: number;
		selectionMarker?: "radio" | "checkbox";
		checkedIndices?: readonly number[];
		markableCount?: number;
	}): Promise<string | string[] | undefined> {
		const value = await this.#request({ kind: "select", ...input });
		if (value === undefined || typeof value === "string") return value;
		if (Array.isArray(value) && value.every(item => typeof item === "string")) return value;
		throw new StudioInteractionError("INVALID_ARGUMENT", "Select interaction returned an invalid value");
	}

	async input(input: {
		commandId: string;
		title: string;
		placeholder?: string;
		secret?: boolean;
		riskAcknowledgement?: boolean;
	}): Promise<string | undefined> {
		return await this.#stringRequest({ kind: "input", ...input });
	}

	async editor(input: {
		commandId: string;
		title: string;
		content?: string;
		language?: string;
		promptStyle?: boolean;
	}): Promise<string | undefined> {
		return await this.#stringRequest({ kind: "editor", ...input });
	}

	async approve(input: StudioApprovalInput): Promise<ExtensionApprovalAnswer> {
		const value = await this.#request({ kind: "approval", ...input });
		return approvalAnswerFromValue(value, input);
	}

	async approveTextTools(input: Pick<StudioApprovalInput, "commandId" | "title" | "details">): Promise<boolean> {
		// A legacy "allow once" button or generic shortcut cannot grant a persistent model permission.
		return (
			(await this.#request({ kind: "approval", approvalType: "text-tool-calls", ...input })) === "allow-for-model"
		);
	}

	async approveConfiguration(
		input: { commandId: string; title: string; details: unknown },
		timeoutMs: number,
	): Promise<CfgApproval> {
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			this.cancelCommand(input.commandId, "Configuration approval expired", "expired");
		}, timeoutMs);
		try {
			const request = { kind: "approval" as const, approvalType: "configuration", ...input };
			const value = await this.#request(request);
			return value === "once" || value === "session" ? value : "deny";
		} catch {
			return timedOut ? "timeout" : "deny";
		} finally {
			clearTimeout(timer);
		}
	}

	async ask(input: {
		commandId: string;
		title: string;
		acceptImages?: boolean;
		questions: Array<{
			id: string;
			question: string;
			header?: string;
			options: Array<{ id: string; label: string; description?: string; preview?: string }>;
			multiple?: boolean;
			recommended?: number;
		}>;
	}): Promise<unknown> {
		return await this.#request({ kind: "ask", ...input });
	}

	async form(input: StudioFormInput): Promise<FormSubmitValue | undefined> {
		const value = await this.#formRequest(input);
		return typeof value === "string" ? undefined : value;
	}

	async declinableFormDialog(input: StudioFormInput): Promise<FormSubmitValue | ExtensionFormDismissal> {
		try {
			return (
				(await this.#formRequest({ ...input, declinable: true, form: { ...input.form, declinable: true } })) ??
				"cancel"
			);
		} catch (error) {
			if (input.signal?.aborted || (error instanceof StudioInteractionError && error.code === "INTERACTION_STALE"))
				return "cancel";
			throw error;
		}
	}

	async #formRequest(input: StudioFormInput): Promise<FormSubmitValue | ExtensionFormDismissal | undefined> {
		const { form, signal, ...base } = input;
		signal?.throwIfAborted();
		const intro = form.sections.flatMap(section => section.blocks).find(block => block.kind === "text");
		const caption =
			intro?.kind === "text"
				? spansText(intro.spans)
				: (form.fields[0]?.question ?? form.cards?.[0]?.question ?? base.title);
		const short = truncateUtf8(caption.replace(/\s+/g, " ").trim(), FORM_SUMMARY_MAX_BYTES);
		const summary = short.text + (short.truncated ? "…" : "");
		const cancel = () => this.cancelCommand(base.commandId, "Form was aborted");
		signal?.addEventListener("abort", cancel, { once: true });
		try {
			const value = (await this.#request(
				{
					kind: "form",
					...base,
					summary,
					fieldCount: form.fields.length + (form.cards?.length ?? 0),
					sectionCount:
						form.sections.filter(section => section.blocks.some(block => block.kind === "field")).length +
						(form.cards?.length ?? 0),
				},
				{ form },
			)) as FormSubmitValue | ExtensionFormDismissal | undefined;
			signal?.throwIfAborted();
			return value;
		} finally {
			signal?.removeEventListener("abort", cancel);
		}
	}

	async searchSelect<T>(commandId: string, title: string, source: ExtensionUISearchSource<T>): Promise<T | undefined> {
		const search = new StudioInteractionSearch(source);
		try {
			const id = await this.#request(
				{
					kind: "select",
					title,
					commandId,
					options: [],
					search: {
						placeholder: source.placeholder,
						debounceMs: source.debounceMs ?? SEARCH_SELECT_DEFAULT_DEBOUNCE_MS,
					},
				},
				{ search },
			);
			return search.value(id);
		} finally {
			search.cancel();
		}
	}

	readSearch({ interactionId, leaseGeneration, query, more }: SearchRead) {
		const pending = this.#ownedDialog(interactionId, leaseGeneration);
		if (!pending.search) throw new StudioInteractionError("INTERACTION_STALE", "Search interaction is stale");
		return pending.search.read(query, more);
	}

	#ownedDialog(interactionId: string, leaseGeneration: number) {
		const pending = this.#pending;
		if (pending?.request.interactionId !== interactionId)
			throw new StudioInteractionError("INTERACTION_STALE", "Interaction is stale");
		if (pending.owner !== "gui")
			throw new StudioInteractionError("NOT_OWNER", "Caller does not own this interaction");
		if (pending.leaseGeneration !== leaseGeneration)
			throw new StudioInteractionError("INTERACTION_STALE", "Interaction lease is stale");
		return pending;
	}

	readForm(interactionId: string, leaseGeneration: number): { form: InteractionForm } {
		const pending = this.#ownedDialog(interactionId, leaseGeneration);
		if (!pending.form) {
			throw new StudioInteractionError("INTERACTION_STALE", "Form interaction is stale");
		}
		return { form: pending.form };
	}

	respond(operation: Extract<StudioOperation, { kind: "interaction.respond" }>, owner: "gui" | "tui" = "gui"): void {
		const pending = this.#pending;
		if (pending === undefined || pending.request.interactionId !== operation.interactionId) {
			throw new StudioInteractionError("INTERACTION_STALE", "Interaction is stale");
		}
		if (pending.request.commandId !== operation.commandId || pending.owner !== owner) {
			throw new StudioInteractionError("NOT_OWNER", "Caller does not own the interaction");
		}
		if (operation.leaseGeneration !== undefined && operation.leaseGeneration !== pending.leaseGeneration) {
			throw new StudioInteractionError("INTERACTION_STALE", "Interaction lease is stale");
		}
		if (pending.search && operation.decision === "submit" && !pending.search.has(operation.value))
			throw new StudioInteractionError(
				"INTERACTION_STALE",
				runtimeText("搜索结果已更新，请重新选择。", "Search results changed. Select an option again."),
			);
		const elicitation = pending.request.kind === "form" && pending.form?.declinable === true;
		const formValue = operation.value as { action?: string; timedOut?: boolean; abandoned?: boolean } | undefined;
		// A timeout/abandon is never consent, even if an old client sends a submit with data.
		const dismissed =
			elicitation &&
			(operation.decision === "cancel" || formValue?.timedOut === true || formValue?.abandoned === true);
		const value = dismissed
			? formValue?.timedOut !== true && (operation.value === "decline" || formValue?.action === "decline")
				? "decline"
				: "cancel"
			: pending.request.kind === "form" && operation.value !== undefined
				? formResultFromValue(operation.value, pending.form!, operation.decision === "cancel")
				: operation.decision === "cancel" && pending.request.kind !== "ask"
					? undefined
					: operation.value;
		this.arbiter.completeInteraction(operation.interactionId, operation.commandId, owner, pending.leaseGeneration);
		delete pending.form;
		this.#pending = undefined;
		this.onClose({
			kind: "interaction.resolved",
			interactionId: pending.request.interactionId,
			commandId: pending.request.commandId,
			leaseGeneration: pending.leaseGeneration,
			outcome: operation.decision === "cancel" || dismissed ? "cancelled" : "submitted",
		});
		pending.resolve(value);
		this.#drain();
	}

	transfer(
		interactionId: string | undefined,
		commandId: string,
		from: "gui" | "tui",
		to: "gui" | "tui",
	): StudioPendingInteraction {
		const pending = this.#pending;
		if (
			pending === undefined ||
			pending.request.commandId !== commandId ||
			(interactionId !== undefined && pending.request.interactionId !== interactionId)
		) {
			throw new StudioInteractionError("INTERACTION_STALE", "Interaction is stale");
		}
		const lease = this.arbiter.transferInteraction(pending.request.interactionId, from, to);
		pending.search?.cancel();
		pending.owner = lease.owner;
		pending.leaseGeneration = lease.generation;
		const full = this.pending();
		if (full === undefined) throw new Error("Interaction transfer failed");
		this.onOpen(full, {
			kind: "interaction.required",
			request: structuredClone(pending.request),
			owner: lease.owner,
			leaseGeneration: lease.generation,
		});
		return full;
	}

	cancel(reason = "Runtime interaction was cancelled", outcome: "aborted" | "expired" = "aborted"): void {
		for (const queued of this.#waiting)
			queued.deferred.reject(new StudioInteractionError("INTERACTION_STALE", reason));
		this.#waiting = [];
		this.#cancelPending(reason, outcome);
		this.#abortedApprovals.clear();
	}

	/** Close only this native approval; a late or duplicate answer cannot close the next card. */
	notifyExternalApprovalResolution(
		input: StudioExternalApprovalResolution,
	): StudioApprovalResolutionNotice | undefined {
		const pending = this.#pending;
		const detail =
			pending?.request.kind === "approval" ? (pending.request.details as { toolCallId?: string }) : undefined;
		const queued = this.#waiting.find(
			item =>
				item.input.kind === "approval" &&
				(item.input.details as { toolCallId?: string } | undefined)?.toolCallId === input.toolCallId,
		);
		let emittedClose = false;
		if (detail?.toolCallId === input.toolCallId && pending) {
			this.#rememberAbortedApproval(pending.request, pending);
			this.#cancelPending("Approval resolved by extension", "external", input);
			this.#drain();
			emittedClose = true;
		} else if (queued) {
			this.#rememberAbortedApproval(queued.input);
			this.cancelCommand(queued.input.commandId, "Approval resolved by extension", "external");
		}
		const identity = this.#abortedApprovals.get(input.toolCallId);
		if (!identity) return undefined;
		this.#abortedApprovals.delete(input.toolCallId);
		const notice: StudioApprovalResolutionNotice = {
			...identity,
			...input,
			...(emittedClose ? { closedPending: true } : {}),
			...(input.parentToolCallId === undefined && identity.parentToolCallId
				? { parentToolCallId: identity.parentToolCallId }
				: {}),
		};
		return notice;
	}

	#rememberAbortedApproval(request: InteractionInput, pending?: PendingInteraction): void {
		if (request.kind !== "approval") return;
		const detail = request.details as { toolCallId?: string; parentToolCallId?: string } | undefined;
		if (!detail?.toolCallId) return;
		this.#abortedApprovals.set(detail.toolCallId, {
			commandId: request.commandId,
			...(pending ? { interactionId: pending.request.interactionId, leaseGeneration: pending.leaseGeneration } : {}),
			...(detail.parentToolCallId === undefined ? {} : { parentToolCallId: detail.parentToolCallId }),
		});
		if (this.#abortedApprovals.size > 256) this.#abortedApprovals.delete(this.#abortedApprovals.keys().next().value!);
	}

	cancelCommand(
		commandId: string,
		reason = "Runtime interaction was cancelled",
		outcome: CancellationOutcome = "aborted",
	): void {
		this.#waiting = this.#waiting.filter(queued => {
			if (queued.input.commandId !== commandId) return true;
			if (outcome === "aborted") this.#rememberAbortedApproval(queued.input);
			queued.deferred.reject(
				new StudioInteractionError("INTERACTION_STALE", reason, outcome === "external" ? "extension" : undefined),
			);
			return false;
		});
		if (this.#pending?.request.commandId === commandId) this.#cancelPending(reason, outcome);
		this.#drain();
	}

	#cancelPending(reason: string, outcome: CancellationOutcome, external?: StudioExternalApprovalResolution): void {
		const pending = this.#pending;
		if (pending === undefined) return;
		if (outcome === "aborted") this.#rememberAbortedApproval(pending.request, pending);
		this.arbiter.completeInteraction(
			pending.request.interactionId,
			pending.request.commandId,
			pending.owner,
			pending.leaseGeneration,
		);
		delete pending.form;
		this.#pending = undefined;
		const detail =
			pending.request.kind === "approval"
				? (pending.request.details as { toolCallId?: string; parentToolCallId?: string })
				: undefined;
		this.onClose({
			kind: "interaction.resolved",
			interactionId: pending.request.interactionId,
			commandId: pending.request.commandId,
			leaseGeneration: pending.leaseGeneration,
			outcome: outcome === "external" ? "submitted" : outcome,
			...(outcome === "external"
				? {
						resolutionSource: "extension" as const,
						...(external?.toolCallId !== undefined
							? { toolCallId: external.toolCallId }
							: detail?.toolCallId === undefined
								? {}
								: { toolCallId: detail.toolCallId }),
						...(external?.parentToolCallId !== undefined
							? { parentToolCallId: external.parentToolCallId }
							: detail?.parentToolCallId === undefined
								? {}
								: { parentToolCallId: detail.parentToolCallId }),
						...(external?.toolName === undefined ? {} : { toolName: external.toolName }),
						...(external?.approved === undefined ? {} : { approved: external.approved }),
					}
				: {}),
		});
		pending.reject(
			new StudioInteractionError("INTERACTION_STALE", reason, outcome === "external" ? "extension" : undefined),
		);
	}

	async #stringRequest(
		input:
			| {
					kind: "input";
					commandId: string;
					title: string;
					placeholder?: string;
					secret?: boolean;
					riskAcknowledgement?: boolean;
			  }
			| {
					kind: "editor";
					commandId: string;
					title: string;
					content?: string;
					language?: string;
					promptStyle?: boolean;
			  },
	): Promise<string | undefined> {
		const value = await this.#request(input);
		if (value === undefined || typeof value === "string") return value;
		throw new StudioInteractionError("INVALID_ARGUMENT", `${input.kind} interaction returned an invalid value`);
	}

	#request(input: InteractionInput, payload?: InteractionPayload): Promise<unknown> {
		const deferred = Promise.withResolvers<unknown>();
		this.#waiting.push({ input, deferred, ...payload });
		this.#drain();
		return deferred.promise;
	}

	#drain(): void {
		if (this.#pending) return;
		const queued = this.#waiting.shift();
		if (!queued) return;
		try {
			this.#open(queued).then(queued.deferred.resolve, queued.deferred.reject);
		} catch (error) {
			queued.deferred.reject(error);
			this.#drain();
		}
	}

	#open({ input, form, search }: WaitingInteraction): Promise<unknown> {
		const lease = this.arbiter.openInteraction(input.commandId, "gui");
		const request = { ...input, interactionId: lease.interactionId } as StudioRemoteInteractionRequest;
		const deferred = Promise.withResolvers<unknown>();
		this.#pending = {
			request,
			form,
			search,
			owner: lease.owner,
			leaseGeneration: lease.generation,
			resolve: deferred.resolve,
			reject: deferred.reject,
		};
		const full = this.pending();
		if (full === undefined) throw new Error("Interaction registration failed");
		try {
			this.onOpen(full, {
				kind: "interaction.required",
				request: structuredClone(request),
				owner: lease.owner,
				leaseGeneration: lease.generation,
			});
		} catch (_error) {
			this.#cancelPending("Interaction publication failed", "aborted");
			this.#drain();
		}
		return deferred.promise;
	}
}

/** Deterministic interaction port for service-level tests. */
export class StudioScriptedInteractionPort implements StudioInteractionPort {
	constructor(private readonly responses: unknown[]) {}

	confirm(_input: { commandId: string; title: string; message: string; destructive?: boolean }): Promise<boolean> {
		return Promise.resolve(this.responses.shift() === true);
	}
	select(_input: {
		commandId: string;
		title: string;
		options: InteractionOption[];
		multiple?: boolean;
		initialIndex?: number;
		selectionMarker?: "radio" | "checkbox";
		checkedIndices?: readonly number[];
		markableCount?: number;
	}): Promise<string | string[] | undefined> {
		return Promise.resolve(this.responses.shift() as string | string[] | undefined);
	}
	input(_input: {
		commandId: string;
		title: string;
		placeholder?: string;
		secret?: boolean;
		riskAcknowledgement?: boolean;
	}): Promise<string | undefined> {
		return Promise.resolve(this.responses.shift() as string | undefined);
	}
	editor(_input: {
		commandId: string;
		title: string;
		content?: string;
		language?: string;
		promptStyle?: boolean;
	}): Promise<string | undefined> {
		return Promise.resolve(this.responses.shift() as string | undefined);
	}
	approve(input: StudioApprovalInput): Promise<ExtensionApprovalAnswer> {
		return Promise.resolve(approvalAnswerFromValue(this.responses.shift(), input));
	}
	ask(_input: {
		commandId: string;
		title: string;
		acceptImages?: boolean;
		questions: Array<{
			id: string;
			question: string;
			header?: string;
			options: Array<{ id: string; label: string; description?: string; preview?: string }>;
			multiple?: boolean;
			recommended?: number;
		}>;
	}): Promise<unknown> {
		return Promise.resolve(this.responses.shift());
	}
	form(input: StudioFormInput): Promise<FormSubmitValue | undefined> {
		input.signal?.throwIfAborted();
		const value = this.responses.shift();
		return Promise.resolve(value === undefined ? undefined : formResultFromValue(value, input.form));
	}
	declinableFormDialog(input: StudioFormInput): Promise<FormSubmitValue | ExtensionFormDismissal> {
		const value = this.responses.shift() as FormSubmitValue | ExtensionFormDismissal | undefined;
		if (input.signal?.aborted || value === undefined || value === "cancel") return Promise.resolve("cancel");
		if (value === "decline") return Promise.resolve("decline");
		return Promise.resolve(value.timedOut || value.abandoned ? "cancel" : formResultFromValue(value, input.form));
	}
}
