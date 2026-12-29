import { useAttachmentPlayer } from "../media/AttachmentPlayer";
import { useEditorFocus } from "./editorFocus";
import { useSurfaceDocument, surfaceWindow } from "../dock/SurfaceContext";
import { GitHubReferencePreview } from "./GitHubReferencePreview";
import { SessionReferenceDialog } from "./SessionReferenceDialog";
import { useSessionReferences, type SessionReferenceScope } from "./SessionReferences";
import { isSessionIdCandidate, parseSessionUri } from "./sessionUri";
import { canUseNativeSessionReference, mergeLocatedSessionReference, sessionReferenceChip, sessionSourceKey, SESSION_REFERENCE_START, type SessionReference, type SessionReferenceSource } from "./sessionReference";
import { findSessionChip, insertComposerDoc } from "./insertComposerDoc";
import type { GitHubReferenceSnapshot } from "./githubReference";
import type { GitCommitReferenceSnapshot } from "./gitCommitReference";
import type { BrowserReferenceSnapshot } from "./browserReference";
import { chipPayload, parseChipPayload } from "./ingest";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useWordPrediction, type ComposerPrediction } from "./useWordPrediction";
import { isPrimaryModifier } from "../keyboard/shortcuts";
import { useRuntime195 } from "../client/Runtime195Context";
import { useInputPreferences } from "./InputPreferences";
import { mentionShortcuts, composerMentionScopes, mentionScope, mentionSearch, orderMentionCandidates, scopedMentionQuery } from "./mentionScopes";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
} from "react";

import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { ComposerChip, ComposerNode, ComposerSnapshot, MentionCandidate, MentionScope, PromptImage } from "./types";
import type { NamedSecretMeta, RichTextAtom, RichTextPart, SecretAtom, SessionKind } from "@omp-studio/studio-protocol";
import { emptySnapshot, newChipId } from "./types";
import { composerDocToRichText, defaultImageChipLabel, localizeImageChipLabel, snapshotFromDoc, snapshotIsEmpty, parseFramedReferences, parseSessionText, hasSerializedReference } from "./serialize";
import { fileToPromptImage, fileToBase64, textToBase64, imagePreviewUrl, isImageFile, isVideoFile, isAudioFile } from "./ingest";
import { LargePasteMenu } from "./LargePasteMenu";
import { largePastePlan, remotePasteTarget, resolveLargePaste, type LargePastePlan, type PasteChoice, type PastePrompt } from "./largePaste";
import { PasteChipPreview } from "./PasteChipPreview";
import { previewNamedSecrets } from "../preview/secretsPreview";
import { richPasteFromHtml, richPasteHasText, readRichClipboard, writeRichClipboard, type RichPaste } from "./richPaste";
import { secretsCommandClient, useSecretsChannel, type SecretsChannel } from "./useSecretsChannel";
import type { ContextInsert, InsertOutcome } from "../files/fileActions";
import { editedSelectionText } from "../files/selectionContext";
import { captureInsertion, protectSelection } from "./fileContext";
import { PASTE_DETECTION_LIMIT, pasteNeedsSecrets, protectLargePaste, richPasteContent, protectPasteText } from "./secretPaste";
import { SecretNamePopover } from "./SecretNamePopover";
import { waitReceipt } from "../hostError";
import { localizedAtomChipLabel } from "./richText";
import { richTextToComposerDoc, secretChip } from "./richTextAdapter";
import {
  chipRemoveTarget,
  findPasteChip,
  createChipElement,
  createLoadingChipElement,
  updateLoadingChipProgress,
  renumberAtomChips,
  displaySessionChip,
  editorIsEmpty,
  findMentionToken,
  insertNodesAtCaret,
  insertPlainText,
  mentionAtCaret,
  startsWord,
  placeCaretAtEnd,
  placeCaretAfter,
  readDoc,
  removeChipById,
  removeConflictingModeChips,
  renumberImageChips,
  relabelChipElement,
  syncChipTruncation,
  clearMention,
  replaceMention,
  writeDoc,
} from "./editorDom";
import { useSlashMenu } from "./useSlashMenu";
import { ImageAnnotatorModal } from "./ImageAnnotatorModal";
import { ImagePreview, type ImagePreviewSubject } from "./ImagePreview";
import { hasCommandPrefix, inputMode } from "./inputMode";
import { MentionMenu } from "./MentionMenu";
import { DialogFileMenu } from "./DialogFiles";
import { CompletionList } from "./CompletionList";
import { removeDraftSkill, replaceSkillQuery, skillAtCaret } from "./skillEditor";
import { useDraftSkills } from "./useDraftSkills";
import { Icon } from "../icons";
import { LuxRise } from "../lux/LuxRise";
import { planComposerSend, type StudioSlashCommand } from "./commands";

import { caretBox, dropRangeAt, insertNodesAtRange, registerComposerDrop, type ComposerDropTarget, type ComposerFileScope } from "./composerDrop";
import { DictationEditor, insertDictationText } from "./dictationEditor";
import { DictationKeyboard } from "./dictationKeyboard";
import type { ComposerDictationBinding, ComposerDictationHandle } from "./dictationTypes";
import "./capabilityPills.css";

export type ChipComposerHandle = ComposerDictationHandle & {
  setDictationBinding(binding: ComposerDictationBinding | undefined): void;
  focus(options?: FocusOptions): void;
  clear(): void;
  getSnapshot(): ComposerSnapshot;
  setSnapshot(snapshot: ComposerSnapshot, options?: { preserveFocus?: boolean }): void;
  insertFileContext(input: ContextInsert, current: () => boolean): Promise<InsertOutcome>;
  insertChip(chip: Omit<ComposerChip, "id"> & { id?: string }): void;
  /** Inserts text at the last caret (or the end), keeping serialized references as capsules. Never sends. */
  insertText(text: string): void;
  insertHistoryText(text: string): void;
  removeSkillChip(name: string): void;
  openFilePicker(): void;
  attachmentsPending?(): boolean;
  waitForAttachments?(): Promise<boolean>;
  openMention(trigger: "@" | "^"): void;
  openCommandMenu(): void;
  isEmpty(): boolean;
};

/** An async action may retain a handle after its controller has been released. */
function guardedComposerHandle(handle: ChipComposerHandle, current: () => boolean): ChipComposerHandle {
  return new Proxy(handle, {
    get(target, key: keyof ChipComposerHandle) {
      const method = target[key];
      if (method === undefined) return undefined;
      return (...args: unknown[]) => {
        if (current()) return Reflect.apply(method, target, args);
        if (key === "getSnapshot") return emptySnapshot();
        if (key === "insertFileContext") return Promise.resolve("cancelled");
        if (key === "waitForAttachments") return Promise.resolve(false);
        if (key === "beginDictation") return false;
        if (key === "commitDictation") return { applied: false, unchanged: false };
        return undefined;
      };
    },
  });
}

type Props = {
  /** Stable document ownership; adoption and language changes keep this key. */
  ownerKey?: string;
  focusDestination?: "draft" | "history" | undefined;
  ownerDraft?: ComposerSnapshot;
  /** false disables detection; null protects a cold draft without borrowing an ambient session. */
  secrets?: SecretsChannel | false | null;
  /** Connect a session on demand for secret actions. */
  prepareSecrets?: (signal?: AbortSignal) => Promise<SecretsChannel>;
  importAttachment?: (
    name: string,
    data: string,
    options?: { onProgress?: (percent: number) => void; signal?: AbortSignal },
  ) => Promise<{ uri: string; path: string }>;
  importAudio?: Props["importAttachment"];
  /** A cold draft can prepare a session for text only. Null explicitly disables saving. */
  importPaste?: Props["importAttachment"] | null;
  /** True only for a cold draft binding its newly created worktree. */
  worktreeReady?: boolean;
  nativeMentionsAvailable?: boolean;
  mentionCatalogAvailable?: boolean;
  dialogFiles?: boolean;
  dictation?: ComposerDictationBinding;
 prediction?:ComposerPrediction;
  id?: string;
  ariaLabel?: string;
  imageAccept?: string;
  resolveImagePaste?: ((text: string) => Promise<readonly PromptImage[] | undefined>) | undefined;
  sessionReferences?: boolean;
  sessionKind?: SessionKind;
  placeholder?: string;
  disabled?: boolean;
  /** Keep the editor editable while the surrounding surface waits to submit. */
  submitDisabled?: boolean;
  compact?: boolean;
  workspaceId?: string;
  describedBy?: string;
  loadMentions?: (trigger: "@" | "/" | "^", query: string) => Promise<readonly MentionCandidate[]>;
  loadSkills?: () => Promise<readonly MentionCandidate[]>;
  onDraftSkillsChange?: (names: ReadonlySet<string>) => void;
  /** Explicit slash catalog. Omitted callers keep the static builtin fallback. */
  slashCatalog?: readonly StudioSlashCommand[];
  slashIssue?: string | undefined;
  catalogPending?: boolean;
  onRunCommand?: (command: StudioSlashCommand, args: string) => void | boolean | Promise<boolean>;
  onSubmitAsText?: () => void;
  onChange?: (snapshot: ComposerSnapshot) => void;
  onSubmit?: () => void;
  onQueue?: () => void;
  /** Ctrl+Enter / Cmd+Enter: Runtime follow-up (text + images). */
  onFollowUp?: () => void;
  /** Escape when mention / slash menus are closed (queued-message edit cancel). */
  onEscape?: () => void;
  onClearRequest?: () => void;
  approvalPending?: boolean;
  onApprove?: () => void;
  running?: boolean;
  onFocus?: (event: FocusEvent<HTMLDivElement>) => void;
  onBlur?: (event: FocusEvent<HTMLDivElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLDivElement>) => void;
  onError?: (message: string) => void;
  /** Accept dragged capsules (rows, windows, files) for this conversation's main input. */
  dropTarget?: { documentId: string | undefined; sessionId: string | undefined; fileScope?: ComposerFileScope } | undefined;
  /** A capsule was grabbed; the owner runs the drag (reorder, move, open). */
  onCapsuleDrag?: ((event: PointerEvent<HTMLElement>, chip: HTMLElement, target: ComposerDropTarget) => void) | undefined;
};

type PasteSnapshot = {
  readonly plain: string;
  readonly html: string;
  readonly files: readonly File[];
  readonly plainOnly: boolean;
};

function pasteAborted(cause: unknown): boolean {
  // A DOMException from another surface need not be an instanceof Error here.
  return typeof cause === "object" && cause !== null && "name" in cause && cause.name === "AbortError";
}

function snapshotOf(editor: HTMLElement, images: Map<string, PromptImage>): ComposerSnapshot {
  const snapshot = snapshotFromDoc(readDoc(editor, images));
  if (!editor.hasAttribute("data-literal") || !hasCommandPrefix(snapshot.text)) return snapshot;
  return { ...snapshot, doc: { ...snapshot.doc, literal: true } };
}

/**
 * Capsule identity in document order. Capsule labels/wrapping only need
 * re-measuring when this changes (insert/remove/undo), not on every character
 * typed next to them — the old code re-walked every capsule twice per keystroke.
 */
function chipSignature(editor: HTMLElement): string {
  const chips = editor.querySelectorAll<HTMLElement>(".cm-chip");
  if (chips.length === 0) return "";
  const parts: string[] = [];
  for (const chip of chips) parts.push(chip.dataset.chip ?? "");
  return parts.join("\u0001");
}

type ThumbSubject = ImagePreviewSubject & { id: string };

/** Image capsules are immutable; the strip only changes when the capsules do. */
function sameThumbs(current: readonly ThumbSubject[], next: readonly ThumbSubject[]): boolean {
  if (current.length !== next.length) return false;
  for (let index = 0; index < current.length; index += 1) {
    const a = current[index]!;
    const b = next[index]!;
    if (a.id !== b.id || a.label !== b.label || a.url !== b.url || a.mimeType !== b.mimeType || a.data !== b.data) return false;
  }
  return true;
}

const imageObjectVersions = new WeakMap<PromptImage, number>();
let nextImageObjectVersion = 1;

function imageVersionOf(image: PromptImage | undefined): number {
  if (image === undefined) return 0;
  let version = imageObjectVersions.get(image);
  if (version === undefined) {
    version = nextImageObjectVersion++;
    imageObjectVersions.set(image, version);
  }
  return version;
}

function imageChipKey(snapshot: ComposerSnapshot): string {
  let key = "";
  for (const node of snapshot.doc.nodes) {
    if (node.type !== "chip" || node.chip.kind !== "image") continue;
    key += `${node.chip.id}\u0000${node.chip.label}\u0000${node.chip.path ?? ""}\u0000${imageVersionOf(node.chip.image)}\u0001`;
  }
  return key;
}

/**
 * Absolute OS paths resolved by Main. Files under the workspace come back
 * workspace-relative; anything else on the machine keeps its absolute path,
 * which the Runtime resolves just as well.
 */
async function resolveOsPaths(
  workspaceId: string,
  files: File[],
): Promise<Map<File, { kind: "file" | "dir" | "image"; path: string; name: string }>> {
  const out = new Map<File, { kind: "file" | "dir" | "image"; path: string; name: string }>();
  const chrome = window.ompStudioChrome;
  if (chrome?.getPathForFile === undefined || chrome.resolveDroppedPaths === undefined) return out;
  const pairs: Array<{ file: File; path: string }> = [];
  for (const file of files) {
    const path = chrome.getPathForFile(file);
    if (path) pairs.push({ file, path });
  }
  if (pairs.length === 0) return out;
  const resolved = await chrome.resolveDroppedPaths(workspaceId, pairs.map((pair) => pair.path));
  resolved.forEach((entry, index) => {
    const pair = pairs[index];
    if (!pair || !entry.ok) return;
    out.set(pair.file, { kind: entry.kind, path: entry.path, name: entry.name });
  });
  return out;
}

