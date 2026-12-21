import type { RichTextPart } from "@omp-studio/studio-protocol";
import { flattenRichText, localizedAtomChipLabel, richTextToPlainCopy, secretFields } from "./richText";
import { nextGithubReference, serializeGithubReference } from "./githubReference";
import { nextBrowserReference, serializeBrowserReference } from "./browserReference";
import { gitCommitReferenceLabel, nextGitCommitReference, serializeGitCommitReference } from "./gitCommitReference";
import type { ComposerChip, ComposerDoc, ComposerNode, ComposerSnapshot, PromptImage } from "./types";
import { isZh } from "../i18n";
import { SKILL_TOKEN_RE } from "../skills/skillUsage";
import { nextSessionReference, sessionChipWire, sessionReferenceChip, sessionReferenceLabel, SESSION_REFERENCE_START } from "./sessionReference";
import { nextSessionUri, referenceProse } from "./sessionUri";
import { emptyDoc, emptySnapshot, fileLabel, newChipId } from "./types";

export function defaultImageChipLabel(index?: number, zh = isZh()): string {
  if (index === undefined) return zh ? "图" : "Img";
  return zh ? `图${index}` : `Img${index}`;
}

export function localizeImageChipLabel(label: string, zh: boolean): string {
  const match = /^(?:图|Img)(\d*)$/u.exec(label);
  return match ? defaultImageChipLabel(match[1] ? Number(match[1]) : undefined, zh) : label;
}

function localizeImageChips(doc: ComposerDoc, zh: boolean): ComposerDoc {
  return { nodes: doc.nodes.map(node => {
    if (node.type !== "chip") return node;
    const label = node.chip.kind === "image" ? localizeImageChipLabel(node.chip.label, zh) : localizedAtomChipLabel(node.chip, zh);
    return label === node.chip.label ? node : { ...node, chip: { ...node.chip, label } };
  }) };
}

const NEEDS_QUOTES = /[\s@'"\\]/u;

/** Quote a mention path so omp `FILE_MENTION_REGEX` keeps it as one token. */
export function quoteMentionPath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  if (!NEEDS_QUOTES.test(normalized)) return normalized;
  if (!normalized.includes('"')) return `"${normalized}"`;
  if (!normalized.includes("'")) return `'${normalized}'`;
  return `"${normalized.replaceAll('"', "")}"`;
}

export function serializeChip(chip: ComposerChip, imageIndex?: number): string {
  const sessionWire = sessionChipWire(chip);
  if (sessionWire) return sessionWire.kind === "native" ? sessionWire.atom.url : sessionWire.text;
  if (chip.atom?.type === "mention") return chip.atom.url;
  switch (chip.kind) {
    case "secret": return chip.secretAtom?.ephemeral ? "" : `@s:${chip.secretAtom?.id ?? chip.name ?? ""}`;
    case "audio": return chip.atom?.type === "audio" ? `$$AUD${chip.atom.ref ?? chip.atom.n}$$` : chip.label;
    case "video": return chip.atom?.type === "video" ? `$$VID${chip.atom.ref ?? chip.atom.n}$$` : chip.path ? `@${quoteMentionPath(chip.path)}` : chip.label;
    case "paste": return chip.atom?.type === "paste" ? richTextToPlainCopy(chip.atom.content) : "";
    case "github": return chip.reference && chip.reference.kind !== "commit" && chip.reference.kind !== "browser" ? serializeGithubReference(chip.reference) : chip.label;
    case "browser": return chip.reference?.kind === "browser" ? serializeBrowserReference(chip.reference) : chip.label;
    case "session": return chip.label;
    case "git-commit": return chip.reference?.kind === "commit" ? serializeGitCommitReference(chip.reference) : chip.label;
    case "file":
      return `@${quoteMentionPath(chip.path ?? chip.label)}`;
    case "dir": {
      const raw = chip.path ?? chip.label;
      const withSlash = raw.endsWith("/") ? raw : `${raw}/`;
      return `@${quoteMentionPath(withSlash)}`;
    }
    case "skill":
      return `/skill:${chip.name ?? chip.label}`;
    case "model":
      return `^${chip.name ?? chip.label}`;
    case "agent":
      return `@${chip.name ?? chip.label}`;
    case "mode":
      return "";
    case "image":
      // Disk-backed images travel as @path so OMP `extractFileMentions` auto-reads
      // them. Clipboard captures have no path and become [图N] plus wire bytes.
      if (chip.path) return `@${quoteMentionPath(chip.path)}`;
      if (chip.image) return `[图${imageIndex ?? 1}]`;
      return `@${quoteMentionPath(chip.label)}`;
  }
}

