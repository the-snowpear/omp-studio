import type { ComposerDoc } from "../composer/types";

/** Same token shape Runtime expandSkillPrompts scans. */
export const SKILL_TOKEN_RE = /(?<!\S)\/skill:([^\s/\uFFFC]+(?:\/[^\s/\uFFFC]+)?)(?=\s|$)/gu;

/** Runtime skips command arguments and local shell/Python input. */
export function allowsSkillTokens(text: string): boolean {
  return !/^(?:\/(?!skill:)|!|\${1,2}(?=[ \t\r\n]|$))/u.test(text.trimStart());
}

export function* skillTokens(text: string) {
  for (const match of text.matchAll(SKILL_TOKEN_RE)) {
    yield { name: match[1]!, start: match.index, end: match.index + match[0].length };
  }
}

/** First-seen `/skill:<name>` tokens in serialized user text. */
export function skillNamesInText(text: string): string[] {
  if (!allowsSkillTokens(text)) return [];
  return [...new Set(Array.from(skillTokens(text), token => token.name))];
}

/** Keep inline attachments opaque, including their labels and embedded text. */
export function skillDraftText(doc: ComposerDoc): string {
  return doc.nodes.map(node => node.type === "text" ? node.value : node.chip.kind === "mode" ? "" : "\uFFFC").join("");
}

/** Skill capsules in the draft, plus any typed `/skill:` tokens in text nodes. */
export function skillNamesInDoc(doc: ComposerDoc, editing?: string): ReadonlySet<string> {
  const names = new Set<string>();
  for (const node of doc.nodes) {
    if (node.type === "chip" && node.chip.kind === "skill") names.add(node.chip.name ?? node.chip.label);
  }
  const text = skillDraftText(doc);
  if (allowsSkillTokens(text)) {
    for (const { name } of skillTokens(text)) {
      if (name === editing) editing = undefined;
      else names.add(name);
    }
  }
  return names;
}

/** Union that keeps previous insertion order and only allocates when something new arrives. */
export function mergeUsedSkills(prev: ReadonlySet<string>, next: ReadonlySet<string>): ReadonlySet<string> {
  if (next.size === 0) return prev;
  let changed = false;
  const merged = new Set(prev);
  for (const name of next) {
    if (merged.has(name)) continue;
    merged.add(name);
    changed = true;
  }
  return changed ? merged : prev;
}
