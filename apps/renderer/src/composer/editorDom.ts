import { iconSvg } from "../icons";
import { chipPayload, chipIconName, parseChipPayload } from "./ingest";
import { defaultImageChipLabel, needsEditingSpacer, normalizeDoc } from "./serialize";
import { splitChipLabel, type ComposerChip, type ComposerDoc, type ComposerNode, type PromptImage } from "./types";
import { modeChipConflictsWith } from "./commands";

function isElement(node: Node): node is HTMLElement { return node.nodeType === 1; }

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function removeChipLabel(label: string, zh: boolean): string {
  return zh ? `移除胶囊 ${label}` : `Remove chip ${label}`;
}

/**
 * `tabindex="-1"` on purpose: the capsule lives inside a textbox, where Tab
 * belongs to the surrounding form and Backspace is the keyboard way to delete.
 */
function removeButtonHtml(label: string, zh: boolean): string {
  return `<button type="button" class="cm-chip-x" tabindex="-1" aria-label="${escapeHtml(removeChipLabel(label, zh))}">${iconSvg("x", "sm")}</button>`;
}

function chipNameHtml(label: string): string {
  const { stem, ext } = splitChipLabel(label);
  const stemHtml = `<span class="cm-chip-stem">${escapeHtml(stem)}</span>`;
  const extHtml = ext === "" ? "" : `<span class="cm-chip-ext">${escapeHtml(ext)}</span>`;
  return `${stemHtml}${extHtml}`;
}

function chipLabelHtml(label: string): string {
  const inner = chipNameHtml(label);
  return `<span class="cm-chip-sizer" aria-hidden="true">${inner}</span><span class="cm-chip-clip"><span class="cm-chip-scroll">${inner}</span></span>`;
}

export function relabelChipElement(chip: HTMLElement, label: string, zh: boolean): void {
  writeChipLabel(chip, label);
  chip.querySelector(".cm-chip-x")?.setAttribute("aria-label", removeChipLabel(label, zh));
}

function writeChipLabel(chip: HTMLElement, label: string): void {
  const host = chip.querySelector(".cm-chip-label");
  if (host) host.innerHTML = chipLabelHtml(label);
}

/** Hover fade reserved for the × — keep in sync with `.cm-chip-clip` mask. */
export const CHIP_SCROLL_FADE_PX = 14;
/** Constant marquee speed. Duration is distance / this, so a long name still finishes. */
export const CHIP_SCROLL_PX_PER_SEC = 80;

export function chipScrollMotion(fullWidth: number, clipWidth: number): {
  readonly distance: number;
  readonly durationSec: number;
} {
  const overflow = fullWidth - clipWidth;
  if (overflow <= 0) return { distance: 0, durationSec: 0 };
  const distance = overflow + CHIP_SCROLL_FADE_PX;
  return { distance, durationSec: distance / CHIP_SCROLL_PX_PER_SEC };
}

function armChipScroll(chip: HTMLElement): void {
  const clip = chip.querySelector<HTMLElement>(".cm-chip-clip");
  const stem = chip.querySelector<HTMLElement>(".cm-chip-clip .cm-chip-stem");
  const ext = chip.querySelector<HTMLElement>(".cm-chip-clip .cm-chip-ext");
  if (!clip || !stem) return;
  const { distance, durationSec } = chipScrollMotion(stem.scrollWidth + (ext?.offsetWidth ?? 0), clip.clientWidth);
  chip.style.setProperty("--cm-scroll-x", `-${distance}px`);
  chip.style.setProperty("--cm-scroll-duration", `${durationSec}s`);
}

/**
 * Marks capsules whose stem is actually clipped so the idle fade does not
 * ghost the last letters of a name that already fits. Also writes the hover
 * scroll distance so duration scales with how far the name has to travel.
 */
export function syncChipTruncation(root: ParentNode): void {
  for (const chip of root.querySelectorAll<HTMLElement>(".cm-chip")) {
    const stem = chip.querySelector<HTMLElement>(".cm-chip-clip .cm-chip-stem");
    chip.classList.toggle("is-trunc", stem !== null && stem.scrollWidth > stem.clientWidth + 0.5);
    armChipScroll(chip);
  }
}

