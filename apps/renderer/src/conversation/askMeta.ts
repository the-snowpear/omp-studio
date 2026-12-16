import { type JsonValue } from "@omp-studio/client-contract";
import { type ToolView, jsonRecord, jsonString } from "./conversationViewModel";
import { jsonStringArray } from "./tools/values";
import { resolveToolTextOutput, toolArguments, toolResultFields } from "./tools/envelope";
import { toolKind } from "./tools/registry";

/** Multi-question ask reports one `QuestionResult` per question instead of a flat selection. */
function askResultAnswers(fields: { readonly [key: string]: JsonValue }): string | undefined {
  if (!Array.isArray(fields.results)) return undefined;
  const picks: string[] = [];
  for (const entry of fields.results) {
    const record = jsonRecord(entry);
    const pick = jsonStringArray(record?.selectedOptions)?.[0] ?? jsonString(record?.customInput);
    if (pick) picks.push(pick);
  }
  return picks.length > 0 ? picks.join(" · ") : undefined;
}

/** Ask args are `questions[]`; there is no flat `prompt`/`question`. */
export function askQuestionText(args: { readonly [key: string]: JsonValue } | undefined): string | undefined {
  const questions = args?.questions;
  if (!Array.isArray(questions)) return undefined;
  for (const entry of questions) {
    const question = jsonString(jsonRecord(entry)?.question);
    if (question) return question;
  }
  return undefined;
}

/** Native forms associate each option note with the name of its field. */
export function askFormRows(tool: ToolView) {
  const data = toolResultFields(tool);
  if (!Array.isArray(data.answers)) return [];
  const answers = data.answers as { name: string; question: string; answer: string }[];
  const notes = (data.notes ?? []) as { name: string; option: string; text: string }[];
  return answers.map(row => ({ ...row, notes: notes.filter(note => note.name === row.name) }))
    .filter(row => row.answer || row.notes.length);
}

export function askAnswer(tool: ToolView): string | undefined {
  const rows = askFormRows(tool);
  if (rows.length) return rows.map(row => row.answer || row.notes[0]?.text).join(" · ").replace(/\s+/gu, " ").slice(0, 240);
  const fields = tool.result ? toolResultFields(tool) : toolArguments(tool);
  const answer = jsonString(fields.answer);
  if (answer) return answer;
  const selectedOptions = jsonStringArray(fields.selectedOptions);
  if (selectedOptions?.[0]) return selectedOptions[0];
  const fromResults = askResultAnswers(fields);
  if (fromResults) return fromResults;
  const customInput = jsonString(fields.customInput);
  if (customInput) return customInput;
  const selected = jsonString(fields.selected);
  if (selected) return selected;
  const options = fields.options ?? toolArguments(tool).options;
  if (Array.isArray(options)) {
    for (const option of options) {
      const record = jsonRecord(option);
      if (record?.selected === true) {
        const label = jsonString(record.label);
        if (label) return label;
      }
    }
  }
  const output = resolveToolTextOutput(tool)?.trim();
  return output ? output : undefined;
}

export function isAskPending(tool: ToolView): boolean {
  const kind = toolKind(tool);
  if (kind !== "ask" && kind !== "askuser") return false;
  if (tool.status === "succeeded" || tool.status === "failed" || tool.status === "aborted") return false;
  return askAnswer(tool) === undefined;
}
