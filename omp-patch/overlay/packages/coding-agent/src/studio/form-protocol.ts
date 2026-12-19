/** Overlay-pure form wire types. Native form objects are adapted in form-presentation. */
import type { AskImage } from "./ask-attachments-protocol";

export interface FormSpan {
	text: string;
	style?: "code" | "strong" | "em" | "mark";
}
export type FormAnswerValue = string | number | boolean | string[];
export type FormAnswerData = Record<string, FormAnswerValue>;
export interface FormOptionNote {
	name: string;
	question: string;
	option: string;
	value?: string | boolean;
	unchosen?: boolean;
	text: string;
	images?: Array<{ type: "image"; data: string; mimeType: string }>;
}
interface FormFieldBase {
	id: string;
	name: string;
	question: string;
	label: FormSpan[];
	required: boolean;
}
export interface FormTextField extends FormFieldBase {
	kind: "text";
	type: string;
	multiline: boolean;
	value: string;
	placeholder: string;
	min?: number;
	max?: number;
	pattern?: string;
	minLength?: number;
	maxLength?: number;
	rows: number;
}
export interface FormChoiceField extends FormFieldBase {
	kind: "choice";
	multi: boolean;
	select: boolean;
	other: boolean;
	options: Array<{ value: string; label: FormSpan[]; checked: boolean; disabled: boolean }>;
}
export type InteractionFormField = FormTextField | FormChoiceField;
export type InteractionFormBlock =
	| { kind: "text"; spans: FormSpan[]; heading: boolean }
	| { kind: "list"; items: FormSpan[][]; ordered: boolean }
	| { kind: "pre"; text: string }
	| { kind: "mermaid"; source: string }
	| { kind: "table"; rows: FormSpan[][][]; headerRows: number }
	| { kind: "image"; src: string; alt: string }
	| { kind: "graphic"; format: "svg"; source: string; alt: string }
	| { kind: "media-unavailable"; alt: string; reason: string }
	| { kind: "field"; fieldId: string; optionsEnd?: number };
export interface InteractionFormCard {
	id: string;
	name: string;
	question: string;
	yes: string;
	no: string;
	blocks: InteractionFormBlock[];
}
export interface InteractionForm {
	acceptUnchosenNotes?: boolean;
	declinable?: boolean;
	acceptImages?: boolean;
	sections: Array<{ title: FormSpan[]; blocks: InteractionFormBlock[]; fieldset: boolean }>;
	fields: InteractionFormField[];
	cards?: InteractionFormCard[];
	hidden: [name: string, value: string][];
	defaults: FormAnswerData;
}
export interface FormSubmitValue {
	abandoned?: boolean;
	data: FormAnswerData;
	notes?: FormOptionNote[];
	images?: Record<string, AskImage[]>;
	timedOut?: boolean;
}
/** A cancel decision never includes the elicitation's field data. */
export type FormDismissValue = { action: "decline" | "cancel"; timedOut?: boolean };