/** Capability pills share one icon per capability so they read as switches, not files. */
function capabilityIconName(kind: "browser" | "computer" | "integration"): Parameters<typeof iconSvg>[0] {
  return kind === "browser" ? "globe" : kind === "computer" ? "monitor" : "plug";
}

export function createChipElement(chip: ComposerChip, document: Document, zh: boolean): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `cm-chip cm-chip-${chip.kind}${chip.capability ? ` cm-chip-capability capability-${chip.capability.kind}` : ""}`;
  span.contentEditable = "false";
  if (chip.capability) span.dataset.capability = chip.capability.kind === "integration" ? `int:${chip.capability.name}` : chip.capability.kind;
  if (chip.kind === "github" || chip.kind === "git-commit" || chip.kind === "browser" || chip.kind === "session" || chip.kind === "paste" || chip.kind === "audio" || chip.kind === "video") {
    span.setAttribute("role", "button");
    span.tabIndex = 0;
    span.setAttribute("aria-label", chip.label);
  }
  span.dataset.chip = chipPayload(chip);
  if (chip.kind !== "secret") span.title = chip.path ?? chip.name ?? chip.label;
  const icon = chip.kind === "mode" ? "" : iconSvg(chip.capability ? capabilityIconName(chip.capability.kind) : chipIconName(chip.kind), "sm");
  span.innerHTML = `${icon}<span class="cm-chip-label">${chipLabelHtml(chip.label)}</span>${removeButtonHtml(chip.label, zh)}`;
  return span;
}

export function createLoadingChipElement(
  kind: "image" | "video" | "audio" | "file",
  label: string,
  document: Document,
  zh: boolean,
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `cm-chip cm-chip-${kind}`;
  span.contentEditable = "false";
  span.setAttribute("data-loading", "true");
  span.title = label;
  const cancelLabel = zh ? `取消导入 ${label}` : `Cancel ${label}`;
  const icon = iconSvg(chipIconName(kind), "sm");
  span.innerHTML = `${icon}<span class="cm-chip-label">${chipLabelHtml(label)}</span><span class="cm-chip-load-progress" aria-live="polite">0%</span><button type="button" class="cm-chip-x" tabindex="-1" aria-label="${escapeHtml(cancelLabel)}">${iconSvg("x", "sm")}</button>`;
  return span;
}

export function updateLoadingChipProgress(chip: HTMLElement, percent: number): void {
  const badge = chip.querySelector<HTMLElement>(".cm-chip-load-progress");
  if (badge) badge.textContent = `${Math.max(0, Math.min(100, Math.round(percent)))}%`;
}

export function renumberAtomChips(editor: HTMLElement, zh: boolean): void {
  let pasteIndex = 0;
  for (const chip of editor.querySelectorAll<HTMLElement>(".cm-chip-paste")) {
    if (chip.hasAttribute("data-loading")) continue;
    const parsed = parseChipPayload(chip.dataset.chip ?? "");
    if (!parsed || parsed.atom?.type !== "paste") continue;
    pasteIndex += 1;
    const atom = parsed.atom.n === pasteIndex ? parsed.atom : { ...parsed.atom, n: pasteIndex };
    const label = `${zh ? "粘贴" : "Paste"}${pasteIndex}`;
    chip.dataset.chip = chipPayload({ ...parsed, label, atom });
    relabelChipElement(chip, label, zh);
    chip.setAttribute("aria-label", label);
    chip.title = label;
  }
  const mediaIndex = { video: 0, audio: 0 };
  for (const chip of editor.querySelectorAll<HTMLElement>(".cm-chip-video, .cm-chip-audio")) {
    if (chip.hasAttribute("data-loading")) continue;
    const parsed = parseChipPayload(chip.dataset.chip ?? "");
    if (!parsed || (parsed.atom?.type !== "video" && parsed.atom?.type !== "audio")) continue;
    const kind = parsed.atom.type;
    const n = ++mediaIndex[kind];
    const atom = parsed.atom.n === n ? parsed.atom : { ...parsed.atom, n };
    const label = `${kind === "audio" ? (zh ? "音频" : "Audio") : (zh ? "视频" : "Video")}${n}`;
    chip.dataset.chip = chipPayload({ ...parsed, label, atom });
    relabelChipElement(chip, label, zh);
    if (!parsed.path) chip.title = label;
  }
}

