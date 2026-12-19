import type { KeyboardEvent } from "react";
import type { AskImage } from "@omp-studio/studio-protocol";
import type { ComposerDoc } from "../composer/types";
import { serializeChip } from "../composer/serialize";
import type { ClientInteraction } from "@omp-studio/client-contract";
import { isZh } from "../i18n";
import { NO_ASK_ANSWER, type DeckAskAnswer, type DeckAskOption, type DeckAskQuestion } from "./types";

const RECOMMENDED_SUFFIX = " (Recommended)";
const OTHER_LABEL = "Other (type your own)";
const CHAT_LABEL = "Chat about this";
const NEXT_LABEL = "Next →";

export function hasCustomAnswer(answer: DeckAskAnswer): boolean {
  return answer.custom.trim().length > 0 || (answer.customInputImages?.length ?? 0) > 0;
}

export function askAnswered(answer: DeckAskAnswer): boolean {
  return hasCustomAnswer(answer) || answer.picked.length > 0;
}

/** Undefined denotes a note on the custom answer; option labels stay explicit. */
export function askNoteOption(answer: DeckAskAnswer): string | undefined {
  return answer.noteOption ?? (hasCustomAnswer(answer) ? undefined : answer.picked[0]);
}

/** Match native Ask: single answers are exclusive, multi answers may coexist,
 * and switching away from a note's owner clears that note rather than moving it. */
export function patchAskAnswer(question: DeckAskQuestion, answer: DeckAskAnswer, patch: Partial<DeckAskAnswer>): DeckAskAnswer {
  const { customDoc: previousCustomDoc, noteDoc: previousNoteDoc, ...base } = { ...answer, ...patch };
  let customDoc = ("custom" in patch || "customInputImages" in patch) && !("customDoc" in patch) ? undefined : previousCustomDoc;
  const noteDoc = ("note" in patch || "noteImages" in patch) && !("noteDoc" in patch) ? undefined : previousNoteDoc;
  let next = base;
  const exclusive = !question.multi || question.customExclusive;
  if (exclusive && "picked" in patch) {
    next = { ...next, custom: "", customInputImages: [] };
    customDoc = undefined;
  }
  if (exclusive && ("custom" in patch || "customInputImages" in patch)) next = { ...next, picked: [] };
  const beforeOwner = askNoteOption(answer);
  const owner = "noteOption" in patch ? patch.noteOption
    : beforeOwner !== undefined && next.picked.includes(beforeOwner) ? beforeOwner
    : hasCustomAnswer(next) ? undefined : next.picked[0];
  const keepsOwner = beforeOwner === owner && (owner === undefined ? hasCustomAnswer(next) : next.picked.includes(owner));
  const { note, noteImages, noteOption: _previousOwner, ...fields } = next;
  const keepNote = keepsOwner || "noteOption" in patch || "note" in patch || "noteImages" in patch;
  return {
    ...fields,
    ...(customDoc ? { customDoc } : {}),
    ...(keepNote && noteDoc ? { noteDoc } : {}),
    ...(owner === undefined ? {} : { noteOption: owner }),
    ...(keepNote && note !== undefined ? { note } : {}),
    ...(keepNote && noteImages !== undefined ? { noteImages } : {}),
  };
}

export function nextPicked(question: DeckAskQuestion, picked: readonly string[], label: string): readonly string[] {
  if (question.multi) {
    return picked.includes(label) ? picked.filter((entry) => entry !== label) : [...picked, label];
  }
  return [label];
}

function isReservedOption(id: string, label: string): boolean {
  if (id === "custom-input") return true;
  if (label === OTHER_LABEL || label === CHAT_LABEL || label === NEXT_LABEL) return true;
  if (label.includes("Done selecting")) return true;
  return false;
}

function stripRecommended(label: string): { readonly label: string; readonly recommended: boolean } {
  if (label.endsWith(RECOMMENDED_SUFFIX)) {
    return { label: label.slice(0, -RECOMMENDED_SUFFIX.length), recommended: true };
  }
  return { label, recommended: false };
}

