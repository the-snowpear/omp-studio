/** Browser-safe native form model. Parsing and terminal rendering consume these types separately. */
/** Inline emphasis a span keeps from `<code>`, `<strong>`/`<b>`, `<em>`/`<i>` and `<mark>`. */
export type FormSpanStyle = "code" | "strong" | "em" | "mark";

/** A run of inline text; `"\n"` inside `text` is a hard line break (`<br>`). */
export interface FormSpan {
	text: string;
	style?: FormSpanStyle;
}

/** One answer of a {@link ChoiceField}. */
export interface ChoiceOption {
	value: string;
	label: FormSpan[];
	checked: boolean;
	disabled: boolean;
}

/** A radio group (`multi: false`), checkbox group (`multi: true`) or `<select>` (`select: true`). */
export interface ChoiceField {
	kind: "choice";
	name: string;
	multi: boolean;
	/** From a `<select>`: a single select draws as a one-row dropdown instead of option rows. */
	select: boolean;
	/**
	 * The UI adds a free-text "Other" answer: set for radio and checkbox groups of
	 * two or more options that don't already offer one of their own.
	 */
	other: boolean;
	/** The control's own label; empty for radio/checkbox groups, whose question is the surrounding text. */
	label: FormSpan[];
	options: ChoiceOption[];
	required: boolean;
}

/** A single-line `<input>` (`multiline: false`) or a `<textarea>`. */
export interface TextField {
	kind: "text";
	name: string;
	/** The `<input type>` (`text`, `number`, `url`, …); `textarea` for textareas. */
	type: string;
	multiline: boolean;
	label: FormSpan[];
	value: string;
	placeholder: string;
	required: boolean;
	min?: number;
	max?: number;
	pattern?: string;
	minLength?: number;
	maxLength?: number;
	/** Visible rows a textarea asked for (`rows`), 1 for inputs. */
	rows: number;
}

/** Any control the user answers. */
export type FormField = ChoiceField | TextField;

/**
 * One yes/no question of a `<booldeck>` deck ({@link HtmlForm.cards}): the user swipes it right (`true`), left
 * (`false`) or skips it (no answer).
 */
export interface SwipeCard {
	/** The `name` its answer is submitted under; empty when the card has none. */
	name: string;
	/** Its content in document order: pictures, diagrams, text, lists, code and tables, never fields. */
	blocks: FormBlock[];
	/** What swiping right and left mean: the card's `yes`/`no`, else its deck's, else `Yes`/`No`. */
	yes: string;
	no: string;
}

/** A renderable unit of a section, in document order. */
export type FormBlock =
	| { kind: "text"; spans: FormSpan[]; heading: boolean }
	| { kind: "list"; items: FormSpan[][]; ordered: boolean }
	| { kind: "pre"; text: string }
	| { kind: "table"; rows: FormSpan[][][]; headerRows: number }
	/** An `<img>`: `src` is an http(s) or `data:` URL, a `file:` URL or a local path (see `media.ts`). */
	| { kind: "image"; src: string; alt: string }
	/** An inline `<svg>`, serialized whole. */
	| { kind: "svg"; markup: string; alt: string; last: boolean }
	/** A Mermaid diagram: `<pre class="mermaid">` or `<pre><code class="language-mermaid">`. */
	| { kind: "mermaid"; source: string }
	/**
	 * A field. A radio/checkbox group whose later options come after other blocks of its section
	 * (text between options) has `optionsEnd`: the index just past the last of those blocks.
	 */
	| { kind: "field"; field: FormField; optionsEnd?: number };

/** A `<fieldset>` (titled by its `<legend>`) or loose content between fieldsets (untitled). */
export interface FormSection {
	title: FormSpan[];
	blocks: FormBlock[];
	/** A top-level `<fieldset>`, legend or not; `false` for loose content between fieldsets. */
	fieldset: boolean;
}

/**
 * A parsed form: what to draw, the fields in document order, `<input type="hidden">` pairs, and the cards of
 * its `<booldeck>` decks (merged into one deck, in order; the sections hold the text around them).
 */
export interface HtmlForm {
	sections: FormSection[];
	fields: FormField[];
	hidden: [name: string, value: string][];
	cards: SwipeCard[];
}

/** Plain text of spans; shared by parser, result formatting and graphical hosts. */
export function spansText(spans: readonly FormSpan[]): string {
	return spans.map(span => span.text).join("");
}