export function displaySessionChip(element: HTMLElement, label: string, note: string, sessionId: string, zh: boolean): void {
  writeChipLabel(element, label);
  const remove = element.querySelector(".cm-chip-x");
  remove?.setAttribute("aria-label", removeChipLabel(label, zh));
  element.setAttribute("aria-label", [label, note].filter(Boolean).join(" · "));
  element.title = sessionId;
  const badge = element.querySelector(".session-chip-note");
  if (badge) badge.remove();
  if (note) {
    const elementNote = element.ownerDocument.createElement("span");
    elementNote.className = "session-chip-note";
    elementNote.textContent = note;
    elementNote.setAttribute("aria-hidden", "true");
    element.insertBefore(elementNote, remove);
  }
}

/** Capsule id when the event target sits inside a capsule's × button, else `null`. */
export function chipRemoveTarget(target: EventTarget | null): string | null {
  if ((target as Node | null)?.nodeType !== 1) return null;
  const chip = (target as Element).closest(".cm-chip-x")?.closest<HTMLElement>(".cm-chip");
  if (!chip) return null;
  return parseChipPayload(chip.dataset.chip ?? "")?.id ?? null;
}

function endsWithNewline(nodes: ComposerNode[]): boolean {
  const last = nodes[nodes.length - 1];
  return last?.type === "text" ? last.value.endsWith("\n") : false;
}

export function readDoc(editor: HTMLElement, images: Map<string, PromptImage>, sources?: Map<ComposerNode, Text>): ComposerDoc {
  const nodes: ComposerNode[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const part = { type: "text", value: node.textContent ?? "" } as const;
      sources?.set(part, node as Text);
      nodes.push(part);
      return;
    }
    if (!isElement(node)) return;
    if (node.hasAttribute("data-composer-dictation")) return;
    if (node.hasAttribute("data-loading")) return;
    if (node.classList.contains("cm-chip")) {
      const parsed = parseChipPayload(node.dataset.chip ?? "");
      if (!parsed) return;
      const image = images.get(parsed.id);
      nodes.push({ type: "chip", chip: image === undefined ? parsed : { ...parsed, image } });
      return;
    }
    if (node.tagName === "BR") {
      nodes.push({ type: "text", value: "\n" });
      return;
    }
    if (node.tagName === "DIV" || node.tagName === "P") {
      if (nodes.length > 0 && !endsWithNewline(nodes)) nodes.push({ type: "text", value: "\n" });
      for (const child of Array.from(node.childNodes)) walk(child);
      return;
    }
    for (const child of Array.from(node.childNodes)) walk(child);
  };
  for (const child of Array.from(editor.childNodes)) walk(child);
  return sources ? { nodes } : normalizeDoc({ nodes });
}

/** Match the contenteditable separators when constructing a draft offscreen. */
export function needsChipSpacer(node: ComposerNode, next: ComposerNode | undefined): boolean {
  if (node.type !== "chip" || next?.type === "text") return false;
  return needsEditingSpacer(node.chip);
}

export function writeDoc(editor: HTMLElement, doc: ComposerDoc, images: Map<string, PromptImage>, zh: boolean): void {
  const document = editor.ownerDocument!;
  editor.replaceChildren();
  for (const [index, node] of doc.nodes.entries()) {
    if (node.type === "text") {
      const parts = node.value.split("\n");
      parts.forEach((part, index) => {
        if (part.length > 0) editor.append(document.createTextNode(part));
        if (index < parts.length - 1) editor.append(document.createElement("br"));
      });
      continue;
    }
    if (node.chip.image) images.set(node.chip.id, node.chip.image);
    editor.append(createChipElement(node.chip, document, zh));
    // Existing text already carries its intended spacing. Add the editing
    // spacer only between/end capsules, never before the next text node.
    if (needsChipSpacer(node, doc.nodes[index + 1])) editor.append(document.createTextNode(" "));
  }
}