export const ChipComposer = forwardRef<ChipComposerHandle, Props>(function ChipComposer(
  {
    ownerKey,
    ownerDraft,
    focusDestination,
    id,
    ariaLabel,
    imageAccept,
    resolveImagePaste,
    sessionReferences,
    sessionKind = "agent",
    secrets,
    prepareSecrets,
    importAttachment,
    importPaste = importAttachment,
    worktreeReady,
    importAudio,
    nativeMentionsAvailable,
    mentionCatalogAvailable,
    dialogFiles,
    placeholder,
    disabled,
    submitDisabled = false,
    compact,
    dictation,
    prediction,
    workspaceId,
    describedBy,
    loadMentions,
    loadSkills,
    onDraftSkillsChange,
    slashCatalog,
    slashIssue,
    catalogPending = false,
    onRunCommand,
    onSubmitAsText,
    onChange,
    onSubmit,
    onQueue,
    onFollowUp,
    onEscape,
    onClearRequest,
    approvalPending,
    onApprove,
    running,
    onFocus,
    onBlur,
    onPointerDown,
    onError,
    dropTarget,
    onCapsuleDrag,
  },
  ref,
) {
  const ownerToken = useMemo(() => ({}), [ownerKey]);
  const committedOwner = useRef(ownerToken);
  const inputPreferences = useInputPreferences();
  const runtime195 = useRuntime195();
  const sessionSecrets = runtime195.has("secrets.session.remove");
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview: previewMode } = usePreviewMode();
  const document = useSurfaceDocument(), window = surfaceWindow(document);
  const executionTarget = useExecutionTarget();
  const secretChannel = useSecretsChannel(secrets, dropTarget?.sessionId, workspaceId);
  const prepareSecretsRef = useRef(prepareSecrets);
  prepareSecretsRef.current = prepareSecrets;
  const secretScopeRef = useRef({ channel: secretChannel, version: 0 });
  if (secretScopeRef.current.channel?.sessionId !== secretChannel?.sessionId
    || secretScopeRef.current.channel?.client !== secretChannel?.client) {
    secretScopeRef.current = { channel: secretChannel, version: secretScopeRef.current.version + 1 };
  }
  const [secretNaming, setSecretNaming] = useState<{ chipId: string; atom: SecretAtom; original?: string }>();
  const [secretPasteFailed, setSecretPasteFailed] = useState(false);
  useEffect(() => { setSecretNaming(undefined); }, [secretChannel?.sessionId]);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const [githubPreview, setGithubPreview] = useState<GitHubReferenceSnapshot | GitCommitReferenceSnapshot | BrowserReferenceSnapshot>();
  const [sessionPreview, setSessionPreview] = useState<{ chipId: string; reference: SessionReference }>();
  const access = useSessionReferences();
  const lookupSessions = sessionReferences ? access : null;
  const pureChat = sessionKind === "chat";
  const excerptAttempts = useRef(new WeakMap<HTMLElement, string>());
  const previousKind = useRef(sessionKind);
  const savedCaret = useRef<Range | null>(null);
  const draftRevision = useRef(0);
  const insertionDisabled = useRef(!!disabled);
  insertionDisabled.current = !!disabled;
  useEffect(() => {
    const remember = () => {
      const selection = window.getSelection();
      if (selection?.rangeCount && editorRef.current?.contains(selection.anchorNode) && editorRef.current.contains(selection.focusNode)) savedCaret.current = selection.getRangeAt(0).cloneRange();
    };
    document.addEventListener("selectionchange", remember);
    return () => document.removeEventListener("selectionchange", remember);
  }, [document, window]);
  const fileRef = useRef<HTMLInputElement | null>(null);
  /** Set by Ctrl/Cmd+Shift+V so the next paste skips HTML conversion. */
  const plainPasteRef = useRef(false);
  const imagesRef = useRef(new Map<string, PromptImage>());
  const playMedia = useAttachmentPlayer();
  // Draft files are local to their live capsule. Serializing a draft only stores its session URI.
  const mediaFiles = useRef(new WeakMap<HTMLElement, File>());
  const sessionTargetId = previewMode ? null : executionTarget.id;
  const sessionWorkspaceId = dropTarget?.fileScope?.workspaceId ?? workspaceId;
  const attachmentEpoch = useRef(0);
  const pendingAttachments = useRef<Promise<boolean> | null>(null);
  const activeLoadsRef = useRef(new Map<HTMLElement, { controller: AbortController; spacer?: Text }>());
  const demoPasteCounterRef = useRef(0);
  const remotePaste = previewMode ? undefined : remotePasteTarget(executionTarget, globalThis.OMP_STUDIO_WEB_ENTRY ? globalThis.location : undefined);
  const [largePaste, setLargePaste] = useState<PastePrompt & { resolve: (choice: PasteChoice) => void }>();
  const [pastePreview, setPastePreview] = useState<{
    chipId: string;
    label: string;
    atom: Extract<RichTextAtom, { type: "paste" }>;
  }>();
  const largePasteRef = useRef(largePaste);
  const abortActiveLoads = useCallback(() => {
    for (const [element, { controller, spacer }] of activeLoadsRef.current) {
      controller.abort();
      if (spacer?.data === " ") spacer.remove();
      element.remove();
    }
    activeLoadsRef.current.clear();
  }, []);
  const releaseAttachments = useCallback(() => {
    attachmentEpoch.current++;
    pendingAttachments.current = null;
    largePasteRef.current?.resolve("cancel");
    abortActiveLoads();
  }, [abortActiveLoads]);
  useLayoutEffect(() => releaseAttachments, [releaseAttachments]);
  const pasteScope = JSON.stringify([sessionTargetId, dropTarget?.fileScope?.targetId, executionTarget.syncRevision, remotePaste, dropTarget?.documentId, sessionKind, previewMode]);
  const previousScope = useRef({ pasteScope, sessionWorkspaceId, secretChannel, sessionId: dropTarget?.sessionId });
  useLayoutEffect(() => {
    const previous = previousScope.current;
    previousScope.current = { pasteScope, sessionWorkspaceId, secretChannel, sessionId: dropTarget?.sessionId };
    // Only a cold draft adopting its own finished worktree can change workspace.
    // Neither a bound session nor an unanswered consent dialog can move with it.
    const adopting = worktreeReady && !previous.sessionId && !previous.secretChannel && !largePasteRef.current && dropTarget?.sessionId;
    const channelChanged = previous.secretChannel?.client !== secretChannel?.client || previous.secretChannel?.sessionId !== secretChannel?.sessionId;
    if (previous.pasteScope !== pasteScope || (previous.sessionWorkspaceId !== sessionWorkspaceId && !adopting)
      || (previous.secretChannel || largePasteRef.current) && channelChanged
      || (previous.sessionId || largePasteRef.current) && previous.sessionId !== dropTarget?.sessionId) releaseAttachments();
  }, [pasteScope, sessionWorkspaceId, worktreeReady, secretChannel, dropTarget?.sessionId, releaseAttachments]);
  const composingRef = useRef(false);
  const dictationEditorRef = useRef<DictationEditor | null>(null);
  const dictationKeyboardRef = useRef<DictationKeyboard | null>(null);
  const dictationBindingRef = useRef(dictation);
  const [dictationBindingActive, setDictationBindingActive] = useState(() => Boolean(dictation?.active));
  const [dictationSpanActive, setDictationSpanActive] = useState(false);
  const committingDictationRef = useRef(false);
  const emitRef = useRef<(notify?: boolean, typing?: boolean) => ComposerSnapshot>(() => emptySnapshot());
  const keyboardBlockedRef = useRef(false);
  useEffect(() => {
    if (dictation === undefined) return;
    dictationBindingRef.current = dictation;
    const nextActive = Boolean(dictation.active);
    setDictationBindingActive((prev) => (prev === nextActive ? prev : nextActive));
    dictationKeyboardRef.current?.bindingChanged();
  }, [dictation]);
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const listenerDocument = editor.ownerDocument;
    const transaction = new DictationEditor(editor);
    dictationEditorRef.current = transaction;
    const keyboard = new DictationKeyboard(editor, {
      binding: () => dictationBindingRef.current,
      blocked: () => keyboardBlockedRef.current,
      composing: () => composingRef.current,
      insertText: (text) => {
        insertDictationText(editor, text);
        emitRef.current();
      },
    });
    dictationKeyboardRef.current = keyboard;
    const remember = () => transaction.rememberSelection();
    const beforeEdit = () => { if (!committingDictationRef.current) transaction.beforeEdit(); };
    editor.addEventListener("beforeinput", beforeEdit);
    listenerDocument.addEventListener("selectionchange", remember);
    listenerDocument.addEventListener("keyup", keyboard.keyup, true);
    listenerDocument.addEventListener("visibilitychange", keyboard.visibilityChange);
    listenerDocument.defaultView?.addEventListener("blur", keyboard.windowBlur);
    return () => {
      keyboard.dispose();
      transaction.invalidate();
      dictationEditorRef.current = null;
      dictationKeyboardRef.current = null;
      editor.removeEventListener("beforeinput", beforeEdit);
      listenerDocument.removeEventListener("selectionchange", remember);
      listenerDocument.removeEventListener("keyup", keyboard.keyup, true);
      listenerDocument.removeEventListener("visibilitychange", keyboard.visibilityChange);
      listenerDocument.defaultView?.removeEventListener("blur", keyboard.windowBlur);
    };
  }, [document]);
  const chipSignatureRef = useRef("");
  const imageChipKeyRef = useRef("");
  const truncationFrame = useRef(0);
  const scheduleTruncation = useCallback(() => {
    if (truncationFrame.current !== 0) return;
    truncationFrame.current = requestAnimationFrame(() => {
      truncationFrame.current = 0;
      const editor = editorRef.current;
      if (editor !== null) syncChipTruncation(editor);
    });
  }, []);
  useEffect(() => () => {
    if (truncationFrame.current !== 0) cancelAnimationFrame(truncationFrame.current);
    truncationFrame.current = 0;
  }, []);
  const [empty, setEmpty] = useState(true);
  const [thumbs, setThumbs] = useState<Array<ImagePreviewSubject & { id: string }>>([]);
  const [preview, setPreview] = useState<(ImagePreviewSubject & { id: string }) | null>(null);
  const [annotatingId, setAnnotatingId] = useState<string | null>(null);
  const [mention, setMention] = useState<{ trigger: "@" | "^" | "/"; query: string } | null>(null);
  const skillLoader = pureChat ? undefined : loadSkills;
  const skillQuery = mention?.trigger === "/" ? mention.query : undefined;
  const skills = useDraftSkills(editorRef, composingRef, emitRef, skillLoader, skillQuery, zh, onDraftSkillsChange);
  const [secretMentionConnectionFailed, setSecretMentionConnectionFailed] = useState(false);
  const [results, setCandidates] = useState<MentionCandidate[]>([]);
  const candidates = useMemo(() => {
    if (dialogFiles) return [];
    if (mention?.trigger === "/") return skills.items;
    const hints = mention?.trigger === "@" ? mentionShortcuts(mention.query, zh, sessionKind) : [];
    if (!hints.length) return results;
    return orderMentionCandidates([...hints, ...results.filter(row =>
      !row.namespaceShortcut || !hints.some(hint => hint.category === row.category))]);
  }, [mention, results, runtime195.runtime195, zh, sessionKind, skills.items, dialogFiles]);
  const [selection, setSelection] = useState<{ id: string; keyboard: boolean }>();
  const activeIndex = selection ? Math.max(0, candidates.findIndex(item => item.id === selection.id)) : 0;
  const slashMenu = useSlashMenu({
    editor: editorRef, catalog: slashCatalog, skills: !!skillLoader, sessionKind, composing: composingRef, mention: !!mention,
    emit: () => emit(), refresh: () => refreshMention(true), insertMode: name => insertModeChip(name),
    run: onRunCommand, sendText: disabled ? undefined : onSubmitAsText, issue: slashIssue, catalogPending,
  });
  const commandOpen = slashMenu.open;

  const emit = (notifyChange = true, typing = false): ComposerSnapshot => {
    draftRevision.current++;
    dictationEditorRef.current?.noteEdit();
    const editor = editorRef.current;
    if (!editor) return emptySnapshot();
    // Renumbering labels and measuring truncation are the only forced-layout
    // reads on this path, and only a capsule can invalidate them: plain typing
    // next to a `/plan` chip must not re-measure every capsule twice.
    if (chipSignature(editor) !== chipSignatureRef.current) {
      renumberImageChips(editor, zh);
      renumberAtomChips(editor, zh);
      for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-secret")) {
        const chip = parseChipPayload(element.dataset.chip ?? "");
        if (!chip) continue;
        const label = localizedAtomChipLabel(chip, zh);
        element.dataset.chip = chipPayload({ ...chip, label });
        relabelChipElement(element, label, zh);
      }
      refreshSessionChips(editor);
      chipSignatureRef.current = chipSignature(editor);
      // Measure the final labels once, after wrapping and scrollbars settle.
      scheduleTruncation();
    }
    const snapshot = snapshotOf(editor, imagesRef.current);
    if (!snapshot.doc.literal) editor.removeAttribute("data-literal");
    skills.sync(snapshot, typing);
    slashMenu.sync(snapshot, notifyChange);
    setEmpty(snapshotIsEmpty(snapshot));
    // Preview URLs are base64 data URLs; rebuilding them per keystroke allocates
    // the whole payload again for an image capsule that cannot have changed.
    const imageKey = imageChipKey(snapshot);
    if (imageKey !== imageChipKeyRef.current) {
      imageChipKeyRef.current = imageKey;
      const nextThumbs = snapshot.doc.nodes.flatMap((node) => {
        if (node.type !== "chip" || node.chip.kind !== "image" || node.chip.image === undefined) return [];
        return [{
          id: node.chip.id,
          url: imagePreviewUrl(node.chip.image),
          label: node.chip.label,
          mimeType: node.chip.image.mimeType,
          data: node.chip.image.data,
        }];
      });
      setThumbs((current) => (sameThumbs(current, nextThumbs) ? current : nextThumbs));
      // Drop bytes for capsules the user deleted; base64 payloads are large.
      const live = new Set(nextThumbs.map((thumb) => thumb.id));
      for (const id of [...imagesRef.current.keys()]) {
        if (!live.has(id)) imagesRef.current.delete(id);
      }
    }
    if (notifyChange) onChange?.(snapshot);
    return snapshot;
  };

  const buildSessionChip = (reference: SessionReference, id?: string): ComposerChip => sessionReferenceChip(reference, zh, {
    id,
    native: canUseNativeSessionReference(reference, {
      nativeAvailable: nativeMentionsAvailable, workspaceId: sessionWorkspaceId, targetId: sessionTargetId, sessionKind,
      crossEnvironment: !!reference.source && reference.source.targetId !== sessionTargetId,
    }),
  });

  const materializeChip = (draft: Omit<ComposerChip, "id"> & { id?: string }): ComposerChip => {
    if (!draft.sessionReference) return { ...draft, id: draft.id ?? newChipId() };
    const reference = draft.sessionReference;
    // Older drafts kept the original link only on the native atom.
    return buildSessionChip(!reference.nativeUrl && draft.atom?.type === "mention"
      ? { ...reference, nativeUrl: draft.atom.url } : reference, draft.id);
  };

  const openSessionPreview = (chip: Omit<ComposerChip, "image">) => {
    if (chip.sessionReference) setSessionPreview({ chipId: chip.id, reference: chip.sessionReference });
  };

  const refreshSessionChips = (editor: HTMLElement) => {
    for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-session")) {
      const prior = parseChipPayload(element.dataset.chip ?? "");
      if (!prior?.sessionReference) continue;
      const chip = materializeChip(prior);
      const { source, messages, sessionId } = prior.sessionReference;
      const label = (source && access?.previewTitle(source, zh)) || chip.label;
      const origin = source && access?.crossEnvironment(source) ? access.environmentName(source.targetId) : "";
      const content = messages.length ? t("sessionReference.attached", { count: messages.length })
        : pureChat ? t("chatComposer.referencePreview") : "";
      const note = [origin, content].filter(Boolean).join(" · ");
      element.dataset.chip = chipPayload({ ...chip, label });
      displaySessionChip(element, label, note, sessionId, zh);
      if (pureChat) populateSessionExcerpts(editor, element, prior.sessionReference);
    }
  };

  emitRef.current = emit;

  const insertChip = (draft: Omit<ComposerChip, "id"> & { id?: string }, file?: File): void => {
    const editor = editorRef.current;
    if (!editor) return;
    if (draft.kind === "mode") {
      if (pureChat) return;
      const name = draft.name ?? draft.label.replace(/^\//u, "");
      removeConflictingModeChips(editor, name);
      const chip: ComposerChip = {
        ...draft,
        id: draft.id ?? newChipId(),
        name,
        label: draft.label.replace(/^\//u, "") || name,
      };
      editor.insertBefore(createChipElement(chip, document, zh), editor.firstChild);
      placeCaretAtEnd(editor);
      emit();
      return;
    }
    dictationEditorRef.current?.beforeEdit();
    const chip = materializeChip(draft);
    if ((chip.kind === "github" || chip.kind === "git-commit" || chip.kind === "browser") && chip.reference) {
      for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip")) {
        const prior = parseChipPayload(element.dataset.chip ?? "");
        if (prior?.reference?.key !== chip.reference.key) continue;
        element.replaceWith(createChipElement({ ...chip, id: prior.id }, document, zh));
        editor.focus(); emit(); return;
      }
      const caret = savedCaret.current;
      if (caret && editor.contains(caret.commonAncestorContainer)) {
        editor.focus(); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(caret);
      }
    }
    if (chip.image) imagesRef.current.set(chip.id, chip.image);
    const element = createChipElement(chip, document, zh);
    if (file) mediaFiles.current.set(element, file);
    insertNodesAtCaret(editor, [element, document.createTextNode(" ")]);
    if (chip.kind === "skill" && !startsWord(element)) element.before(document.createTextNode(" "));
    emit();
  };

  const removeChip = (chipId: string): void => {
    const editor = editorRef.current;
    if (!editor || !removeChipById(editor, chipId)) return;
    emit();
  };

  const replaceChipImage = (chipId: string, nextImage: PromptImage): boolean => {
    const editor = editorRef.current;
    if (!editor || disabled) return false;
    for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-image")) {
      const parsed = parseChipPayload(element.dataset.chip ?? "");
      if (parsed?.id !== chipId) continue;
      if (parsed.path !== undefined) {
        const { path: _droppedPath, ...rest } = parsed;
        const nextChip: ComposerChip = { ...rest, label: defaultImageChipLabel(undefined, zh) };
        element.dataset.chip = chipPayload(nextChip);
        element.title = nextChip.label;
        renumberImageChips(editor, zh);
        syncChipTruncation(editor);
      }
      imagesRef.current.set(chipId, nextImage);
      emit();
      return true;
    }
    return false;
  };

  /* Dragged capsules land where the pointer is, not at the last caret. */
  const moveChipTo = (element: HTMLElement, point: { x: number; y: number }): HTMLElement | null => {
    const editor = editorRef.current;
    if (!editor || !editor.contains(element)) return null;
    const marker = document.createComment("move");
    dropRangeAt(editor, point).insertNode(marker);
    const spacer = element.nextSibling;
    const beside = marker.nextSibling === element || marker.previousSibling === element
      || (marker.previousSibling === spacer && spacer?.nodeType === Node.TEXT_NODE && spacer.textContent === " ");
    if (beside) { marker.remove(); return element; }
    dictationEditorRef.current?.beforeEdit();
    // Close the gap the capsule leaves: its own spacer, then one of two spaces meeting there.
    const previous = element.previousSibling;
    let next = element.nextSibling;
    if (next?.nodeType === Node.TEXT_NODE && next.textContent === " ") { const after = next.nextSibling; next.remove(); next = after; }
    element.remove();
    const openBefore = !previous || previous.nodeName === "BR" || (previous.nodeType === Node.TEXT_NODE && /\s$/u.test((previous as Text).data));
    if (openBefore && next?.nodeType === Node.TEXT_NODE && /^\s/u.test((next as Text).data)) {
      const text = next as Text;
      if (text.data.length === 1) text.remove(); else text.data = text.data.slice(1);
    }
    const at = document.createRange();
    at.setStartBefore(marker); at.collapse(true);
    marker.remove();
    insertNodesAtRange(editor, at, [element]);
    typeAfter(editor, element);
    emit();
    return element;
  };
  /** After a drop the user keeps typing right behind the capsule. */
  const typeAfter = (editor: HTMLElement, element: HTMLElement) => {
    editor.focus({ preventScroll: true });
    const next = element.nextSibling, selection = window.getSelection();
    if (next?.nodeType !== Node.TEXT_NODE || !selection) { placeCaretAfter(element); return; }
    const range = document.createRange();
    range.setStart(next, /^\s/u.test((next as Text).data) ? 1 : 0);
    range.collapse(true);
    selection.removeAllRanges(); selection.addRange(range);
  };
  const insertChipAt = (draft: Omit<ComposerChip, "id"> & { id?: string }, point: { x: number; y: number }): HTMLElement | null => {
    const editor = editorRef.current;
    if (!editor) return null;
    if (draft.sessionReference) {
      const existing = findSessionChip(editor, draft.sessionReference);
      if (existing) return moveChipTo(existing, point);
    }
    dictationEditorRef.current?.beforeEdit();
    const chip = materializeChip(draft);
    if (chip.image) imagesRef.current.set(chip.id, chip.image);
    const element = createChipElement(chip, document, zh);
    insertNodesAtRange(editor, dropRangeAt(editor, point), [element]);
    typeAfter(editor, element);
    emit();
    const reference = chip.sessionReference;
    if (!pureChat && nativeMentionsAvailable && reference?.nativeUrl && reference.matches?.length === 0 && reference.source?.targetId === sessionTargetId) {
      locateSessionChip(editor, element, reference.source);
    }
    return element;
  };
  const rootRef = useRef<HTMLDivElement | null>(null);
  const dropActions = useRef({ insertChipAt, moveChipTo, removeChip, disabled: !!disabled, onCapsuleDrag });
  dropActions.current = { insertChipAt, moveChipTo, removeChip, disabled: !!disabled, onCapsuleDrag };
  const dropTargetRef = useRef<ComposerDropTarget | null>(null);
  const dropDocumentId = dropTarget?.documentId, dropSessionId = dropTarget?.sessionId, dropEnabled = dropTarget !== undefined;
  const dropWorkspaceId = dropTarget?.fileScope?.workspaceId, dropExecutionTargetId = dropTarget?.fileScope?.targetId;
  useEffect(() => {
    const root = rootRef.current, editor = editorRef.current;
    if (!dropEnabled || !root || !editor) return;
    const element = root.closest<HTMLElement>(".composer") ?? root;
    const caret = document.createElement("span");
    caret.className = "cm-drop-caret";
    caret.setAttribute("aria-hidden", "true");
    root.append(caret);
    const target: ComposerDropTarget = {
      documentId: dropDocumentId, sessionId: dropSessionId, element, editor,
      fileScope: dropExecutionTargetId === undefined ? undefined : { targetId: dropExecutionTargetId, workspaceId: dropWorkspaceId },
      accepts: () => !dropActions.current.disabled && editor.isConnected,
      showCaret: point => {
        const box = caretBox(dropRangeAt(editor, point), editor), origin = root.getBoundingClientRect();
        caret.style.height = `${box.height}px`;
        caret.style.transform = `translate(${box.x - origin.left - 1}px, ${box.y - origin.top}px)`;
        caret.classList.add("is-visible");
        element.dataset.capsuleOver = "";
      },
      hideCaret: () => { caret.classList.remove("is-visible"); delete element.dataset.capsuleOver; },
      insertAt: (chip, point) => dropActions.current.insertChipAt(chip, point),
      moveTo: (chip, point) => dropActions.current.moveChipTo(chip, point),
      remove: chipId => dropActions.current.removeChip(chipId),
      chipOf: chip => {
        const payload = editor.contains(chip) ? parseChipPayload(chip.dataset.chip ?? "") : null;
        if (!payload) return null;
        const image = imagesRef.current.get(payload.id);
        return image ? { ...payload, image } : payload;
      },
    };
    dropTargetRef.current = target;
    const release = registerComposerDrop(target);
    return () => { release(); caret.remove(); if (dropTargetRef.current === target) dropTargetRef.current = null; };
  }, [document, dropEnabled, dropDocumentId, dropSessionId, dropExecutionTargetId, dropWorkspaceId]);
  const onCapsulePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    const target = dropTargetRef.current, drag = dropActions.current.onCapsuleDrag;
    if (!target || !drag || disabled || event.button !== 0 || chipRemoveTarget(event.target) !== null) return;
    const chip = (event.target as Element).closest<HTMLElement>(".cm-chip");
    if (!chip || !event.currentTarget.contains(chip) || chip.classList.contains("cm-chip-mode")) return;
    // No text selection or native drag from a capsule; a click still opens it.
    event.preventDefault();
    drag(event as PointerEvent<HTMLElement>, chip, target);
  };

  const enqueueAttachment = (work: (current: () => boolean) => Promise<boolean>): Promise<boolean> => {
    const epoch = attachmentEpoch.current;
    const current = () => attachmentEpoch.current === epoch;
    const next = (pendingAttachments.current ?? Promise.resolve(true)).then(() => current() ? work(current) : false).catch(cause => {
      if (current()) onError?.(cause instanceof Error ? cause.message : String(cause));
      return false;
    });
    pendingAttachments.current = next;
    void next.then(() => { if (pendingAttachments.current === next) pendingAttachments.current = null; });
    return next;
  };
  const mountLoadingChip = (
    editor: HTMLElement,
    kind: "image" | "video" | "audio" | "file",
    label: string,
  ): { element: HTMLSpanElement; controller: AbortController } => {
    const element = createLoadingChipElement(kind, label, document, zh);
    const controller = new AbortController();
    const spacer = document.createTextNode(" ");
    activeLoadsRef.current.set(element, { controller, spacer });
    dictationEditorRef.current?.beforeEdit();
    insertNodesAtCaret(editor, [element, spacer]);
    return { element, controller };
  };

  const finishLoadingChip = (element: HTMLSpanElement, replacement?: Node[]): void => {
    const spacer = activeLoadsRef.current.get(element)?.spacer;
    activeLoadsRef.current.delete(element);
    if (!element.isConnected) return;
    if (!replacement) {
      if (spacer?.data === " ") spacer.remove();
      element.remove();
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const node of replacement) fragment.append(node);
    const last = fragment.lastChild;
    // Replacing the chip preserves a caret in the spacer or in later prose.
    // Only repair a selection anchored directly on the loading element.
    const selection = document.getSelection();
    const atChip = selection?.anchorNode === element.parentNode && selection.anchorOffset === selection.focusOffset &&
      element.parentNode?.childNodes[selection.anchorOffset - 1] === element;
    element.replaceWith(fragment);
    if (atChip && last && editorRef.current?.contains(document.activeElement)) {
      const after = last.nextSibling;
      placeCaretAfter(after?.nodeType === Node.TEXT_NODE && after.textContent === " " ? after : last);
    }
  };

  const landChipIntoLoading = (
    loading: HTMLSpanElement,
    draft: Omit<ComposerChip, "id"> & { id?: string },
    file?: File,
  ): void => {
    const chip: ComposerChip = { ...draft, id: draft.id ?? newChipId() };
    if (chip.image) imagesRef.current.set(chip.id, chip.image);
    const chipElement = createChipElement(chip, document, zh);
    if (loading.isConnected) {
      if (file) mediaFiles.current.set(chipElement, file);
      finishLoadingChip(loading, [chipElement]);
      emit();
      return;
    }
    activeLoadsRef.current.delete(loading);
    insertChip(chip, file);
  };

  const readFiles = async (fileList: FileList | readonly File[], current: () => boolean): Promise<boolean> => {
    const files = Array.from(fileList);
    if (files.length === 0) return true;
    const resolved = workspaceId && executionTarget.id === null ? await resolveOsPaths(workspaceId, files) : new Map();
    if (!current()) return false;
    let skipped = 0;
    const editor = editorRef.current;
    for (const file of files) {
      const meta = resolved.get(file);
      // Main resolved the real kind by stat, so a folder named `foo.png` never
      // reaches the image branch; extension sniffing is only the fallback.
      if (meta ? meta.kind === "image" : isImageFile(file)) {
        const loading = editor
          ? mountLoadingChip(editor, "image", meta?.name || file.name || (zh ? "读取图片…" : "Loading image…"))
          : undefined;
        const image = await fileToPromptImage(file, loading ? {
          onProgress: percent => updateLoadingChipProgress(loading.element, percent),
          signal: loading.controller.signal,
        } : undefined).catch(() => null);
        if (loading?.controller.signal.aborted) {
          finishLoadingChip(loading.element);
          continue;
        }
        if (!current()) {
          if (loading) finishLoadingChip(loading.element);
          return false;
        }
        // Disk-backed images travel as @path. Preview bytes are optional: a
        // read failure must not drop the capsule. SVG is the exception: @path
        // would make the Runtime read it as text, so it always travels as
        // wire bytes ([图N]) and the Runtime rasterizes it for vision.
        if (image) {
          const svg = image.mimeType === "image/svg+xml";
          const draft: Omit<ComposerChip, "id"> = {
            kind: "image",
            label: meta && !svg ? meta.name : defaultImageChipLabel(undefined, zh),
            ...(meta && !svg ? { path: meta.path } : {}),
            image,
          };
          if (loading) landChipIntoLoading(loading.element, draft);
          else insertChip(draft);
          continue;
        }
        if (meta) {
          const draft: Omit<ComposerChip, "id"> = {
            kind: "image",
            label: meta.name,
            path: meta.path,
          };
          if (loading) landChipIntoLoading(loading.element, draft);
          else insertChip(draft);
          continue;
        }
        if (loading) finishLoadingChip(loading.element);
        skipped += 1;
        continue;
      }
      if (imageAccept) {
        skipped += 1;
        continue;
      }
      const media = isAudioFile(file) ? "audio" : isVideoFile(file) ? "video" : undefined;
      if (meta?.kind !== "dir" && media) {
        const audio = media === "audio";
        const label = audio ? (zh ? "音频1" : "Audio1") : (zh ? "视频1" : "Video1");
        const name = file.name || (audio ? "clip.wav" : "clip.mp4");
        const mediaChip = (link: string): Omit<ComposerChip, "id"> => ({
          kind: media, label, path: link, name, atom: { type: media, n: 1, link },
        });
        // A video may reference an existing local path. Audio bytes are always owned by this session.
        if (meta && !audio) {
          if (!current()) return false;
          insertChip(pureChat ? { kind: "file", label: meta.name, path: meta.path } : mediaChip(meta.path), file);
          continue;
        }
        if (previewMode) {
          if (!current()) return false;
          insertChip(mediaChip(`local://${name}`), file);
          continue;
        }
        const upload = audio ? importAudio : importAttachment;
        if (!upload || !editor) {
          onError?.(audio ? (zh ? "请连接支持音频附件的 Runtime。" : "Connect a Runtime with audio attachment support.")
            : (zh ? "请连接支持视频附件的 Runtime。" : "Connect a Runtime with video attachment support."));
          return false;
        }
        const loading = mountLoadingChip(editor, media, name);
        const { signal } = loading.controller;
        try {
          const data = await fileToBase64(file, {
            onProgress: percent => updateLoadingChipProgress(loading.element, Math.round(percent * 0.5)), signal,
          });
          if (signal.aborted) { finishLoadingChip(loading.element); continue; }
          if (!current()) { finishLoadingChip(loading.element); return false; }
          const imported = await upload(name, data, {
            onProgress: percent => updateLoadingChipProgress(loading.element, 50 + Math.round(percent * 0.5)), signal,
          });
          if (signal.aborted) { finishLoadingChip(loading.element); continue; }
          if (!current()) { finishLoadingChip(loading.element); return false; }
          landChipIntoLoading(loading.element, mediaChip(imported.uri), file);
          continue;
        } catch (cause) {
          finishLoadingChip(loading.element);
          if (signal.aborted) continue;
          if (!current()) return false;
          onError?.(cause instanceof Error ? cause.message : (zh ? "媒体导入失败" : "Media import failed"));
          return false;
        }
      }
      if (meta) {
        if (!current()) return false;
        insertChip({
          kind: meta.kind === "dir" ? "dir" : "file",
          label: meta.name,
          path: meta.path,
        });
        continue;
      }
      skipped += 1;
    }
    if (skipped > 0) {
      onError?.(imageAccept ? (zh ? "此处只能附加图片。" : "Only images can be attached here.")
        : executionTarget.id !== null
        ? (zh
            ? "SSH 工作区可以直接附加图片、音频或视频；普通文件请通过 @ 选择远端文件，本机文件尚不支持上传。"
            : "SSH workspaces can attach images, audio or video directly. Use @ to select remote files, as uploading local files is not supported yet.")
        : workspaceId
          ? (zh
              ? "有些文件读不到，未添加为胶囊：可能已被移动或是快捷方式。"
              : "Some files could not be read and were not attached: they may have been moved or are shortcuts.")
          : (zh
              ? "当前环境无法解析磁盘路径，仅能附加图片、音频和视频。"
              : "Disk paths cannot be resolved here; only images, audio and video can be attached."));
    }
    return skipped === 0;
  };
  const ingestFiles = (files: FileList | readonly File[]) => {
    const captured = Array.from(files);
    return enqueueAttachment(current => readFiles(captured, current));
  };

  useEffect(() => {
    setPreview((current) => {
      if (current === null) return null;
      const live = thumbs.find((thumb) => thumb.id === current.id);
      return live ?? null;
    });
    setAnnotatingId((current) => (current !== null && thumbs.some((thumb) => thumb.id === current) ? current : null));
  }, [thumbs]);

  useEffect(() => {
    const editor = editorRef.current;
    if (editor) {
      renumberImageChips(editor, zh);
      renumberAtomChips(editor, zh);
      for (const element of editor.querySelectorAll<HTMLElement>(".cm-chip-secret")) {
        const chip = parseChipPayload(element.dataset.chip ?? "");
        if (!chip) continue;
        const label = localizedAtomChipLabel(chip, zh);
        element.dataset.chip = chipPayload({ ...chip, label });
        relabelChipElement(element, label, zh);
      }
      refreshSessionChips(editor);
      chipSignatureRef.current = chipSignature(editor);
      imageChipKeyRef.current = imageChipKey(snapshotOf(editor, imagesRef.current));
      syncChipTruncation(editor);
    }
    setThumbs(current => current.map(thumb => ({ ...thumb, label: localizeImageChipLabel(thumb.label, zh) })));
    setPastePreview(current => current ? { ...current, label: `${zh ? "粘贴" : "Paste"}${current.atom.n}` } : undefined);
  }, [zh, nativeMentionsAvailable, sessionTargetId, sessionWorkspaceId]);

  useLayoutEffect(() => {
    if (previousKind.current === sessionKind) return;
    previousKind.current = sessionKind;
    excerptAttempts.current = new WeakMap();
    const editor = editorRef.current;
    if (!editor) return;
    refreshSessionChips(editor);
    emit();
  }, [sessionKind]);

  /* Capsule truncation depends on the editor's content width; typing only moves
     the height. A width-only ResizeObserver re-measures when the box actually
     changes (window resize, scrollbar appearing) without reading layout on the
     keystroke path, which is where the per-character measurement used to be. */
  useEffect(() => {
    const editor = editorRef.current;
    if (editor === null || typeof ResizeObserver === "undefined") return undefined;
    let width = editor.clientWidth;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width ?? editor.clientWidth;
      if (Math.abs(next - width) < 0.5) return;
      width = next;
      scheduleTruncation();
    });
    observer.observe(editor);
    return () => observer.disconnect();
  }, [scheduleTruncation]);

  const resetTransientInput = () => {
    releaseAttachments();
    secretScopeRef.current.version++;
    setSecretNaming(undefined);
    setSecretPasteFailed(false);
    setGithubPreview(undefined);
    setPastePreview(undefined);
    setSessionPreview(undefined);
    setPreview(null);
    setAnnotatingId(null);
    savedCaret.current = null;
    composingRef.current = false;
    plainPasteRef.current = false;
    setMention(null);
    setCandidates([]);
    setSelection(undefined);
    slashMenu.reset();
    dictationEditorRef.current?.invalidate();
    dictationKeyboardRef.current?.bindingChanged();
    setDictationSpanActive(false);
    if (fileRef.current) fileRef.current.value = "";
  };
  useLayoutEffect(() => {
    committedOwner.current = ownerToken;
    if (ownerKey === undefined) return;
    resetTransientInput();
    dictationBindingRef.current = dictation;
    setDictationBindingActive(Boolean(dictation?.active));
    committingDictationRef.current = false;
    const editor = editorRef.current;
    if (!editor) return;
    imagesRef.current.clear();
    writeDoc(editor, (ownerDraft ?? emptySnapshot()).doc, imagesRef.current, zh);
    editor.toggleAttribute("data-literal", !!ownerDraft?.doc.literal);
    refreshSessionChips(editor);
    emit(false);
  }, [ownerKey]);
  useEditorFocus(editorRef, ownerKey, focusDestination);

  const insertFileContext = async (input: ContextInsert, ownsDestination: () => boolean): Promise<InsertOutcome> => {
    const editor = editorRef.current;
    if (!editor || !ownsDestination()) return "cancelled";
    if (insertionDisabled.current || composingRef.current) return "blocked";
    const point = captureInsertion(editor, savedCaret.current);
    const revision = draftRevision.current;
    const scope = secretScopeRef.current;
    const current = () => committedOwner.current === ownerToken && editorRef.current === editor && editor.isConnected
      && !insertionDisabled.current && !composingRef.current && draftRevision.current === revision
      && point.current(savedCaret.current) && ownsDestination();
    const insert = (chip: ComposerChip, suffix?: string): InsertOutcome => {
      if (!current()) return "cancelled";
      const element = createChipElement(chip, editor.ownerDocument, zh);
      const tail = suffix ? editor.ownerDocument.createTextNode(suffix) : undefined;
      dictationEditorRef.current?.beforeEdit();
      insertNodesAtRange(editor, point.range, tail ? [element, tail] : [element]);
      emit();
      editor.focus();
      placeCaretAfter(tail ?? element);
      return "inserted";
    };
    if (input.kind === "location") {
      const { path, label, lines } = input;
      const suffix = lines ? " L" + lines[0] + (lines[1] === lines[0] ? "" : "-L" + lines[1]) : undefined;
      return insert({ id: newChipId(), kind: /\.(png|jpe?g|gif|webp)$/iu.test(path) ? "image" : "file", label, path }, suffix);
    }
    let outcome: InsertOutcome = "cancelled";
    await enqueueAttachment(async valid => {
      const active = () => valid() && current() && (!scope.channel || secretScopeRef.current.version === scope.version);
      if (!active()) return false;
      const online = !previewMode && secrets !== false;
      const protectedText = await protectSelection(input, zh, active, online ? scope.channel : undefined,
        online ? prepareSecretsRef.current : undefined);
      if (typeof protectedText === "string") { outcome = protectedText; return false; }
      const { content, channel } = protectedText;
      const latest = secretScopeRef.current.channel;
      if (!active() || latest && (channel?.sessionId !== latest.sessionId || channel.client !== latest.client)) return false;
      outcome = insert({ id: newChipId(), kind: "paste", label: zh ? "粘贴1" : "Paste1",
        atom: { type: "paste", n: 1, content, wrapped: false },
        ...(channel && { sessionRef: { sessionId: channel.sessionId } }) });
      return outcome === "inserted";
    });
    return outcome;
  };

  useImperativeHandle(ref, () => guardedComposerHandle({
    setDictationBinding(binding) {
      dictationBindingRef.current = binding;
      const nextActive = Boolean(binding?.active);
      setDictationBindingActive((prev) => (prev === nextActive ? prev : nextActive));
      dictationKeyboardRef.current?.bindingChanged();
    },
    beginDictation(id) {
      if (disabled) return false;
      const ok = dictationEditorRef.current?.begin(id) ?? false;
      if (ok) setDictationSpanActive(true);
      return ok;
    },
    updateDictation(id, committedText, partialText) {
      dictationEditorRef.current?.update(id, committedText, partialText);
    },
    commitDictation(id, text) {
      committingDictationRef.current = true;
      try {
        const result = dictationEditorRef.current?.commit(id, text) ?? { applied: false, unchanged: false };
        setDictationSpanActive(false);
        if (result.applied) emit();
        return result;
      } finally {
        committingDictationRef.current = false;
      }
    },
    cancelDictation(id) {
      dictationEditorRef.current?.cancel(id);
      setDictationSpanActive(false);
    },
    focus(options) {
      editorRef.current?.focus(options);
    },
    clear() {
      resetTransientInput();
      const editor = editorRef.current;
      if (!editor) return;
      dictationEditorRef.current?.invalidate();
      setDictationSpanActive(false);
      imagesRef.current.clear();
      editor.replaceChildren();
      emit();
    },
    getSnapshot() {
      const editor = editorRef.current;
      if (!editor) return emptySnapshot();
      return snapshotOf(editor, imagesRef.current);
    },
    setSnapshot(snapshot, options) {
      resetTransientInput();
      const editor = editorRef.current;
      if (!editor) return;
      dictationEditorRef.current?.invalidate();
      setDictationSpanActive(false);
      imagesRef.current.clear();
      writeDoc(editor, snapshot.doc, imagesRef.current, zh);
      editor.toggleAttribute("data-literal", !!snapshot.doc.literal);
      refreshSessionChips(editor);
      emit();
      if (!options?.preserveFocus || editor.ownerDocument.activeElement === editor) placeCaretAtEnd(editor);
    },
    insertChip,
    insertFileContext,
    insertText: text => insertAtSavedCaret(text, false),
    insertHistoryText: text => insertAtSavedCaret(text, true),
    removeSkillChip(name) {
      const editor = editorRef.current;
      if (!editor || !removeDraftSkill(editor, name)) return;
      setMention(null);
      emit();
    },
    openFilePicker() {
      fileRef.current?.click();
    },
    attachmentsPending: () => pendingAttachments.current !== null,
    async waitForAttachments() {
      const epoch = attachmentEpoch.current;
      let pending = pendingAttachments.current;
      while (pending) {
        if (!await pending || attachmentEpoch.current !== epoch) return false;
        if (pendingAttachments.current === pending) return true;
        pending = pendingAttachments.current;
      }
      return attachmentEpoch.current === epoch;
    },
    openMention(trigger: "@" | "^") {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      insertNodesAtCaret(editor, [document.createTextNode(trigger)]);
      emit();
      setMention({ trigger, query: "" });
    },
    openCommandMenu() {
      if (editorRef.current) slashMenu.toolbar(snapshotOf(editorRef.current, imagesRef.current));
    },
    isEmpty() {
      return editorRef.current ? editorIsEmpty(editorRef.current) : true;
    },
  }, () => committedOwner.current === ownerToken));

  const namedSecretSearch = !dialogFiles && mention?.trigger === "@" && mentionScope(mention.query) === "secrets"
    ? mentionSearch(mention.query).toLowerCase() : undefined;
  const connectForNamedSecrets = namedSecretSearch !== undefined && pureChat && !previewMode && !secretChannel
    && !!dropTarget?.sessionId && !!prepareSecrets;
  useEffect(() => {
    if (!connectForNamedSecrets) return;
    const connection = new AbortController();
    setSecretMentionConnectionFailed(false);
    void prepareSecretsRef.current?.(connection.signal).catch(() => {
      if (!connection.signal.aborted) setSecretMentionConnectionFailed(true);
    });
    return () => connection.abort();
  }, [connectForNamedSecrets, dropTarget?.sessionId, ownerToken]);

  // Only a different search or data source resets the list. A refreshed loader
  // can replace the same rows in place while the user is scrolling.
  const trigger = mention?.trigger;
  const query = mention?.query;
  useLayoutEffect(() => {
    setSelection(undefined);
    setCandidates(previous => previous.length ? [] : previous);
  }, [trigger, query, sessionKind, sessionWorkspaceId, sessionTargetId, dropTarget?.sessionId, previewMode, zh]);

  useEffect(() => {
    if (namedSecretSearch === undefined) return;
    const show = (rows: readonly NamedSecretMeta[]) => {
      setCandidates(rows.filter(row => row.id.toLowerCase().includes(namedSecretSearch)).slice(0, 12)
        .map(row => ({ kind: "secret", category: "secrets", id: `secret:${row.id}`, name: row.id, label: `@s:${row.id}`, detail: zh ? "命名秘密" : "Named secret" })));
    };
    if (previewMode) { show(previewNamedSecrets()); return; }
    setCandidates([]);
    if (!secretChannel) return;
    let cancelled = false;
    void secretChannel.client.query("secrets.listMeta", { sessionId: secretChannel.sessionId, optIn: true }).then(result => {
      if (!cancelled) show(result.entries);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [namedSecretSearch, secretChannel, previewMode, zh]);

  useEffect(() => {
    if (namedSecretSearch !== undefined || !trigger || trigger === "/" || query === undefined || !loadMentions) return;
    let cancelled = false;
    void loadMentions(trigger, query).then(items => {
      if (!cancelled) setCandidates(orderMentionCandidates(items));
    }).catch(() => { if (!cancelled) setCandidates([]); });
    return () => { cancelled = true; };
  }, [trigger, query, loadMentions, namedSecretSearch, sessionKind, sessionWorkspaceId, sessionTargetId, dropTarget?.sessionId, previewMode, zh]);

  const changeMentionScope = (scope: MentionScope | undefined, shortcut?: string) => {
    const editor = editorRef.current;
    if (!editor || !mention || mention.trigger === "/") return;
    const at = mentionAtCaret(editor) ?? findMentionToken(editor, mention.query, mention.trigger);
    if (!at) return;
    const query = shortcut ?? (scope && !(pureChat && scope === "files") ? scopedMentionQuery(scope, mention.query) : mentionSearch(mention.query));
    at.textNode.replaceData(at.start, at.end - at.start, `@${query}`);
    const range = document.createRange();
    range.setStart(at.textNode, at.start + query.length + 1);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    emit(); setMention({ trigger: "@", query });
  };

  const acceptMention = (item: MentionCandidate, remove = false): void => {
    const editor = editorRef.current;
    if (!editor) return;
    if (mention?.trigger === "/") {
      const at = skillAtCaret(editor);
      if (!at || at.query !== mention.query) { setMention(null); return; }
      const name = item.name ?? item.label;
      const added = skills.names.has(name);
      replaceSkillQuery(editor, at.range, added ? undefined : name, zh);
      if (remove && added) removeDraftSkill(editor, name);
      setMention(null);
      emit();
      return;
    }
    // Namespace shortcut rows jump straight into that scope without closing the palette.
    if (item.namespaceShortcut && item.category) {
      changeMentionScope(item.category, item.insertText?.replace(/^@/u, ""));
      return;
    }
    // Toolbar `@` often leaves the caret outside the token; still fold `@` into the capsule.
    const at = mentionAtCaret(editor) ?? (mention ? findMentionToken(editor, mention.query, mention.trigger) : null);
    if (item.kind === "skill" && skills.names.has(item.name ?? item.label)) {
      if (at) clearMention(at);
      if (remove) removeDraftSkill(editor, item.name ?? item.label);
      setMention(null);
      emit();
      return;
    }
    // Native directory drill-down (`appendSpace: false`) keeps `@dir/` open for continuous completion.
    if (item.kind === "dir" && item.appendSpace === false && item.insertText && at) {
      const token = item.insertText.startsWith("@") ? item.insertText : `@${item.insertText}`;
      at.textNode.replaceData(at.start, at.end - at.start, token);
      const range = document.createRange();
      range.setStart(at.textNode, at.start + token.length);
      range.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      emit();
      setMention({ trigger: "@", query: token.slice(1) });
      return;
    }
    if (item.kind === "session" && (item.sessionReference || item.atom?.type === "mention")) {
      const nativeUrl = item.sessionReference?.nativeUrl ?? (item.atom?.type === "mention" ? item.atom.url : undefined);
      if (!nativeUrl) return;
      const sessionId = parseSessionUri(nativeUrl);
      if (!sessionId) return;
      const source = item.sessionReference?.source ?? (sessionWorkspaceId
        ? { targetId: sessionTargetId, workspaceId: sessionWorkspaceId as SessionReferenceSource["workspaceId"] } : undefined);
      const reference: SessionReference = item.sessionReference ?? { sessionId, nativeUrl, source, title: item.label !== nativeUrl ? item.label : undefined, messages: [] };
      if (findSessionChip(editor, reference)) {
        if (at) clearMention(at);
      } else {
        const element = createChipElement(buildSessionChip(reference), document, zh);
        if (at) replaceMention(at, element);
        else insertNodesAtCaret(editor, [element, document.createTextNode(" ")]);
        if (item.sessionReference && source && !pureChat) {
          locateSessionChip(editor, element, source);
        } else if (!pureChat && !item.sessionReference && (!source || previewMode)) {
          // Native completion is scoped to its own Runtime.
          locateSessionChip(editor, element, { targetId: sessionTargetId, workspaceId: sessionWorkspaceId });
        }
      }
      setMention(null);
      emit();
      return;
    }
    const chip: ComposerChip = {
      id: newChipId(),
      kind: item.kind,
      ...(item.atom ? { atom: item.atom } : {}),
      ...(item.capability ? { capability: item.capability } : {}),
      label: item.label,
      ...(item.kind === "secret" ? { secretAtom: { kind: "secret" as const, id: item.name ?? item.label.slice(3) }, ...(secretChannel ? { sessionRef: { sessionId: secretChannel.sessionId } } : {}) } : {}),
      ...(item.path === undefined ? {} : { path: item.path }),
      ...(item.name === undefined ? {} : { name: item.name }),
    };
    const el = createChipElement(chip, document, zh);
    if (at) replaceMention(at, el);
    else insertNodesAtCaret(editor, [el, document.createTextNode(" ")]);
    if (chip.kind === "skill" && !startsWord(el)) el.before(document.createTextNode(" "));
    setMention(null);
    emit();
  };

  const insertModeChip = (name: string): void => {
    insertChip({ kind: "mode", label: name, name });
  };

  keyboardBlockedRef.current = !!disabled || !!mention || commandOpen;

  const refreshMention = (typing = false): void => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    if (typing && skillLoader && editor.textContent?.includes("/skill:")) {
      const skill = skillAtCaret(editor);
      if (skill) {
        setMention({ trigger: "/", query: skill.query });
        return;
      }
    }
    const at = mentionAtCaret(editor);
    setMention(at && (!dialogFiles || at.trigger === "@") ? { trigger: at.trigger, query: at.query } : null);
    slashMenu.updateCaret();
  };

  const dictationActive = Boolean(dictation?.active) || dictationBindingActive || dictationSpanActive;
  const predictionState = useWordPrediction(editorRef, prediction, !!disabled || !!mention || commandOpen || dictationActive);

  const onInput = (_event: FormEvent<HTMLDivElement>): void => {
    if (committingDictationRef.current) return;
    emit(true, true);
    refreshMention(true);
  };

  const latestSessionEditor = useRef({ buildSessionChip, emit, refreshMention, zh, pureChat });
  latestSessionEditor.current = { buildSessionChip, emit, refreshMention, zh, pureChat };

  const populateSessionExcerpts = (editor: HTMLElement, element: HTMLElement, reference: SessionReference) => {
    const source = reference.source;
    if (!lookupSessions || reference.messages.length || !source && (!reference.nativeUrl || (reference.matches?.length ?? 0) > 1)) return;
    const key = source ? sessionSourceKey(source) : reference.sessionId;
    if (excerptAttempts.current.get(element) === key) return;
    excerptAttempts.current.set(element, key);
    const access = lookupSessions;
    void enqueueAttachment(async current => {
      if (!latestSessionEditor.current.pureChat || !editor.contains(element)) return true;
      const scope = source ?? { targetId: sessionTargetId };
      const located = source?.sessionId ? reference
        : mergeLocatedSessionReference(reference, await access.locate(reference.sessionId, scope).catch(() => []));
      if (!current() || !latestSessionEditor.current.pureChat || !editor.contains(element)) return true;
      const target = located.source;
      const messages = target && access.available(target)
        ? await access.read(located.sessionId, target, latestSessionEditor.current.zh, new AbortController().signal).catch(() => [])
        : [];
      if (!current() || !latestSessionEditor.current.pureChat || !editor.contains(element)) return true;
      const chip = parseChipPayload(element.dataset.chip ?? "");
      const active = chip?.sessionReference;
      if (!active || active.messages.length || (active.source ? sessionSourceKey(active.source) : active.sessionId) !== key) return true;
      if (located === reference && !messages.length) return true;
      if (target) excerptAttempts.current.set(element, sessionSourceKey(target));
      const latest = latestSessionEditor.current;
      element.dataset.chip = chipPayload(latest.buildSessionChip({ ...located, messages }, chip.id));
      latest.emit();
      return true;
    });
  };

  const locateForPaste = (editor: HTMLElement, sessionId: string, scope: SessionReferenceScope | undefined,
    apply: (matches: readonly SessionReferenceSource[]) => void,
  ) => {
    if (!lookupSessions) return;
    const lookup = lookupSessions;
    void enqueueAttachment(async current => {
      const matches = await lookup.locate(sessionId, scope);
      if (!current() || editorRef.current !== editor) return false;
      apply(matches);
      return true;
    });
  };

  const locateSessionChip = (editor: HTMLElement, element: HTMLElement, scope?: SessionReferenceScope) => {
    const initial = parseChipPayload(element.dataset.chip ?? "")?.sessionReference;
    if (!initial) return;
    locateForPaste(editor, initial.sessionId, scope, matches => {
      if (!editor.contains(element)) return;
      // An item supplied by this Runtime's picker remains valid even if the Host hasn't indexed it.
      if (scope && !matches.length && initial.matches === undefined) return;
      const chip = parseChipPayload(element.dataset.chip ?? "");
      if (!chip?.sessionReference) return;
      const reference = mergeLocatedSessionReference(chip.sessionReference, matches);
      const latest = latestSessionEditor.current;
      if (findSessionChip(editor, reference, element)) element.remove();
      else element.dataset.chip = chipPayload(latest.buildSessionChip(reference, chip.id));
      latest.emit();
    });
  };

  const pasteSessionId = (editor: HTMLDivElement, text: string): boolean => {
    if (!lookupSessions) return false;
    const trimmed = text.trim();
    const uriId = parseSessionUri(trimmed);
    const sessionId = uriId ?? trimmed;
    const copied = uriId ? undefined : lookupSessions.copiedIdentity(sessionId);
    if (!uriId && !copied && !isSessionIdCandidate(sessionId)) return false;
    const reference: SessionReference = { sessionId, nativeUrl: uriId ? trimmed : `session://${sessionId}`, messages: [] };
    const pasted = document.createTextNode(text);
    dictationEditorRef.current?.beforeEdit();
    insertNodesAtCaret(editor, [pasted]);
    emit();
    refreshMention();
    const replace = (resolved: SessionReference) => {
      if (!editor.contains(pasted) || pasted.data !== text) return;
      const latest = latestSessionEditor.current;
      if (findSessionChip(editor, resolved)) { pasted.remove(); latest.emit(); return; }
      const selection = window.getSelection();
      const atPaste = selection?.isCollapsed && (selection.anchorNode === pasted || selection.anchorNode?.childNodes[selection.anchorOffset - 1] === pasted);
      const element = createChipElement(latest.buildSessionChip(resolved), document, latest.zh);
      const space = document.createTextNode(" ");
      pasted.replaceWith(element, space);
      if (atPaste) placeCaretAfter(space);
      latest.emit();
      latest.refreshMention();
      return element;
    };
    if (uriId || copied?.source) {
      // Explicit links can be inserted immediately, but cannot go native before the source is known.
      const source = copied?.source;
      const element = replace({ ...reference, source, matches: [] });
      if (!pureChat && element && (!source || (nativeMentionsAvailable && source.targetId === sessionTargetId))) locateSessionChip(editor, element, source);
    } else {
      locateForPaste(editor, sessionId, undefined, matches => {
        // An unknown bare UUID may be unrelated prose.
        if (matches.length) replace(mergeLocatedSessionReference(reference, matches));
      });
    }
    return true;
  };

  const insertContent = (editor: HTMLDivElement, nodes: readonly ComposerNode[]) => {
    const inserted = insertComposerDoc(editor, nodes, zh, imagesRef.current, chip => {
      const ref = chip.sessionReference;
      return lookupSessions && ref?.nativeUrl && !ref.source ? buildSessionChip({ ...ref, matches: [] }, chip.id) : materializeChip(chip);
    });
    if (lookupSessions && !pureChat) {
      for (const { chip, element } of inserted) {
        if (chip.sessionReference?.nativeUrl && !chip.sessionReference.source) locateSessionChip(editor, element);
      }
    }
    return inserted;
  };

  const insertSerializedText = (editor: HTMLDivElement, text: string, history = false): void => {
    const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    if (history) insertContent(editor, parseSessionText(normalized, zh));
    else if (hasSerializedReference(normalized)) insertContent(editor, parseFramedReferences(normalized, zh));
    else insertPlainText(editor, normalized);
  };

  const insertAtSavedCaret = (text: string, history: boolean): void => {
    const editor = editorRef.current;
    if (!editor || disabled || !text) return;
    editor.focus();
    const caret = savedCaret.current, selection = window.getSelection();
    if (caret && editor.contains(caret.commonAncestorContainer)) { selection?.removeAllRanges(); selection?.addRange(caret); }
    else if (!selection?.rangeCount || !editor.contains(selection.anchorNode)) placeCaretAtEnd(editor);
    dictationEditorRef.current?.beforeEdit();
    insertSerializedText(editor, text, history);
    emit();
    refreshMention();
  };

  /* Rich paste keeps the source order: text runs as Markdown, images as capsules.
     Bytes stay in this editor's image map, never in the client reducer. */
  const insertRich = (editor: HTMLDivElement, rich: RichPaste, fills: ReadonlyArray<PromptImage | null>): void => {
    dictationEditorRef.current?.beforeEdit();
    for (const part of rich.parts) {
      if (part.kind === "text") { insertPlainText(editor, part.text); continue; }
      const image = part.image ?? (part.slot === undefined ? null : fills[part.slot] ?? null);
      if (image) insertChip({ kind: "image", label: defaultImageChipLabel(undefined, zh), image });
      else if (part.alt) insertPlainText(editor, `[${part.alt}]`);
    }
    emit();
    refreshMention();
  };
  const pasteRich = (editor: HTMLDivElement, rich: RichPaste, files: readonly File[]): void => {
    // Nothing to read from clipboard files: insert at the caret now, like a plain paste.
    if (rich.slots === 0) { insertRich(editor, rich, []); return; }
    const selection = window.getSelection();
    const pasteRange = selection?.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)
      ? selection.getRangeAt(0).cloneRange() : null;
    void enqueueAttachment(async current => {
      const fills: Array<PromptImage | null> = [];
      for (let slot = 0; slot < rich.slots; slot += 1) {
        const file = files[slot];
        fills.push(file ? await fileToPromptImage(file).catch(() => null) : null);
        if (!current()) return false;
      }
      const target = editorRef.current;
      if (target !== editor) return false;
      if (pasteRange && editor.contains(pasteRange.commonAncestorContainer)) {
        const liveSelection = window.getSelection();
        liveSelection?.removeAllRanges(); liveSelection?.addRange(pasteRange);
      }
      insertRich(target, rich, fills);
      return true;
    });
  };

  const askPaste = (prompt: PastePrompt) => new Promise<PasteChoice>(resolve => {
    const pending = {
      ...prompt,
      resolve: (choice: PasteChoice) => {
        if (largePasteRef.current !== pending) return;
        largePasteRef.current = undefined;
        setLargePaste(undefined);
        resolve(choice);
      },
    };
    largePasteRef.current = pending;
    setLargePaste(pending);
  });

  const insertRichTextDoc = (
    editor: HTMLDivElement,
    richText: readonly RichTextPart[],
    options: { sessionId?: string; images?: readonly PromptImage[]; plainOnly: boolean; original?: string },
  ): void => {
    const doc = richTextToComposerDoc(richText, {
      ...(options.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options.images ? { images: options.images } : {}),
      zh,
      parseReferences: !options.plainOnly,
    });
    dictationEditorRef.current?.beforeEdit();
    const inserted = insertContent(editor, doc.nodes);
    const secret = inserted.find(({ chip }) => chip.secretAtom?.ephemeral)?.chip;
    emit();
    refreshMention();
    // "Not a secret" is offered only when the whole paste became one chip, so
    // undoing it puts back exactly what was pasted and nothing else.
    const wholePaste = options.original !== undefined && inserted.length === 1 && doc.nodes.length === 1;
    if (secret?.secretAtom) setSecretNaming({ chipId: secret.id, atom: secret.secretAtom, ...(wholePaste ? { original: options.original } : {}) });
  };

  const insertPasteChip = (
    editor: HTMLDivElement,
    content: readonly RichTextPart[],
    wrapped: boolean,
    sessionId?: string,
  ): void => {
    dictationEditorRef.current?.beforeEdit();
    const chip: ComposerChip = {
      id: newChipId(),
      kind: "paste",
      label: zh ? "粘贴1" : "Paste1",
      atom: { type: "paste", n: 1, content, wrapped },
      ...(sessionId ? { sessionRef: { sessionId } } : {}),
    };
    insertNodesAtCaret(editor, [createChipElement(chip, document, zh), document.createTextNode(" ")]);
    emit();
    refreshMention();
  };

  const editPaste = (id: string, edited: string) => enqueueAttachment(async current => {
    const text = editedSelectionText(edited, zh);
    let channel = secretScopeRef.current.channel;
    let content: readonly RichTextPart[] = [text];
    if (!previewMode && secrets !== false) {
      try {
        // Warm local edits are already checked by the Runtime. Only load the
        // browser scanner when we cannot send the edit there unconditionally.
        const preflight = !channel || !!remotePaste || text.length > PASTE_DETECTION_LIMIT;
        const localHit = preflight && await pasteNeedsSecrets(text, null);
        if (!current()) return false;
        if (!channel && localHit) channel = secretScopeRef.current.channel ?? await prepareSecrets?.();
        if (!current()) return false;
        if (localHit || !remotePaste) {
          const checked = await protectLargePaste(text, localHit, channel);
          if (checked) content = checked.safe;
        }
      } catch { return false; }
    }
    const editor = editorRef.current;
    const owner = secretScopeRef.current.channel;
    if (!current() || !editor || (owner && (channel?.sessionId !== owner.sessionId || channel.client !== owner.client))) return false;
    const target = findPasteChip(editor, id);
    if (!target) return false;
    const { n, wrapped } = target.atom;
    dictationEditorRef.current?.beforeEdit();
    target.element.dataset.chip = chipPayload({
      id, kind: "paste", label: target.chip.label,
      atom: { type: "paste", n, content, ...(wrapped !== undefined && { wrapped }) },
      ...(channel && { sessionRef: { sessionId: channel.sessionId } }),
    });
    emit();
    return true;
  });

  // The dialog or upload can outlive a language switch on the same draft.
  const pasteActions = { insertPasteChip, insertRichTextDoc, landChipIntoLoading, zh, onError };
  const latestPasteActions = useRef(pasteActions);
  latestPasteActions.current = pasteActions;

  const applyLargePaste = async (
    editor: HTMLDivElement,
    plan: LargePastePlan,
    restorePasteCaret: () => Range | undefined,
    current: () => boolean,
  ): Promise<boolean> => {
    const prepare = prepareSecrets && !previewMode && secrets !== false ? async () => {
      const prepared = await prepareSecrets();
      const owner = secretScopeRef.current.channel;
      if (owner && (owner.client !== prepared.client || owner.sessionId !== prepared.sessionId)) return undefined;
      return prepared;
    } : undefined;
    const result = await resolveLargePaste(plan, {
      remote: remotePaste,
      canFile: !pureChat && (previewMode || !!importPaste),
      channel: previewMode ? undefined : secretChannel,
      prepare,
      current,
      ask: askPaste,
    }).catch(cause => {
      if (current() && !pasteAborted(cause)) setSecretPasteFailed(true);
    });
    if (!current() || editorRef.current !== editor || !result) return false;
    const { choice, safe, sessionId } = result;
    const normalized = plan.text;
    const actions = latestPasteActions.current;
    const range = restorePasteCaret();
    if (choice === "wrapped" || choice === "inline") {
      actions.insertPasteChip(editor, safe ?? [normalized], choice === "wrapped", sessionId);
      return true;
    }
    if (choice === "editable") {
      if (safe) {
        actions.insertRichTextDoc(editor, safe, { ...(sessionId ? { sessionId } : {}), plainOnly: false });
      } else {
        dictationEditorRef.current?.beforeEdit();
        insertSerializedText(editor, normalized);
        emit();
        refreshMention();
      }
      return true;
    }
    if (choice !== "file" || safe) return false;
    if (previewMode) {
      const next = ++demoPasteCounterRef.current;
      dictationEditorRef.current?.beforeEdit();
      insertPlainText(editor, `local://paste-${next}.md `);
      emit();
      refreshMention();
      return true;
    }
    if (!importPaste) return false;
    const insertion = captureInsertion(editor, range ?? null);
    const loading = createLoadingChipElement("file", actions.zh ? "保存为会话文件…" : "Saving session file…", document, actions.zh);
    const controller = new AbortController();
    activeLoadsRef.current.set(loading, { controller });
    // Preparation can ask for a worktree. Keep the selected draft intact, even
    // while uploading: the progress marker needs neither a deletion nor a space.
    let mounted = false;
    const active = () => current() && editorRef.current === editor && !controller.signal.aborted && (!mounted || editor.contains(loading));
    controller.signal.onabort = () => {
      if (current() && editorRef.current === editor && document.activeElement === editor) restorePasteCaret();
    };
    const onProgress = (percent: number) => {
      if (!active()) return;
      if (!mounted) {
        insertion.range.insertNode(loading);
        if (document.activeElement === editor) placeCaretAfter(loading);
        mounted = true;
      }
      updateLoadingChipProgress(loading, percent);
    };
    let uri: string | undefined;
    try {
      if (importPaste === importAttachment) onProgress(0);
      uri = (await importPaste("paste.md", textToBase64(normalized), { onProgress, signal: controller.signal })).uri;
    } catch (cause) {
      if (pasteAborted(cause)) controller.abort();
    }
    if (!active()) { finishLoadingChip(loading); return false; }
    if (!mounted) onProgress(0);
    dictationEditorRef.current?.beforeEdit();
    range?.deleteContents();
    if (!/^\s/u.test(loading.nextSibling?.textContent ?? "")) loading.after(document.createTextNode(" "));
    if (uri !== undefined) {
      finishLoadingChip(loading, [document.createTextNode(uri)]);
      emit();
      refreshMention();
    } else {
      const latest = latestPasteActions.current;
      latest.landChipIntoLoading(loading, {
        kind: "paste", label: latest.zh ? "粘贴1" : "Paste1", atom: { type: "paste", n: 1, content: [normalized], wrapped: false },
      });
      latest.onError?.(latest.zh ? "保存会话文件失败，已改为折叠文本芯片。" : "Failed to save session file; attached as inline chip.");
    }
    return true;
  };

  // Files on the clipboard (Explorer Ctrl+C, screenshot) become capsules. Rich
  // HTML (documents, web pages) becomes Markdown with ordered images; code-editor
  // copies and Ctrl+Shift+V stay plain text, so a pasted path stays a path.
  const isImagePaste = (text: string) => !!resolveImagePaste && /\.(?:png|jpe?g|gif|webp|svg|svgz|bmp|tiff?|avif|heic|heif)["']?\s*$/iu.test(text);
  const pasteChecked = (
    { plain: text, files, plainOnly }: PasteSnapshot,
    rich: RichPaste | null,
  ): void => {
    const editor = editorRef.current;
    if (plainOnly) {
      if (!editor || text.length === 0) return;
      dictationEditorRef.current?.beforeEdit();
      insertPlainText(editor, text);
      emit();
      refreshMention();
      return;
    }
    if (editor && !files.length && text) {
      if (text.includes(SESSION_REFERENCE_START)) {
        dictationEditorRef.current?.beforeEdit();
        insertSerializedText(editor, text);
        emit();
        refreshMention();
        return;
      }
      if (pasteSessionId(editor, text)) return;
    }
    if (files.length > 0 && !(rich && richPasteHasText(rich) && files.every(isImageFile))) {
      void ingestFiles(files);
      return;
    }
    if (editor && rich) {
      pasteRich(editor, rich, files);
      return;
    }
    if (!editor || text.length === 0) return;
    if (resolveImagePaste && isImagePaste(text)) {
      void enqueueAttachment(async current => {
        // The image resolver receives the entire clipboard, not just parsed paths.
        if (remotePaste) {
          const choice = await askPaste({ remote: remotePaste, lines: text.split(/\r\n?|\n/u).length, canFile: false, imagePaths: true });
          if (!current() || choice === "cancel") return false;
          if (choice !== "images") { insertPlainText(editor, text); emit(); return true; }
        }
        let images: readonly PromptImage[] | undefined;
        try { images = await resolveImagePaste(text); }
        catch (cause) { if (current()) { insertPlainText(editor, text); emit(); } throw cause; }
        if (!current()) return false;
        if (images?.length) for (const image of images) insertChip({ kind: "image", label: defaultImageChipLabel(undefined, zh), image });
        else { insertPlainText(editor, text); emit(); }
        return true;
      });
      return;
    }
    dictationEditorRef.current?.beforeEdit();
    insertSerializedText(editor, text);
    emit();
    refreshMention();
  };

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const data = event.clipboardData;
    const snapshot: PasteSnapshot = {
      plain: data?.getData("text/plain") ?? "",
      html: data?.getData("text/html") ?? "",
      files: Array.from(data?.files ?? []),
      plainOnly: plainPasteRef.current,
    };
    plainPasteRef.current = false;
    const editor = editorRef.current;
    if (!data || !editor) return;
    event.preventDefault();
    const { plain, html, plainOnly } = snapshot;
    const custom = plainOnly || snapshot.files.length ? undefined : readRichClipboard(data, secretChannel?.sessionId);
    const rich = !plainOnly ? richPasteFromHtml(html, plain) : null;
    const plan = !plainOnly && !custom && !rich && !snapshot.files.length && (remotePaste || !isImagePaste(plain))
      ? largePastePlan(plain, inputPreferences, lookupSessions?.copiedIdentity) : undefined;
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).cloneRange() : undefined;
    // Cloned ranges still track edits. Capture the text before detection or a
    // consent dialog can yield to a newer draft.
    const selected = range?.toString();
    const enqueuePaste: typeof enqueueAttachment = work =>
      enqueueAttachment(current => work(() => current() && range?.toString() === selected));
    const restorePasteCaret = () => {
      if (!range || !editor.contains(range.commonAncestorContainer)) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range.cloneRange());
      return range;
    };
    setSecretPasteFailed(false);
    if (plan) {
      void enqueuePaste(current => applyLargePaste(editor, plan, restorePasteCaret, current));
      return;
    }
    if (previewMode || secrets === false) {
      if (custom?.some(part => typeof part !== "string")) insertRichTextDoc(editor, custom, { plainOnly: false });
      else pasteChecked(snapshot, rich);
      return;
    }
    const htmlText = rich?.parts.map(part => part.kind === "text" ? part.text : part.alt).join("") ?? "";
    if (!plain && !htmlText && !custom) { pasteChecked(snapshot, rich); return; }
    const scopeVersion = secretScopeRef.current.version;
    void enqueuePaste(async current => {
      try {
        let channel = secretChannel;
        let safe: readonly RichTextPart[] | undefined;
        let images: readonly PromptImage[] = [];
        if (!channel || remotePaste) {
          const needsSecrets = await pasteNeedsSecrets(plain, rich, custom);
          if (!current() || editorRef.current !== editor) return false;
          if (!needsSecrets) {
            if (!custom) {
              restorePasteCaret();
              pasteChecked(snapshot, rich);
              return true;
            }
            safe = custom;
          } else {
            if (remotePaste) {
              const choice = await askPaste({ remote: remotePaste, lines: (plain || htmlText).split(/\r\n?|\n/u).length, canFile: false, needsProtection: true });
              if (!current() || choice === "cancel") return false;
            }
            channel = secretScopeRef.current.channel ?? await prepareSecrets?.();
            if (!channel) { if (current()) setSecretPasteFailed(true); return false; }
          }
        }
        const ownsChannel = () => {
          const owner = secretScopeRef.current;
          if (secretChannel) return owner.version === scopeVersion;
          return !owner.channel || (owner.channel.sessionId === channel?.sessionId && owner.channel.client === channel?.client);
        };
        if (!current() || !ownsChannel()) return false;
        if (channel && !safe) {
          const { client, sessionId } = channel;
          // Remote detection only runs after a local hit and explicit consent.
          // Protect each run independently: one protected atom cannot excuse a
          // second sensitive run left as plain text in a nested paste.
          let protectedText = false;
          const detect = async (text: string) => {
            const result = await client.query("secrets.detectPaste", { sessionId, text });
            if (result.detected) protectedText = true;
            else if (remotePaste && await pasteNeedsSecrets(text, null)) throw new Error("Paste protection unavailable");
            return result;
          };
          if (custom) {
            safe = await protectPasteText(custom, detect);
          } else if (rich && snapshot.files.every(isImageFile)) {
            const content = await richPasteContent(rich, snapshot.files, current);
            if (!content) return false;
            images = content.images;
            safe = await protectPasteText(content.parts, detect);
          } else {
            const result = await detect(plain);
            const converted = htmlText && htmlText !== plain ? await detect(htmlText) : undefined;
            safe = result.detected ? result.richText : converted?.detected ? converted.richText : undefined;
          }
          // HTML conversion can change the spelling that originally matched.
          if (remotePaste && !custom && !protectedText) throw new Error("Paste protection unavailable");
        }
        if (!current() || editorRef.current !== editor || !ownsChannel()) return false;
        restorePasteCaret();
        if (!safe) { pasteChecked(snapshot, rich); return true; }
        insertRichTextDoc(editor, safe, { ...(channel ? { sessionId: channel.sessionId } : {}), images, plainOnly, ...(!custom && !rich ? { original: plain } : {}) });
        return true;
      } catch (cause) {
        if (current() && !pasteAborted(cause)) setSecretPasteFailed(true);
        return false;
      }
    });
  };

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault();
    if (!event.dataTransfer?.files || event.dataTransfer.files.length === 0) return;
    // A drop needs no prior focus, and the collapsed running composer hides the
    // image strip; focusing expands it so the attachment stays visible.
    editorRef.current?.focus();
    void ingestFiles(event.dataTransfer.files);
  };

  const copySessionSelection = (event: ClipboardEvent<HTMLDivElement>) => {
    const editor = event.currentTarget;
    const selection = editor.ownerDocument.getSelection();
    if (!event.clipboardData || !selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer) || !Array.from(editor.querySelectorAll(".cm-chip")).some(chip => range.intersectsNode(chip))) return;
    const copied = editor.ownerDocument.createElement("div");
    copied.append(range.cloneContents());
    const snapshot = snapshotFromDoc(readDoc(copied, imagesRef.current));
    event.preventDefault();
    writeRichClipboard(event.clipboardData, snapshot.richText ?? composerDocToRichText(snapshot.doc), secretChannel?.sessionId);
    if (event.type !== "cut") return;
    dictationEditorRef.current?.beforeEdit();
    range.deleteContents();
    emit();
    refreshMention();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const imeComposing = composingRef.current || event.nativeEvent.isComposing || event.keyCode === 229;
    if (approvalPending && inputPreferences["tools.approvalKeys"] === "strict" && !imeComposing && (mention || commandOpen) && event.key === "Enter" && isPrimaryModifier(event)) {
      event.preventDefault();
      return;
    }
    if (approvalPending && inputPreferences["tools.approvalKeys"] === "strict" && !imeComposing && !mention && !commandOpen && event.key === "Enter") {
      if (isPrimaryModifier(event) && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        onApprove?.();
        return;
      }
      if (!event.shiftKey && !mention && !commandOpen) {
        event.preventDefault();
        return;
      }
    }
    if (
      onClearRequest
      && (isPrimaryModifier(event) || (event.ctrlKey && !event.metaKey))
      && !event.shiftKey
      && !event.altKey
      && event.key.toLowerCase() === "c"
      && !imeComposing
    ) {
      const selection = event.currentTarget.ownerDocument.getSelection();
      if ((!selection || selection.isCollapsed) && !editorIsEmpty(event.currentTarget)) {
        event.preventDefault(); onClearRequest(); return;
      }
    }
    if ((event.key === "Enter" || event.key === " ") && (event.target as Node).nodeType === 1) {
      const capsule = (event.target as Element).closest<HTMLElement>(".cm-chip-github, .cm-chip-git-commit, .cm-chip-browser, .cm-chip-session, .cm-chip-paste, .cm-chip-video, .cm-chip-audio");
      const payload = capsule && parseChipPayload(capsule.dataset.chip ?? "");
      if (capsule && (payload?.atom?.type === "audio" || payload?.atom?.type === "video")) {
        event.preventDefault();
        playMedia?.({ atom: payload.atom, file: mediaFiles.current.get(capsule) });
        return;
      }
      if (payload?.reference) { event.preventDefault(); setGithubPreview(payload.reference); return; }
      if (payload?.sessionReference) {
        event.preventDefault();
        openSessionPreview(payload);
        return;
      }
      if (payload?.kind === "paste" && payload.atom?.type === "paste") {
        event.preventDefault();
        setPastePreview({ chipId: payload.id, label: payload.label, atom: payload.atom });
        return;
      }
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "v") {
      plainPasteRef.current = true;
      window.setTimeout(() => { plainPasteRef.current = false; }, 0);
    }
    if (dictationKeyboardRef.current?.keydown(event.nativeEvent)) { event.preventDefault(); return; }
    if(composingRef.current||event.nativeEvent.isComposing||event.keyCode===229)return;
    if (event.key === "Backspace" && dropTarget && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const selection = window.getSelection();
      const first = event.currentTarget.firstChild;
      if (selection?.isCollapsed && first?.nodeType === Node.TEXT_NODE && first === selection.anchorNode) {
        const text = first as Text;
        const mode = !event.currentTarget.hasAttribute("data-literal") && inputMode(text.data, sessionKind);
        const offset = selection.anchorOffset;
        if (mode && offset <= mode.prefix.length + 1 && !text.data.slice(mode.prefix.length, offset).trim()) {
          event.preventDefault();
          text.deleteData(0, mode.prefix.length + (/^\s/u.test(text.data.slice(mode.prefix.length)) ? 1 : 0));
          selection.collapse(text, 0);
          emit(); refreshMention();
          return;
        }
      }
    }
    if (slashMenu.key(event)) { event.preventDefault(); return; }
    if (!dialogFiles && mention?.trigger === "@" && event.key === "Tab" && !mentionSearch(mention.query)) {
      event.preventDefault();
      const scopes = composerMentionScopes(sessionKind);
      const mentionScopes: readonly (MentionScope | undefined)[] = pureChat ? scopes : [undefined, ...scopes];
      const index = mentionScopes.indexOf(mentionScope(mention.query) ?? (pureChat ? "files" : undefined));
      changeMentionScope(mentionScopes[(index + (event.shiftKey ? -1 : 1) + mentionScopes.length) % mentionScopes.length]);
      return;
    }
    if (!dialogFiles && mention?.trigger === "@" && event.key === "Backspace" && mentionScope(mention.query) && !mentionSearch(mention.query)) {
      event.preventDefault(); changeMentionScope(undefined); return;
    }
    if (mention?.trigger === "/" && event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey
      && skills.loading) {
      event.preventDefault();
      return;
    }
    if (mention && candidates.length > 0) {
      if (event.key === "Delete" && event.shiftKey) {
        const item = candidates[activeIndex];
        if (item?.kind === "skill" && skills.names.has(item.name ?? item.label)) {
          event.preventDefault();
          acceptMention(item, true);
          return;
        }
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const item = candidates[activeIndex];
        if (item) acceptMention(item);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        const item = candidates[(activeIndex + delta + candidates.length) % candidates.length]!;
        setSelection({ id: item.id, keyboard: true });
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        const item = candidates[activeIndex];
        if (item) {
          event.preventDefault();
          acceptMention(item);
        }
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    if(!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&!event.nativeEvent.isComposing&&predictionState.key(event.key)){event.preventDefault();return;}
    if (event.key === "Escape") {
      if (mention) {
        event.preventDefault();
        setMention(null);
        return;
      }
      if (onEscape === undefined) return;
      event.preventDefault();
      onEscape();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    if (submitDisabled) return;
    event.preventDefault();
    if (isPrimaryModifier(event)) {
      onFollowUp?.();
      return;
    }
    const editor = editorRef.current;
    if (editor && (editor.hasAttribute("data-literal") || planComposerSend(snapshotOf(editor, imagesRef.current), slashCatalog, zh).kind !== "prompt")) {
      onSubmit?.();
      return;
    }
    if (running) onQueue?.();
    else onSubmit?.();
  };

  const annotating = annotatingId === null ? null : (thumbs.find((thumb) => thumb.id === annotatingId) ?? null);

  return (
    <div ref={rootRef} className={`chip-composer${compact ? " is-compact" : ""}`} style={{position:"relative"}}>
      {slashMenu.hint}
      {secretNaming ? <SecretNamePopover key={secretNaming.chipId}
        {...(sessionSecrets && secretNaming.original !== undefined ? { onNotSecret: async () => {
          const naming = secretNaming;
          const editor = editorRef.current;
          const element = editor && Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-secret")).find(item => parseChipPayload(item.dataset.chip ?? "")?.id === naming.chipId);
          if (!element || naming.original === undefined) return;
          const ref = naming.atom.ref ?? (naming.atom.n === undefined ? undefined : String(naming.atom.n));
          const commands = secretsCommandClient(secretChannel);
          if (secretChannel && commands && ref !== undefined) {
            const handle = await commands.command("secrets.session.remove", { sessionId: secretChannel.sessionId, ref });
            await waitReceipt(commands, handle.requestId, 10_000);
          }
          element.replaceWith(element.ownerDocument.createTextNode(naming.original));
          emit();
        } } : {})}
        onClose={() => setSecretNaming(current => current === secretNaming ? undefined : current)}
        onSave={async name => {
          if (!secretChannel) throw new Error(zh ? "秘密通道不可用" : "Secret channel unavailable");
          const scopeVersion = secretScopeRef.current.version;
          const epoch = attachmentEpoch.current;
          await secretChannel.client.query("secrets.listMeta", { sessionId: secretChannel.sessionId, optIn: true });
          if (secretScopeRef.current.version !== scopeVersion || attachmentEpoch.current !== epoch) {
            throw new Error(zh ? "会话已切换，未更新锁芯片" : "Session switched; secret chip was not updated");
          }
          const result = await secretChannel.client.query("secrets.register", { sessionId: secretChannel.sessionId, atom: secretNaming.atom, name });
          if (!result.saved) throw new Error(zh ? "无法保存，仍为临时锁芯片" : "Not saved; still a session-only chip");
          if (secretScopeRef.current.version !== scopeVersion || attachmentEpoch.current !== epoch) {
            throw new Error(zh ? "会话已切换，未更新锁芯片" : "Session switched; secret chip was not updated");
          }
          const editor = editorRef.current;
          const element = editor && Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-secret")).find(element => parseChipPayload(element.dataset.chip ?? "")?.id === secretNaming.chipId);
          if (element) { element.replaceWith(createChipElement({ ...secretChip(result.atom, secretChannel.sessionId, zh), id: secretNaming.chipId }, document, zh)); emit(); }
        }} /> : null}
      {secretPasteFailed ? <small className="cm-prediction-error" role="status">{zh ? "秘密检测不可用；粘贴未插入" : "Secret detection unavailable; paste not inserted"}</small> : null}
      {thumbs.length > 0 ? (
        <div className="cm-thumbs" aria-label={zh ? "已附加的图片" : "Attached images"}>
          {thumbs.map((thumb) => (
            <figure key={thumb.id} className="cm-thumb">
              <button
                type="button"
                className="cm-thumb-open"
                aria-label={zh ? `预览${thumb.label}` : `Preview ${thumb.label}`}
                onClick={() => setPreview(thumb)}
              >
                <img src={thumb.url} alt="" />
              </button>
              <div
                className="cm-thumb-actions"
                role="group"
                aria-label={t("composer.imageAnnotate.thumbActionsAria", { label: thumb.label })}
              >
                <button
                  type="button"
                  className="cm-thumb-annotate"
                  aria-label={t("composer.imageAnnotate.actionAria", { label: thumb.label })}
                  data-tip={t("composer.imageAnnotate.action")}
                  disabled={!!disabled}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    if (!disabled) setAnnotatingId(thumb.id);
                  }}
                >
                  <Icon name="pencil" extra="sm" />
                </button>
                <button
                  type="button"
                  className="cm-thumb-remove"
                  aria-label={zh ? `移除${thumb.label}` : `Remove ${thumb.label}`}
                  data-tip={zh ? "移除" : "Remove"}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={(event) => {
                    event.stopPropagation();
                    removeChip(thumb.id);
                  }}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </div>
            </figure>
          ))}
        </div>
      ) : null}
      <div
        ref={editorRef}
        id={id}
        className="chip-composer-editor"
        contentEditable={disabled ? false : true}
        role="textbox"
        aria-label={ariaLabel}
        aria-multiline="true"
        aria-placeholder={placeholder}
        aria-describedby={describedBy}
        data-placeholder={placeholder}
        data-empty={empty ? "true" : "false"}
        data-prediction-visible={predictionState.ghost ? "true" : undefined}
        onInput={onInput}
        onPaste={onPaste}
        onCopy={copySessionSelection}
        onCut={copySessionSelection}
        onDrop={onDrop}
        onDragOver={(event) => event.preventDefault()}
        onKeyDown={onKeyDown}
        onMouseUp={() => { dictationEditorRef.current?.rememberSelection(); }}
        // The capsule × is a control, not a spot in the text: swallowing the
        // mousedown keeps the caret and the focus where the user left them.
        onMouseDown={(event) => {
          if (chipRemoveTarget(event.target) !== null || (event.target as Element).closest?.(".cm-chip[data-loading] .cm-chip-x")) event.preventDefault();
        }}
        onClick={(event) => {
          const target = event.target as HTMLElement;
          const loadingChip = target.closest(".cm-chip-x")?.closest<HTMLElement>(".cm-chip[data-loading]");
          if (loadingChip) {
            event.preventDefault();
            activeLoadsRef.current.get(loadingChip)?.controller.abort();
            finishLoadingChip(loadingChip);
            return;
          }
          const capsule = target.closest<HTMLElement>(".cm-chip-github, .cm-chip-git-commit, .cm-chip-browser, .cm-chip-session, .cm-chip-paste, .cm-chip-video, .cm-chip-audio");
          const payload = capsule ? parseChipPayload(capsule.dataset.chip ?? "") : null;
          if (payload?.reference && !target.closest(".cm-chip-x")) setGithubPreview(payload.reference);
          const chipId = chipRemoveTarget(event.target);
          if (capsule && chipId === null && (payload?.atom?.type === "audio" || payload?.atom?.type === "video")) {
            playMedia?.({ atom: payload.atom, file: mediaFiles.current.get(capsule) });
          }
          if (payload?.sessionReference && chipId === null) openSessionPreview(payload);
          if (payload?.kind === "paste" && payload.atom?.type === "paste" && chipId === null) {
            setPastePreview({ chipId: payload.id, label: payload.label, atom: payload.atom });
          }
          if (chipId === null) return;
          event.preventDefault();
          removeChip(chipId);
        }}
        onFocus={(event) => {
          onFocus?.(event);
        }}
        onBlur={(event) => {
          dictationEditorRef.current?.rememberSelection();
          dictationKeyboardRef.current?.editorBlur();
          setMention(null);
          const next = event.relatedTarget;
          if (next instanceof Node && (editorRef.current?.contains(next) || (next instanceof Element && next.closest(".cm-mention") !== null))) {
            onBlur?.(event);
            return;
          }
          slashMenu.close();
          if (skillLoader && editorRef.current?.textContent?.includes("/skill:")) {
            skills.sync(snapshotOf(editorRef.current, imagesRef.current), false);
          }
          onBlur?.(event);
        }}
        onPointerDown={(event) => { onPointerDown?.(event); onCapsulePointerDown(event); }}
        onDragStart={(event) => { if ((event.target as Element).closest?.(".cm-chip")) event.preventDefault(); }}
        onCompositionStart={() => {
          dictationKeyboardRef.current?.compositionStart();
          composingRef.current = true;
        }}
        onCompositionEnd={() => {
          dictationKeyboardRef.current?.compositionEnd();
          composingRef.current = false;
          emit(true, true);
          refreshMention(true);
        }}
      />
      {predictionState.ghost?<span className="cm-prediction" aria-hidden="true" style={{left:predictionState.ghost.left,top:predictionState.ghost.top,maxWidth:predictionState.ghost.width}}>{predictionState.ghost.suffix}<kbd>Tab</kbd></span>:null}
      {predictionState.menuChoices && <div className="cm-mention cm-prediction-options">
        <LuxRise tone="suggestions" />
        <CompletionList label={zh ? "消息建议" : "Message suggestions"} keyboardIndex={predictionState.choiceIndex}>
          {predictionState.menuChoices.map((text, index) => (
            <button type="button" role="option" className="cm-mention-item" aria-selected={index === predictionState.choiceIndex}
              key={text} onMouseDown={event => event.preventDefault()} onClick={() => predictionState.choose(index)}>{text}</button>
          ))}
        </CompletionList>
      </div>}
      {predictionState.error?<span className="cm-prediction-error" role="status">{predictionState.error}</span>:null}
      {slashMenu.popup}
      {mention && dialogFiles && editorRef.current ? (
        <DialogFileMenu anchor={editorRef.current} query={mention.query} onSelect={acceptMention} onDismiss={() => setMention(null)} />
      ) : mention ? (
        <MentionMenu
          trigger={mention.trigger}
          addedSkills={skills.names}
          onRemoveSkill={item => acceptMention(item, true)}
          {...(mention.trigger === "/" && skills.loading && { emptyHint: t("common.loading") })}
          query={mention.query}
          sessionKind={sessionKind}
          items={candidates}
          activeIndex={activeIndex}
          {...(() => {
            if (mention.trigger === "/") return {};
            const scope = mention.trigger === "^" ? "models" : mentionScope(mention.query);
            if (scope === "secrets" && !previewMode && !secretChannel) {
              return { emptyHint: connectForNamedSecrets && !secretMentionConnectionFailed
                ? t("common.loading")
                : zh ? "请先连接活动会话，再用 @s: 引用命名秘密。" : "Connect an active session to reference named secrets with @s:." };
            }
            if (pureChat && !scope && !mention.query) return { emptyHint: t("chatComposer.mentionAbsolutePath") };
            if ((scope === "vcs" || scope === "int" || scope === "mcp" || scope === "ssh") && !previewMode && mentionCatalogAvailable === false) {
              return { emptyHint: zh ? "当前 Runtime 不支持该引用分类，请升级或连接支持新版引用的 Runtime。" : "This Runtime does not support this mention category." };
            }
            return {};
          })()}
          onSelect={acceptMention}
          keyboardActive={selection?.keyboard === true}
          onHover={item => setSelection({ id: item.id, keyboard: false })}
          onScope={changeMentionScope}
        />
      ) : null}
      <input
        ref={fileRef}
        type="file"
        accept={imageAccept}
        hidden
        multiple
        onChange={(event) => {
          if (event.target.files) void ingestFiles(event.target.files);
          event.target.value = "";
        }}
      />
      {preview !== null ? (
        <ImagePreview
          image={preview}
          onClose={() => setPreview(null)}
          {...(onError === undefined ? {} : { onError })}
        />
      ) : null}
      {annotating !== null ? (
        <ImageAnnotatorModal
          image={annotating}
          disabled={!!disabled}
          onClose={() => setAnnotatingId(null)}
          onConfirm={(nextImage) => {
            if (!replaceChipImage(annotating.id, nextImage)) return false;
            setAnnotatingId(null);
            return true;
          }}
          {...(onError === undefined ? {} : { onError })}
        />
      ) : null}
    {githubPreview ? <GitHubReferencePreview reference={githubPreview} onSaveBrowser={reference => { insertChip({ kind: "browser", label: reference.title, reference }); }} onClose={() => setGithubPreview(undefined)} /> : null}
    {sessionPreview ? <SessionReferenceDialog
      reference={sessionPreview.reference}
      initialSources={sessionPreview.reference.matches}
      nativeAvailable={nativeMentionsAvailable} workspaceId={sessionWorkspaceId} targetId={sessionTargetId} sessionKind={sessionKind}
      onClose={() => setSessionPreview(undefined)}
      onSave={reference => {
        const editor = editorRef.current;
        const element = editor && Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-session")).find(chip => parseChipPayload(chip.dataset.chip ?? "")?.id === sessionPreview.chipId);
        if (!editor || !element) return;
        if (reference.source) excerptAttempts.current.set(element, sessionSourceKey(reference.source));
        element.dataset.chip = chipPayload(buildSessionChip(reference, sessionPreview.chipId));
        refreshSessionChips(editor);
        syncChipTruncation(editor);
        emit();
      }} /> : null}
      {largePaste ? <LargePasteMenu {...largePaste} onChoose={largePaste.resolve} /> : null}
      {pastePreview ? (
        <PasteChipPreview
          label={pastePreview.label}
          atom={pastePreview.atom}
          remote={secrets === false ? undefined : remotePaste}
          onClose={() => setPastePreview(undefined)}
          onSave={text => editPaste(pastePreview.chipId, text)}
          onToggleWrapped={() => {
            const target = editorRef.current && findPasteChip(editorRef.current, pastePreview.chipId);
            if (!target) return;
            const atom = { ...target.atom, wrapped: !target.atom.wrapped };
            target.element.dataset.chip = chipPayload({ ...target.chip, atom });
            setPastePreview({ ...pastePreview, atom });
            emit();
          }}
          onExpand={() => {
            const editor = editorRef.current;
            if (!editor) return;
            const target = findPasteChip(editor, pastePreview.chipId);
            if (!target) { setPastePreview(undefined); return; }
            const { element, atom: { content } } = target;
            const doc = richTextToComposerDoc(content, { ...(secretChannel ? { sessionId: secretChannel.sessionId } : {}), zh, parseReferences: false });
            const nodes: Node[] = [];
            for (const node of doc.nodes) {
              if (node.type === "text") {
                const text = node === doc.nodes[0] ? editedSelectionText(node.value, zh) : node.value;
                const lines = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
                lines.forEach((line, index) => {
                  if (line.length > 0) nodes.push(document.createTextNode(line));
                  if (index < lines.length - 1) nodes.push(document.createElement("br"));
                });
              } else {
                if (node.chip.image) imagesRef.current.set(node.chip.id, node.chip.image);
                nodes.push(createChipElement(node.chip, document, zh));
              }
            }
            const spacer = element.nextSibling;
            if (spacer?.nodeType === Node.TEXT_NODE && spacer.textContent === " ") spacer.remove();
            const fragment = document.createDocumentFragment();
            for (const node of nodes) fragment.append(node);
            const last = fragment.lastChild;
            dictationEditorRef.current?.beforeEdit();
            element.replaceWith(fragment);
            setPastePreview(undefined);
            emit();
            editor.focus();
            if (last) placeCaretAfter(last);
          }}
        />
      ) : null}
    </div>
  );
});