export type SelectAskView = {
  readonly question: DeckAskQuestion;
  /** Display label → option id for the Host select response. */
  readonly idByLabel: Readonly<Record<string, string>>;
};

/** Map a Host `select` interaction onto the preview Ask card model. */
export function selectToAskView(interaction: Extract<ClientInteraction, { kind: "select" }>, zh = isZh()): SelectAskView {
  const idByLabel: Record<string, string> = {};
  const options: DeckAskOption[] = [];
  let recommended: number | undefined;
  let initial: number | undefined;
  // A checkbox-marked list is still one choice per answer; marks are native state.
  const toggleList = interaction.selectionMarker === "checkbox" && !interaction.multiple;
  const markable = toggleList ? interaction.markableCount ?? interaction.options.length : 0;
  const checked = new Set(interaction.checkedIndices ?? []);
  interaction.options.forEach((option, index) => {
    // Toggle lists keep their finishing rows ("Done", "Next"); only free text maps onto the custom answer.
    const reserved = toggleList ? option.id === "custom-input" || option.label === OTHER_LABEL || option.label === CHAT_LABEL : isReservedOption(option.id, option.label);
    if (reserved) return;
    const stripped = stripRecommended(option.label);
    const rec = stripped.recommended || option.description === "推荐";
    if (rec && recommended === undefined) recommended = options.length;
    if (index === interaction.initialIndex) initial = options.length;
    idByLabel[stripped.label] = option.id;
    options.push({
      label: stripped.label,
      ...(option.icon && { icon: option.icon }),
      ...(option.description && option.description !== "推荐" ? { description: option.description } : {}),
      ...(index < markable ? { mark: checked.has(index) ? "checked" as const : "unchecked" as const } : {}),
    });
  });
  return {
    question: {
      id: interaction.interactionId,
      question: interaction.title || (zh ? "选择" : "Select"),
      customExclusive: true,
      options,
      ...(interaction.multiple ? { multi: true } : {}),
      ...(recommended === undefined ? {} : { recommended }),
      ...(toggleList ? { toggleList: true } : {}),
      ...(initial === undefined ? {} : { initial }),
    },
    idByLabel,
  };
}

/** A plain single select starts on the native cursor; toggle lists only focus it. */
export function initialAskAnswer(question: DeckAskQuestion): DeckAskAnswer {
  const { initial, multi, toggleList, options } = question;
  const label = initial === undefined || multi || toggleList ? undefined : options[initial]?.label;
  return label === undefined ? NO_ASK_ANSWER : { ...NO_ASK_ANSWER, picked: [label] };
}

export function submitSelectValue(
  view: SelectAskView,
  answer: DeckAskAnswer,
  multiple: boolean,
): string | readonly string[] | undefined {
  const custom = answer.custom.trim();
  if (custom) return custom;
  const ids = answer.picked.map((label) => view.idByLabel[label]).filter((id): id is string => id !== undefined);
  if (ids.length === 0) return undefined;
  return multiple ? ids : ids[0];
}

export type AskDeckView = {
  readonly items: ReadonlyArray<{
    readonly kind: "ask";
    readonly id: string;
    readonly question: DeckAskQuestion;
  }>;
};

function optionToDeck(option: { readonly id: string; readonly label: string; readonly description?: string; readonly preview?: string }): DeckAskOption | undefined {
  if (isReservedOption(option.id, option.label)) return undefined;
  const stripped = stripRecommended(option.label);
  return {
    label: stripped.label,
    ...(option.description && option.description !== "推荐" ? { description: option.description } : {}),
    ...(option.preview ? { preview: option.preview } : {}),
  };
}