/**
 * Relabels image capsules `图1..图N` in document order. Deleting or moving one
 * would otherwise leave a label that disagrees with the `[图N]` marker that
 * `serializeDoc` emits from the attachment order.
 */
export function renumberImageChips(editor: HTMLElement, zh: boolean): void {
  const chips = editor.querySelectorAll<HTMLElement>(".cm-chip-image");
  let index = 0;
  for (const chip of chips) {
    const parsed = parseChipPayload(chip.dataset.chip ?? "");
    if (!parsed || parsed.path !== undefined) continue;
    index += 1;
    const label = defaultImageChipLabel(index, zh);
    const removeLabel = removeChipLabel(label, zh);
    if (parsed.label !== label) {
      chip.dataset.chip = chipPayload({ ...parsed, label });
      writeChipLabel(chip, label);
      // Clipboard images have no path, so the tooltip has to follow the label.
      if (parsed.name === undefined) chip.title = label;
    }
    chip.querySelector(".cm-chip-x")?.setAttribute("aria-label", removeLabel);
  }
}

/** Collapses the selection just before `node`, or at the end of `parent`. */
function placeCaretBefore(parent: Node, node: ChildNode | null): void {
  const document = parent.ownerDocument!;
  const window = document.defaultView!;
  const selection = window.getSelection();
  if (!selection) return;
  const index = node === null ? -1 : [...parent.childNodes].indexOf(node);
  const range = document.createRange();
  range.setStart(parent, index < 0 ? parent.childNodes.length : index);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Caret after `node`. Text nodes keep the caret inside so `@` stays a mention. */
export function placeCaretAfter(node: Node): void {
  const document = node.ownerDocument!;
  const window = document.defaultView!;
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  if (node.nodeType === Node.TEXT_NODE) {
    range.setStart(node, (node as Text).data.length);
  } else {
    const parent = node.parentNode;
    if (!parent) return;
    const index = [...parent.childNodes].indexOf(node as ChildNode);
    range.setStart(parent, index < 0 ? parent.childNodes.length : index + 1);
  }
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Removes a capsule by id, plus the single spacer inserted after it. When the
 * removal came from inside the editor the caret lands where the capsule was,
 * so typing continues in place instead of jumping to the end of the document.
 */
export function findPasteChip(editor: HTMLElement, id: string) {
  for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-paste")) {
    const chip = parseChipPayload(element.dataset.chip ?? "");
    if (chip?.id === id && chip.atom?.type === "paste") return { element, chip, atom: chip.atom };
  }
}

export function removeChipById(editor: HTMLElement, id: string): boolean {
  const document = editor.ownerDocument!;
  for (const chip of editor.querySelectorAll<HTMLElement>(".cm-chip")) {
    if (parseChipPayload(chip.dataset.chip ?? "")?.id !== id) continue;
    const spacer = chip.nextSibling;
    if (spacer?.nodeType === Node.TEXT_NODE && spacer.textContent === " ") spacer.remove();
    const parent = chip.parentNode;
    const after = chip.nextSibling;
    const fromEditor = editor.contains(document.activeElement);
    chip.remove();
    if (fromEditor && parent !== null) placeCaretBefore(parent, after);
    return true;
  }
  return false;
}

/** Remove every skill capsule with this definition name. */
export function removeSkillChipsByName(editor: HTMLElement, name: string): boolean {
  let removed = false;
  for (const chip of editor.querySelectorAll<HTMLElement>(".cm-chip")) {
    const payload = parseChipPayload(chip.dataset.chip ?? "");
    if (payload?.kind !== "skill") continue;
    if ((payload.name ?? payload.label) !== name) continue;
    // A bulk removal keeps the live selection at the query, not at the chip.
    let next = chip.nextSibling;
    while (next?.nodeType === Node.TEXT_NODE && !next.textContent) next = next.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && /^[ \u00a0]/u.test(next.textContent!)) (next as Text).deleteData(0, 1);
    chip.remove();
    removed = true;
  }
  return removed;
}