export function composerDocToRichText(doc: ComposerDoc): readonly RichTextPart[] {
  let image = 0, video = 0, audio = 0, paste = 0;
  return doc.nodes.flatMap((node): RichTextPart[] => {
    if (node.type === "text") return [node.value];
    const chip = node.chip;
    if (chip.kind === "mode") return [];
    const sessionWire = sessionChipWire(chip);
    if (sessionWire) return [sessionWire.kind === "native" ? sessionWire.atom : sessionWire.text];
    if (chip.kind === "secret" && chip.secretAtom) {
      return [{ type: "secret", ...secretFields(chip.secretAtom) }];
    }
    if (chip.kind === "image" && chip.image && !chip.path) {
      image++;
      const atom = chip.atom?.type === "image" ? chip.atom : undefined;
      return [{ type: "image", n: image, ...(atom?.ref === undefined ? {} : { ref: atom.ref }), ...(atom?.dims ? { dims: atom.dims } : {}) }];
    }
    if (chip.atom) {
      if (chip.atom.type === "audio") return [{ ...chip.atom, n: ++audio }];
      if (chip.atom.type === "video") {
        return [{ ...chip.atom, n: ++video, ...(chip.path && !chip.atom.link ? { link: chip.path } : {}) }];
      }
      if (chip.atom.type === "paste") {
        return [{ ...chip.atom, n: ++paste }];
      }
      return [chip.atom];
    }
    if (chip.kind === "audio" && chip.path) return [{type: "audio", n: ++audio, link: chip.path}];
    if (chip.kind === "video") return [{ type: "video", n: ++video, ...(chip.path ? { link: chip.path } : {}) }];
    if (chip.kind === "paste") return [{ type: "paste", n: ++paste, content: [], wrapped: true }];
    if (chip.kind === "model") return [{ type: "model", selector: chip.name ?? chip.label, name: chip.label }];
    if (chip.kind === "skill") return [{ type: "skill", name: chip.name ?? chip.label, ...(chip.path ? { path: chip.path } : {}) }];
    // Existing Studio references retain their stable serialized representation.
    return [serializeChip(chip)];
  });
}

export function serializeDoc(doc: ComposerDoc): { text: string; images: PromptImage[] } {
  const images: PromptImage[] = [];
  let text = "";
  for (const node of doc.nodes) {
    if (node.type === "text") {
      text += node.value;
      continue;
    }
    if (node.chip.kind === "image" && node.chip.image && !node.chip.path) {
      images.push(node.chip.image);
      text += serializeChip(node.chip, images.length);
      continue;
    }
    text += serializeChip(node.chip);
  }
  return { text, images };
}

/** BTW receives plain text and inline images. It does not resolve media tokens or load an image from @path. */
export function sideQuestionInput(doc: ComposerDoc, zh: boolean) {
  const nodes: ComposerNode[] = [];
  for (const node of doc.nodes) {
    if (node.type === "text" || node.chip.kind === "file" || node.chip.kind === "dir") {
      nodes.push(node);
      continue;
    }
    const { chip } = node;
    if (chip.kind === "image" && chip.image) {
      const { path: _path, ...inline } = chip;
      nodes.push({ type: "chip", chip: inline });
    } else if (chip.atom?.type === "paste" && flattenRichText(chip.atom.content).every(part => typeof part === "string" || part.type === "md")) {
      nodes.push(node);
    } else {
      return { error: zh ? "BTW 只支持文字、文件路径和图片。请移除其他附件或引用后重试。" : "BTW supports text, file paths and images only. Remove other attachments or references and try again." };
    }
  }
  return serializeDoc({ nodes });
}

export function snapshotFromDoc(doc: ComposerDoc): ComposerSnapshot {
  const { text, images } = serializeDoc(doc);
  return { text, images, doc, ...(doc.nodes.some(node => node.type === "chip" && node.chip.kind !== "mode") ? { richText: composerDocToRichText(doc) } : {}) };
}

