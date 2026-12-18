import type { AskImage } from "./ask-attachments.js";

/** Native HTML-form presentation. HTML is parsed by the Runtime, never inserted into the app DOM. */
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
  /** Choice value or card verdict; omitted for a skipped card or an unchosen option. */
  value?: string | boolean;
  unchosen?: boolean;
  text: string;
  images?: Array<{ type: "image"; data: string; mimeType: string }>;
}

interface FormFieldBase {
  /** Stable within this interaction, including unnamed controls and duplicate names. */
  id: string;
  name: string;
  /** Native fieldQuestions caption, not a new interpretation of field names. */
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
  /** Native's additional free-text answer; not an upload control. */
  other: boolean;
  options: Array<{
    value: string;
    label: FormSpan[];
    checked: boolean;
    disabled: boolean;
  }>;
}

export type InteractionFormField = FormTextField | FormChoiceField;

export type InteractionFormBlock =
  | { kind: "text"; spans: FormSpan[]; heading: boolean }
  | { kind: "list"; items: FormSpan[][]; ordered: boolean }
  | { kind: "pre"; text: string }
  | { kind: "mermaid"; source: string }
  | { kind: "table"; rows: FormSpan[][][]; headerRows: number }
  /** Runtime-loaded raster data URL; no local file or arbitrary Host URL reaches the app image element. */
  | { kind: "image"; src: string; alt: string }
  /** Render only through the existing safe graphic/image path, never innerHTML. */
  | { kind: "graphic"; format: "svg"; source: string; alt: string }
  | { kind: "media-unavailable"; alt: string; reason: string }
  | { kind: "field"; fieldId: string; optionsEnd?: number };

export interface InteractionFormSection {
  title: FormSpan[];
  blocks: InteractionFormBlock[];
  fieldset: boolean;
}

/** One native <booldeck> card with its authored labels for true and false. */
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
  /** MCP elicitation requires an explicit accept; timeout and dismissal cancel. */
  declinable?: boolean;
  acceptImages?: boolean;
  sections: InteractionFormSection[];
  fields: InteractionFormField[];
  cards?: InteractionFormCard[];
  /** Native hidden inputs, kept in order; a named unchecked field must not erase one. */
  hidden: Array<[name: string, value: string]>;
  /** Native initial submission, including hidden inputs; hidden values have no editable UI. */
  defaults: FormAnswerData;
}

/** A cancel decision never includes the elicitation's field data. */
export type FormDismissValue = { action: "decline" | "cancel"; timedOut?: boolean };

/** Native non-declinable formDialog result; its timeout may submit current values. */
export interface FormSubmitValue {
  data: FormAnswerData;
  notes?: FormOptionNote[];
  /** Images keyed by field name, in the order of their markers in that field. */
  images?: Record<string, AskImage[]>;
  timedOut?: boolean;
}