/** Drop mode capsules that collide with `name` (same switch, or plan/vibe/goal mutex). */
export function removeConflictingModeChips(editor: HTMLElement, name: string): boolean {
  const ids: string[] = [];
  for (const chip of editor.querySelectorAll<HTMLElement>(".cm-chip")) {
    const payload = parseChipPayload(chip.dataset.chip ?? "");
    if (payload?.kind !== "mode") continue;
    const existing = payload.name ?? payload.label.replace(/^\//u, "");
    if (modeChipConflictsWith(name, existing)) ids.push(payload.id);
  }
  let removed = false;
  for (const id of ids) {
    if (removeChipById(editor, id)) removed = true;
  }
  return removed;
}

export function placeCaretAtEnd(editor: HTMLElement): void {
  const document = editor.ownerDocument!;
  const window = document.defaultView!;
  const last = editor.lastChild;
  if (last) {
    placeCaretAfter(last);
    return;
  }
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function insertNodesAtCaret(editor: HTMLElement, nodes: Node[]): void {
  const document = editor.ownerDocument!;
  const window = document.defaultView!;
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || !editor.contains(selection.anchorNode)) {
    for (const node of nodes) editor.append(node);
    const last = nodes[nodes.length - 1];
    if (last) placeCaretAfter(last);
    else placeCaretAtEnd(editor);
    return;
  }
  const range = selection.getRangeAt(0);
  const fragment = document.createDocumentFragment();
  for (const node of nodes) fragment.append(node);
  const last = fragment.lastChild;
  range.deleteContents();
  range.insertNode(fragment);
  if (last) placeCaretAfter(last);
}

/**
 * Inserts clipboard text as plain text. Pasted paths must stay text (only drops
 * and file clipboards become capsules), and the editor must never absorb the
 * markup that a rich-text paste would otherwise carry in.
 */
export function insertPlainText(editor: HTMLElement, text: string): void {
  const document = editor.ownerDocument!;
  const nodes: Node[] = [];
  const lines = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  lines.forEach((line, index) => {
    if (line.length > 0) nodes.push(document.createTextNode(line));
    if (index < lines.length - 1) nodes.push(document.createElement("br"));
  });
  if (nodes.length === 0) return;
  insertNodesAtCaret(editor, nodes);
}

export type MentionQuery = {
  trigger: "@" | "^";
  query: string;
  textNode: Text;
  start: number;
  end: number;
};

const MENTION_TOKEN = /(?:^|[\s([{<"'])([@^])("[^"\r\n]*"?|'[^'\r\n]*'?|[^\s]*)$/u;

function inChip(node: Node): boolean {
  const el = isElement(node) ? node : node.parentElement;
  return el?.closest(".cm-chip, [data-composer-dictation]") !== null;
}

export function mentionAtOffset(text: string, end: number): Omit<MentionQuery, "textNode"> | null {
  if (end < 0 || end > text.length) return null;
  const match = MENTION_TOKEN.exec(text.slice(0, end));
  if (!match) return null;
  const start = /^[@^]/u.test(match[0]) ? match.index : match.index + 1;
  return { trigger: match[1] === "^" ? "^" : "@", query: match[2] ?? "", start, end };
}

function mentionInText(textNode: Text, end: number): MentionQuery | null {
  const token = mentionAtOffset(textNode.data, end);
  return token && { ...token, textNode };
}

/** Mention in the text that ends at `node` (inclusive). */
function mentionEndingAt(node: Node | null): MentionQuery | null {
  if (!node || inChip(node)) return null;
  if (node.nodeType === Node.TEXT_NODE) {
    return mentionInText(node as Text, (node as Text).data.length);
  }
  if (isElement(node) && !node.classList.contains("cm-chip")) {
    return mentionEndingAt(node.lastChild);
  }
  return null;
}

export function mentionAtCaret(editor: HTMLElement): MentionQuery | null {
  const document = editor.ownerDocument!;
  const window = document.defaultView!;
  const selection = window.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount === 0) return null;
  const node = selection.anchorNode;
  if (!node || !editor.contains(node) || inChip(node)) return null;
  if (node.nodeType === Node.TEXT_NODE) {
    const textNode = node as Text;
    const hit = mentionInText(textNode, selection.anchorOffset);
    if (hit) return hit;
    // Toolbar `@` / insertNode often leaves the caret at offset 0 of the next text node.
    if (selection.anchorOffset === 0) return mentionEndingAt(textNode.previousSibling);
    return null;
  }
  return mentionEndingAt(node.childNodes[selection.anchorOffset - 1] ?? null);
}

/**
 * Last `@query` mention in the editor. Used when the caret is not inside the
 * token (toolbar `@` button, then pick from the menu).
 */
export function findMentionToken(editor: HTMLElement, query: string, trigger: "@" | "^" = "@"): MentionQuery | null {
  const document = editor.ownerDocument!;
  const needle = `${trigger}${query}`;
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let found: MentionQuery | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const textNode = node as Text;
    if (inChip(textNode)) continue;
    const text = textNode.data;
    let from = 0;
    while (from <= text.length) {
      const at = text.indexOf(needle, from);
      if (at === -1) break;
      const hit = mentionInText(textNode, at + needle.length);
      if (hit && hit.start === at && hit.query === query) found = hit;
      from = at + 1;
    }
  }
  return found;
}

export function clearMention(mention: MentionQuery): void {
  const document = mention.textNode.ownerDocument!;
  const window = document.defaultView!;
  mention.textNode.replaceData(mention.start, mention.end - mention.start, "");
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(mention.textNode, mention.start);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function replaceMention(mention: MentionQuery, chipEl: HTMLSpanElement): void {
  const document = mention.textNode.ownerDocument!;
  const window = document.defaultView!;
  const text = mention.textNode.data;
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.end);
  mention.textNode.data = before;
  const parent = mention.textNode.parentNode;
  if (!parent) return;
  const spacer = document.createTextNode(after.length > 0 ? ` ${after}` : " ");
  parent.insertBefore(spacer, mention.textNode.nextSibling);
  parent.insertBefore(chipEl, spacer);
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.setStart(spacer, 1);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

export function editorIsEmpty(editor: HTMLElement): boolean {
  return readDoc(editor, new Map()).nodes.every((node) => node.type === "text" && !node.value.replace(/\u00a0/g, " ").trim());
}

/** An inline command with its exact editable range. */
export type LineSlash = { readonly name: string; readonly args: string; readonly hasSpace: boolean; readonly node: Text; readonly start: number; readonly end: number };

export function startsWord(node: Node): boolean {
  for (let previous = node.previousSibling; previous; previous = previous.previousSibling) {
    if (previous.nodeName === "BR") return true;
    if (previous.nodeType === Node.TEXT_NODE && (previous as Text).data.length === 0) continue;
    if (previous.nodeType === Node.TEXT_NODE) return /\s$/u.test((previous as Text).data);
    return previous.nodeType === Node.ELEMENT_NODE && /^(DIV|P|LI)$/u.test(previous.nodeName);
  }
  const parent = node.parentNode;
  return parent !== null && parent.nodeType === Node.ELEMENT_NODE && (/^(DIV|P|LI)$/u.test(parent.nodeName) || (parent as Element).getAttribute("contenteditable") === "true");
}

/** Whitespace delimits commands. A slash inside a path or URL stays literal. */
export function lineSlashAtCaret(editor: HTMLElement): LineSlash | null {
  const selection = editor.ownerDocument.defaultView?.getSelection();
  if (!selection?.isCollapsed || selection.rangeCount === 0) return null;
  const node = selection.anchorNode;
  if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node) || inChip(node)) return null;
  const text = node as Text;
  const offset = selection.anchorOffset;
  const before = text.data.slice(0, offset);
  const after = text.data.slice(offset);
  if (after && !after.startsWith("\n")) return null;
  const lineStart = before.lastIndexOf("\n") + 1;
  const line = before.slice(lineStart);
  const match = /(?:^|\s)\/([A-Za-z][\w-]*|)(\s+(.*))?$/u.exec(line);
  if (!match) return null;
  const start = lineStart + match.index + (match[0].startsWith("/") ? 0 : 1);
  if (start === 0 && !startsWord(text)) return null;
  return { name: (match[1] ?? "").toLowerCase(), args: (match[3] ?? "").trim(), hasSpace: match[2] !== undefined, node: text, start, end: offset };
}