export function hasSerializedReference(text: string): boolean {
  return text.includes(SESSION_REFERENCE_START) || text.includes("<github-reference ") ||
    text.includes("<git-commit-reference ") || text.includes("<browser-reference ");
}

export function snapshotFromText(text: string): ComposerSnapshot {
  if (text.length === 0) return emptySnapshot();
  const hasModel = /(^|\s)\^[^\s^]+\/[^\s^]+/u.test(text);
  if (text.includes("session://") && !hasModel) {
    const nodes = parseSessionText(text, isZh());
    if (nodes.some(node => node.type === "chip" && node.chip.atom?.type === "mention")) return snapshotFromDoc({ nodes });
  }
  if (hasSerializedReference(text) || hasModel) return snapshotFromDoc(displayDocFromSerializedText(text));
  return { text, images: [], doc: { nodes: [{ type: "text", value: text }] } };
}

/** Restore/branch fill-back: text plus optional image capsules. Overwrites the draft. */
export function snapshotFromTextAndImages(
  text: string,
  images?: ReadonlyArray<PromptImage>,
): ComposerSnapshot {
  if (images === undefined || images.length === 0) return snapshotFromText(text);
  const nodes: ComposerDoc["nodes"][number][] = [];
  if (text.length > 0) nodes.push(...snapshotFromText(text).doc.nodes);
  for (const image of images) {
    nodes.push({
      type: "chip",
      chip: { id: newChipId(), kind: "image", label: defaultImageChipLabel(), image },
    });
  }
  return snapshotFromDoc({ nodes });
}

export function snapshotIsEmpty(snapshot: ComposerSnapshot): boolean {
  if (snapshot.doc.nodes.some((node) => node.type === "chip")) return false;
  return snapshot.text.trim().length === 0 && snapshot.images.length === 0;
}