/** Map a Host `ask` interaction (one tool call, many questions) onto preview Ask cards. */
export function askToDeckView(interaction: Extract<ClientInteraction, { kind: "ask" }>): AskDeckView {
  return {
    items: interaction.questions.map((question) => {
      const options: DeckAskOption[] = [];
      let recommended = question.recommended;
      for (const option of question.options) {
        const mapped = optionToDeck(option);
        if (!mapped) continue;
        const rec = mapped.label !== option.label || option.description === "推荐";
        if (rec && recommended === undefined) recommended = options.length;
        options.push(mapped);
      }
      const header = question.header?.trim() || question.id;
      return {
        kind: "ask" as const,
        id: question.id,
        question: {
          id: question.id,
          question: question.question,
          ...(interaction.acceptImages===undefined?{}:{acceptImages:interaction.acceptImages}),
          header,
          options,
          ...(question.multiple ? { multi: true } : {}),
          ...(recommended === undefined ? {} : { recommended }),
        },
      };
    }),
  };
}

export type AskSubmitPayload = {
  readonly results: ReadonlyArray<{
    readonly id: string;
    readonly selectedOptions: readonly string[];
    readonly customInput?: string;
    readonly note?: string;
    readonly noteOption?: string;
    readonly customInputImages?: readonly import("@omp-studio/studio-protocol").AskImage[];
    readonly noteImages?: readonly import("@omp-studio/studio-protocol").AskImage[];
  }>;
};

function askFieldValue(text: string, images: readonly AskImage[] | undefined, doc: ComposerDoc | undefined): { text: string; images: readonly AskImage[] } {
  if (!doc) {
    const markers = images?.map((_, index) => `[Image #${index + 1}]`).join(" ") ?? "";
    return { text: [text.trim(), markers].filter(Boolean).join("\n"), images: images ?? [] };
  }
  const orderedImages: AskImage[] = [];
  const value = doc.nodes.map(node => {
    if (node.type === "text") return node.value;
    if (node.chip.kind === "image" && node.chip.image) {
      orderedImages.push(node.chip.image as AskImage);
      return `[Image #${orderedImages.length}]`;
    }
    return serializeChip(node.chip);
  }).join("");
  return { text: value.trim(), images: orderedImages };
}

export function submitAskValue(
  questions: Extract<ClientInteraction, { kind: "ask" }>["questions"],
  answers: Readonly<Record<string, DeckAskAnswer>>,
): AskSubmitPayload {
  return {
    results: questions.map((question) => {
      const answer = answers[question.id] ?? NO_ASK_ANSWER;
      const customField = askFieldValue(answer.custom, answer.customInputImages, answer.customDoc);
      const noteField = askFieldValue(answer.note ?? "", answer.noteImages, answer.noteDoc);
      const custom = customField.text;
      const note = noteField.text;
      const picked = custom && !question.multiple ? [] : [...answer.picked];
      const noteOption = note ? answer.noteOption ?? (!custom && picked.length === 1 ? picked[0] : undefined) : undefined;
      return {
        id: question.id,
        selectedOptions: picked,
        ...(custom ? { customInput: custom } : {}),
        ...(note ? {note}:{}),
        ...(noteOption && picked.includes(noteOption) ? { noteOption } : {}),
        ...(customField.images.length ? { customInputImages: customField.images } : {}),
        ...(noteField.images.length ? { noteImages: noteField.images } : {}),
      };
    }),
  };
}

export { NO_ASK_ANSWER };

export function questionSummary(text: string): string {
  const summary = text.replace(/\s+/g, " ").trim();
  return summary.length > 120 ? summary.slice(0, 119) + "…" : summary;
}

export function askCardShortcut(event: KeyboardEvent) {
  if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat
    || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
    || (event.target as Element).closest("input, textarea, [contenteditable], [role=combobox], [role=listbox], [role=slider]")) return;
  if (event.key === "k" || event.key === "ArrowUp") return "note";
  if (event.key === "s") return "skip";
  if (event.key === "ArrowDown") return "back";
}