const IMAGE_EXT = /\.(png|jpe?g|gif|webp)$/iu;
const MENTION_BOUNDARY = /[\s([{<"'`]/u;
const IMAGE_TOKEN_RE = /\[(?:图|Img)(\d+)\]/gu;
const MENTION_TOKEN_RE = /@(?:"([^"]+)"|'([^']+)'|([^\s@]+))/gu;

function isMentionBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  return MENTION_BOUNDARY.test(text[index - 1] ?? "");
}

function isSkillBoundary(text: string, index: number): boolean {
  if (index === 0) return true;
  return /\s/u.test(text[index - 1] ?? "");
}

function firstMatch(
  source: string,
  flags: string,
  text: string,
  from: number,
  accept?: (match: RegExpExecArray) => boolean,
): RegExpExecArray | null {
  const matcher = new RegExp(source, flags.includes("g") ? flags : `${flags}g`);
  matcher.lastIndex = from;
  let match: RegExpExecArray | null = matcher.exec(text);
  while (match !== null) {
    if (accept === undefined || accept(match)) return match;
    match = matcher.exec(text);
  }
  return null;
}

function mentionChipFromPath(raw: string): ComposerChip {
  if (/^s:[a-z0-9][a-z0-9._-]{0,63}$/u.test(raw)) return { id: newChipId(), kind: "secret", label: `@${raw}`, secretAtom: { kind: "secret", id: raw.slice(2) } };
  const normalized = raw.replaceAll("\\", "/");
  if (normalized.endsWith("/")) {
    const path = normalized.replace(/\/+$/u, "");
    return { id: newChipId(), kind: "dir", label: fileLabel(path), path };
  }
  if (IMAGE_EXT.test(normalized)) {
    return { id: newChipId(), kind: "image", label: fileLabel(normalized), path: normalized };
  }
  if (normalized.includes("/") || normalized.includes(".")) {
    return { id: newChipId(), kind: "file", label: fileLabel(normalized), path: normalized };
  }
  return { id: newChipId(), kind: "agent", label: normalized, name: normalized };
}

type ChipToken = { readonly start: number; readonly end: number; readonly chip: ComposerChip };

function nextFramedReferenceToken(text: string, from: number, zh: boolean): ChipToken | null {
  let best: ChipToken | null = null;
  const consider = (start: number, end: number, chip: ComposerChip): void => {
    if (best === null || start < best.start) best = { start, end, chip };
  };
  const github = nextGithubReference(text, from);
  const browser = nextBrowserReference(text, from);
  if (browser) consider(browser.start, browser.end, { id: newChipId(), kind: "browser", reference: browser.reference, label: browser.reference.title });
  if (github) consider(github.start, github.end, { id: newChipId(), kind: "github", reference: github.reference,
    label: `${github.reference.kind === "pr" ? "PR" : "Issue"} #${github.reference.number} ${github.reference.title}` });
  const commit = nextGitCommitReference(text, from);
  if (commit) consider(commit.start, commit.end, { id: newChipId(), kind: "git-commit", reference: commit.reference, label: gitCommitReferenceLabel(commit.reference) });
  const session = text.includes(SESSION_REFERENCE_START) ? nextSessionReference(text, from) : null;
  if (session) consider(session.start, session.end, sessionReferenceChip(session.reference, zh));
  return best;
}

function nodesFromTokens(text: string, next: (from: number) => ChipToken | null): ComposerNode[] {
  const nodes: ComposerNode[] = [];
  let cursor = 0;
  while (cursor < text.length) {
    const token = next(cursor);
    if (token === null) {
      nodes.push({ type: "text", value: text.slice(cursor) });
      break;
    }
    if (token.start > cursor) nodes.push({ type: "text", value: text.slice(cursor, token.start) });
    nodes.push({ type: "chip", chip: token.chip });
    cursor = token.end;
  }
  return nodes;
}

/** Parse only framed Studio reference tags, leaving surrounding prose verbatim. */
export function parseFramedReferences(text: string, zh = isZh()): ComposerNode[] {
  return parseTextNodes(text, zh, "frames");
}

function parseTextNodes(text: string, zh: boolean, mode: "frames" | "sessions" | "all"): ComposerNode[] {
  const candidates: ChipToken[] = [];
  if (hasSerializedReference(text)) {
    for (let frame = nextFramedReferenceToken(text, 0, zh); frame; frame = nextFramedReferenceToken(text, frame.end, zh)) candidates.push(frame);
  }
  const scanUris = mode !== "frames" && text.includes("session://");
  const inProse = scanUris || candidates.length ? referenceProse(text, candidates) : undefined;
  const frames = inProse ? candidates.filter(frame => inProse(frame.start)) : candidates;
  const nextUri = (from: number): ChipToken | null => {
    const uri = scanUris && inProse && nextSessionUri(text, from, inProse);
    if (!uri) return null;
    const chip = sessionReferenceChip({ sessionId: uri.sessionId, messages: [] }, zh, { native: true, url: uri.url });
    return { start: uri.start, end: uri.end, chip };
  };
  let frameIndex = 0, session = nextUri(0);
  return nodesFromTokens(text, from => {
    while (frames[frameIndex] && frames[frameIndex]!.start < from) frameIndex++;
    if (session && session.start < from) session = nextUri(from);
    const frame = frames[frameIndex];
    const next = frame && (!session || frame.start <= session.start) ? frame : session;
    return mode === "all" ? nextSerializedToken(text, from, zh, next) : next;
  });
}

/** Restore trusted history text without interpreting ordinary @mentions or image-like labels. */
export function parseSessionText(text: string, zh: boolean): ComposerNode[] {
  return parseTextNodes(text, zh, "sessions");
}

function nextSerializedToken(text: string, from: number, zh: boolean, session: ChipToken | null): ChipToken | null {
  let best = session;
  const consider = (start: number, end: number, chip: ComposerChip): void => {
    if (best === null || start < best.start) best = { start, end, chip };
  };
  const model = firstMatch(/\^([^\s^]+\/[^\s^]+)/gu.source, "gu", text, from, match => isSkillBoundary(text, match.index));
  if (model?.[1]) consider(model.index, model.index + model[0].length, { id: newChipId(), kind: "model", name: model[1], label: model[1].slice(model[1].indexOf("/") + 1) });
  const image = firstMatch(IMAGE_TOKEN_RE.source, "gu", text, from);
  if (image?.index !== undefined && image[1] !== undefined) {
    consider(image.index, image.index + image[0].length, {
      id: newChipId(),
      kind: "image",
      label: defaultImageChipLabel(Number(image[1]), zh),
    });
  }
  const skill = firstMatch(SKILL_TOKEN_RE.source, "gu", text, from);
  if (skill?.index !== undefined && skill[1] !== undefined) {
    consider(skill.index, skill.index + skill[0].length, {
      id: newChipId(),
      kind: "skill",
      label: skill[1],
      name: skill[1],
    });
  }
  const mention = firstMatch(MENTION_TOKEN_RE.source, "gu", text, from, (match) => isMentionBoundary(text, match.index));
  const raw = mention?.[1] ?? mention?.[2] ?? mention?.[3];
  if (mention?.index !== undefined && raw !== undefined && raw.length > 0) {
    consider(mention.index, mention.index + mention[0].length, mentionChipFromPath(raw));
  }
  return best;
}

function attachClipboardImages(doc: ComposerDoc, images?: ReadonlyArray<PromptImage>): ComposerDoc {
  if (images === undefined || images.length === 0) return doc;
  return {
    nodes: doc.nodes.map((node) => {
      if (node.type !== "chip" || node.chip.kind !== "image" || node.chip.image !== undefined) return node;
      const numbered = /^(?:图|Img)(\d+)$/u.exec(node.chip.label);
      if (numbered?.[1] === undefined) return node;
      const image = images[Number(numbered[1]) - 1];
      if (image === undefined) return node;
      return { type: "chip", chip: { ...node.chip, image } };
    }),
  };
}

export function stripModeChips(doc: ComposerDoc): ComposerDoc {
  return normalizeDoc({
    nodes: doc.nodes.filter((node) => node.type === "text" || node.chip.kind !== "mode"),
  });
}

export function docHasDisplayChips(doc: ComposerDoc): boolean {
  return doc.nodes.some((node) => node.type === "chip");
}

/** Inverse of `serializeDoc` for user-bubble display after send / reload. */
export function displayDocFromSerializedText(
  text: string,
  images?: ReadonlyArray<PromptImage>,
  zh = isZh(),
): ComposerDoc {
  return attachClipboardImages({ nodes: parseTextNodes(text, zh, "all") }, images);
}

/**
 * Prefer the composer doc (minus mode capsules) when it still has chips;
 * otherwise rebuild capsules from the serialized transcript text.
 */
export function displayDocForUserMessage(
  text: string,
  doc?: ComposerDoc,
  images?: ReadonlyArray<PromptImage>,
  zh = isZh(),
): ComposerDoc {
  if (doc !== undefined) {
    const stripped = attachClipboardImages(stripModeChips(doc), images);
    if (docHasDisplayChips(stripped)) {
      return { nodes: localizeImageChips(stripped, zh).nodes.map(node => {
        if (node.type !== "chip" || !node.chip.sessionReference) return node;
        const label = sessionReferenceLabel(node.chip.sessionReference, zh);
        return label === node.chip.label ? node : { ...node, chip: { ...node.chip, label } };
      }) };
    }
  }
  return displayDocFromSerializedText(text, images, zh);
}

/** Clipboard-style copy token for one capsule. */
export function chipCopyToken(chip: ComposerChip): string {
  if (chip.kind === "image" && chip.path === undefined) {
    const numbered = /^(?:图|Img)(\d+)$/u.exec(chip.label);
    return `[图${numbered?.[1] ?? "1"}]`;
  }
  return serializeChip(chip);
}

/** The editable gap after a capsule is part of the draft, including before first mount. */
export function needsEditingSpacer(chip: ComposerChip): boolean {
  return !["mode", "github", "git-commit", "browser", "session"].includes(chip.kind);
}

/** Join adjacent text nodes; drop empty text. Used after DOM reads. */
export function normalizeDoc(doc: ComposerDoc): ComposerDoc {
  const nodes: Array<ComposerDoc["nodes"][number]> = [];
  for (const node of doc.nodes) {
    if (node.type === "chip") {
      nodes.push(node);
      continue;
    }
    if (node.value.length === 0) continue;
    const last = nodes[nodes.length - 1];
    if (last?.type === "text") {
      nodes[nodes.length - 1] = { type: "text", value: `${last.value}${node.value}` };
    } else {
      nodes.push(node);
    }
  }
  return nodes.length === 0 ? emptyDoc() : { ...doc, nodes };
}
