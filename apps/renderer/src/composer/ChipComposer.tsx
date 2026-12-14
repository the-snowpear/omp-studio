import { useEditorFocus } from "./editorFocus";
import { useSurfaceDocument, surfaceWindow } from "../dock/SurfaceContext";
import { GitHubReferencePreview } from "./GitHubReferencePreview";
import { SessionReferenceDialog } from "./SessionReferenceDialog";
import { useSessionReferences, type SessionReferenceScope } from "./SessionReferences";
import { canUseNativeSessionReference, isSessionIdCandidate, mergeLocatedSessionReference, parseSessionUri, sessionReferenceChip, sessionSourceKey, SESSION_REFERENCE_START, type SessionReference, type SessionReferenceSource } from "./sessionReference";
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
import { isDeprecatedMentionQuery, mentionShortcuts, composerMentionScopes, mentionScope, mentionSearch, orderMentionCandidates, scopedMentionQuery } from "./mentionScopes";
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
import type { ComposerChip, ComposerNode, ComposerSnapshot, MentionCandidate, PromptImage } from "./types";
import type { NamedSecretMeta, PredictionResult, RichTextAtom, RichTextPart, SecretAtom, SessionKind } from "@omp-studio/studio-protocol";
import { emptySnapshot, newChipId } from "./types";
import { defaultImageChipLabel, localizeImageChipLabel, snapshotFromDoc, snapshotIsEmpty, parseFramedReferences, parseSessionText, hasSerializedReference } from "./serialize";
import { fileToPromptImage, fileToBase64, textToBase64, imagePreviewUrl, isImageFile, isVideoFile } from "./ingest";
import { LargePasteMenu, type PasteChoice } from "./LargePasteMenu";
import { PasteChipPreview } from "./PasteChipPreview";
import { previewNamedSecrets } from "../preview/secretsPreview";
import { richPasteFromHtml, richPasteHasText, readRichClipboard, writeRichClipboard, type RichPaste } from "./richPaste";
import { secretsCommandClient, useSecretsChannel, type SecretsChannel } from "./useSecretsChannel";
import { pasteNeedsSecrets, protectPasteText, richPasteContent } from "./secretPaste";
import { SecretNamePopover } from "./SecretNamePopover";
import { waitReceipt } from "../hostError";
import { composerDocToRichText, richTextToComposerDoc, secretChip, localizedAtomChipLabel, richTextHasSecret } from "./richTextAdapter";
import {
  chipRemoveTarget,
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
  lineSlashAtCaret,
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
import { CommandMenu } from "./CommandMenu";
import { ImageAnnotatorModal } from "./ImageAnnotatorModal";
import { ImagePreview, type ImagePreviewSubject } from "./ImagePreview";
import { inputMode } from "./inputMode";
import { MentionMenu } from "./MentionMenu";
import { removeDraftSkill, replaceSkillQuery, skillAtCaret } from "./skillEditor";
import { useDraftSkills } from "./useDraftSkills";
import { Icon } from "../icons";
import {
  filterSlashCommands,
  withSkillPicker,
  composerSlashExecute,
  lookupSlashCommand,
  parseSlashDraft,
  typedSlashSource,
  type StudioSlashCommand,
} from "./commands";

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
  insertChip(chip: Omit<ComposerChip, "id"> & { id?: string }): void;
  /** Inserts text at the last caret (or the end), keeping serialized references as capsules. Never sends. */
  insertText(text: string): void;
  insertHistoryText(text: string): void;
  removeSkillChip(name: string): void;
  openFilePicker(): void;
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
  nativeMentionsAvailable?: boolean;
  mentionCatalogAvailable?: boolean;
  dictation?: ComposerDictationBinding;
 prediction?:ComposerPrediction;
  predict?: (before:string,prefix:string,version:number)=>Promise<PredictionResult>;
  id?: string;
  ariaLabel?: string;
  fileAccept?: string;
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
  onRunCommand?: (command: StudioSlashCommand, args: string, images?: readonly PromptImage[]) => void;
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

function snapshotOf(editor: HTMLElement, images: Map<string, PromptImage>): ComposerSnapshot {
  return snapshotFromDoc(readDoc(editor, images));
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
    fileAccept,
    resolveImagePaste,
    sessionReferences,
    sessionKind = "agent",
    secrets,
    prepareSecrets,
    importAttachment,
    nativeMentionsAvailable,
    mentionCatalogAvailable,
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
    onRunCommand,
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
    predict,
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
  const mentionScopes = composerMentionScopes(sessionKind);
  const excerptAttempts = useRef(new WeakMap<HTMLElement, string>());
  const previousKind = useRef(sessionKind);
  const savedCaret = useRef<Range | null>(null);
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
  const sessionTargetId = previewMode ? null : executionTarget.id;
  const sessionWorkspaceId = dropTarget?.fileScope?.workspaceId ?? workspaceId;
  const attachmentEpoch = useRef(0);
  const pendingAttachments = useRef<Promise<boolean> | null>(null);
  const activeLoadsRef = useRef(new Map<HTMLElement, AbortController>());
  const demoPasteCounterRef = useRef(0);
  const [largePaste, setLargePaste] = useState<{
    lines: number;
    canFile: boolean;
    secretProtected: boolean;
    resolve: (choice: PasteChoice) => void;
  }>();
  const [pastePreview, setPastePreview] = useState<{
    chipId: string;
    label: string;
    atom: Extract<RichTextAtom, { type: "paste" }>;
  }>();
  const largePasteRef = useRef(largePaste);
  largePasteRef.current = largePaste;
  const abortActiveLoads = useCallback(() => {
    for (const [element, controller] of activeLoadsRef.current) {
      controller.abort();
      element.remove();
    }
    activeLoadsRef.current.clear();
  }, []);
  useEffect(() => () => {
    largePasteRef.current?.resolve("cancel");
    abortActiveLoads();
  }, [abortActiveLoads]);
  useEffect(() => () => { attachmentEpoch.current++; }, []);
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
  const [documentVersion,setDocumentVersion]=useState(0);
  const predictionVersion=useRef(0);
  const predictionBusy=useRef(false);
  const [legacyPrediction,setPrediction]=useState<{suffix:string;version:number;left:number;top:number}|null>(null);
  const invalidatePrediction=()=>{predictionVersion.current++;setPrediction(null);setDocumentVersion(value=>value+1);};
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
    if (mention?.trigger === "/") return skills.items;
    const hints = mention?.trigger === "@" ? mentionShortcuts(mention.query, runtime195.runtime195, zh, sessionKind) : [];
    if (!hints.length) return results;
    return orderMentionCandidates([...hints, ...results.filter(row =>
      !row.namespaceShortcut || !hints.some(hint => hint.category === row.category))]);
  }, [mention, results, runtime195.runtime195, zh, sessionKind, skills.items]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [slashSource, setSlashSource] = useState("");
  const [detachedCommand, setDetachedCommand] = useState(false);
  const [lineSlash, setLineSlash] = useState<{ name: string; hasSpace: boolean } | null>(null);
  const [commandDismissed, setCommandDismissed] = useState(false);
  const [commandIndex, setCommandIndex] = useState(0);
  const hadLeadingSlash = useRef(false);

  const closeCommandMenu = (): void => {
    setDetachedCommand(false);
    setCommandDismissed(true);
  };

  const emit = (notifyChange = true, typing = false): ComposerSnapshot => {
    dictationEditorRef.current?.noteEdit();
    invalidatePrediction();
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
      syncChipTruncation(editor);
      // Wrapping/scrollbars settle one frame later; coalesce capsule and resize work.
      scheduleTruncation();
    }
    const snapshot = snapshotOf(editor, imagesRef.current);
    skills.sync(snapshot, typing);
    const typed = typedSlashSource(snapshot.doc);
    setSlashSource(typed);
    const leadingSlash = typed.startsWith("/");
    if (leadingSlash && !hadLeadingSlash.current) {
      setDetachedCommand(false);
      setCommandDismissed(false);
    }
    hadLeadingSlash.current = leadingSlash;
    // Arguments and prose are still parsed when sending, but are no longer
    // completion queries. Dismissing this slash lasts until a new one is typed.
    if (!/^\/[^\s:]*$/u.test(typed)) closeCommandMenu();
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

  const insertChip = (draft: Omit<ComposerChip, "id"> & { id?: string }): void => {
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
    kind: "image" | "video" | "file",
    label: string,
  ): { element: HTMLSpanElement; controller: AbortController } => {
    const element = createLoadingChipElement(kind, label, document, zh);
    const controller = new AbortController();
    activeLoadsRef.current.set(element, controller);
    dictationEditorRef.current?.beforeEdit();
    insertNodesAtCaret(editor, [element, document.createTextNode(" ")]);
    return { element, controller };
  };

  const finishLoadingChip = (element: HTMLSpanElement, replacement?: Node[]): void => {
    activeLoadsRef.current.delete(element);
    if (!element.isConnected) return;
    if (!replacement) {
      const spacer = element.nextSibling;
      if (spacer?.nodeType === Node.TEXT_NODE && spacer.textContent === " ") spacer.remove();
      element.remove();
      return;
    }
    const fragment = document.createDocumentFragment();
    for (const node of replacement) fragment.append(node);
    const last = fragment.lastChild;
    element.replaceWith(fragment);
    if (last && editorRef.current?.contains(document.activeElement)) {
      const after = last.nextSibling;
      if (after?.nodeType === Node.TEXT_NODE && after.textContent === " ") placeCaretAfter(after);
      else placeCaretAfter(last);
    }
  };

  const landChipIntoLoading = (
    loading: HTMLSpanElement,
    draft: Omit<ComposerChip, "id"> & { id?: string },
  ): void => {
    const chip: ComposerChip = { ...draft, id: draft.id ?? newChipId() };
    if (chip.image) imagesRef.current.set(chip.id, chip.image);
    const chipElement = createChipElement(chip, document, zh);
    if (loading.isConnected) {
      finishLoadingChip(loading, [chipElement]);
      emit();
      return;
    }
    activeLoadsRef.current.delete(loading);
    insertChip(chip);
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
      if (meta?.kind !== "dir" && isVideoFile(file)) {
        if (meta) {
          if (!current()) return false;
          if (pureChat) {
            insertChip({ kind: "file", label: meta.name, path: meta.path });
            continue;
          }
          insertChip({
            kind: "video",
            label: zh ? "视频1" : "Video1",
            path: meta.path,
            atom: { type: "video", n: 1, link: meta.path },
          });
          continue;
        }
        if (previewMode) {
          if (!current()) return false;
          const uri = `local://${file.name || "clip.mp4"}`;
          insertChip({
            kind: "video",
            label: zh ? "视频1" : "Video1",
            path: uri,
            atom: { type: "video", n: 1, link: uri },
          });
          continue;
        }
        if (importAttachment && editor) {
          const loading = mountLoadingChip(editor, "video", file.name || (zh ? "导入视频…" : "Importing video…"));
          try {
            const data = await fileToBase64(file, {
              onProgress: percent => updateLoadingChipProgress(loading.element, Math.round(percent * 0.5)),
              signal: loading.controller.signal,
            });
            if (loading.controller.signal.aborted) { finishLoadingChip(loading.element); continue; }
            if (!current()) { finishLoadingChip(loading.element); return false; }
            const imported = await importAttachment(file.name || "clip.mp4", data, {
              onProgress: percent => updateLoadingChipProgress(loading.element, 50 + Math.round(percent * 0.5)),
              signal: loading.controller.signal,
            });
            if (loading.controller.signal.aborted) { finishLoadingChip(loading.element); continue; }
            if (!current()) { finishLoadingChip(loading.element); return false; }
            landChipIntoLoading(loading.element, {
              kind: "video",
              label: zh ? "视频1" : "Video1",
              path: imported.uri,
              atom: { type: "video", n: 1, link: imported.uri },
            });
            continue;
          } catch (cause) {
            const aborted = loading.controller.signal.aborted;
            finishLoadingChip(loading.element);
            if (aborted) continue;
            if (!current()) return false;
            onError?.(cause instanceof Error ? cause.message : (zh ? "视频导入失败" : "Video import failed"));
            return false;
          }
        }
        onError?.(zh ? "当前会话不支持导入视频附件，请连接支持本地附件的 Runtime。" : "This session cannot import video attachments. Connect a Runtime with local attachment support.");
        return false;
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
      onError?.(executionTarget.id !== null
        ? (zh
            ? "SSH 工作区可以直接附加图片或视频；普通文件请通过 @ 选择远端文件，本机文件尚不支持上传。"
            : "SSH workspaces can attach images or videos directly; use @ to select remote files, as uploading local files is not supported yet.")
        : workspaceId
          ? (zh
              ? "有些文件读不到，未添加为胶囊：可能已被移动或是快捷方式。"
              : "Some files could not be read and were not attached: they may have been moved or are shortcuts.")
          : (zh
              ? "当前环境无法解析磁盘路径，只有图片和视频可以附件。"
              : "Disk paths cannot be resolved here; only images and videos can be attached."));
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
    attachmentEpoch.current++;
    secretScopeRef.current.version++;
    abortActiveLoads();
    pendingAttachments.current = null;
    largePasteRef.current?.resolve("cancel");
    largePasteRef.current = undefined;
    setLargePaste(undefined);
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
    predictionBusy.current = false;
    invalidatePrediction();
    setMention(null);
    setCandidates([]);
    setActiveIndex(0);
    setSlashSource("");
    setDetachedCommand(false);
    setCommandDismissed(false);
    setCommandIndex(0);
    hadLeadingSlash.current = false;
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
    refreshSessionChips(editor);
    emit(false);
  }, [ownerKey]);
  useEditorFocus(editorRef, ownerKey, focusDestination);

  useImperativeHandle(ref, () => guardedComposerHandle({
    setDictationBinding(binding) {
      dictationBindingRef.current = binding;
      const nextActive = Boolean(binding?.active);
      setDictationBindingActive((prev) => (prev === nextActive ? prev : nextActive));
      dictationKeyboardRef.current?.bindingChanged();
    },
    beginDictation(id) {
      if (disabled) return false;
      invalidatePrediction();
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
      refreshSessionChips(editor);
      emit();
      if (!options?.preserveFocus || editor.ownerDocument.activeElement === editor) placeCaretAtEnd(editor);
    },
    insertChip,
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
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      setCommandDismissed(false);
      const snapshot = snapshotOf(editor, imagesRef.current);
      const typed = typedSlashSource(snapshot.doc);
      if (typed.length === 0) {
        if (snapshot.text.length === 0) {
          insertNodesAtCaret(editor, [document.createTextNode("/")]);
          emit();
          setDetachedCommand(false);
          return;
        }
        setDetachedCommand(true);
        setCommandIndex(0);
        return;
      }
      if (/^\/[^\s:]*$/u.test(typed)) {
        setSlashSource(typed);
        setDetachedCommand(false);
        return;
      }
      setDetachedCommand(true);
      setCommandIndex(0);
    },
    isEmpty() {
      return editorRef.current ? editorIsEmpty(editorRef.current) : true;
    },
  }, () => committedOwner.current === ownerToken));

  const namedSecretSearch = mention?.trigger === "@" && mentionScope(mention.query) === "secrets"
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

  useEffect(() => {
    if (namedSecretSearch === undefined) return;
    const show = (rows: readonly NamedSecretMeta[]) => {
      setCandidates(rows.filter(row => row.id.toLowerCase().includes(namedSecretSearch)).slice(0, 12)
        .map(row => ({ kind: "secret", category: "secrets", id: `secret:${row.id}`, name: row.id, label: `@s:${row.id}`, detail: zh ? "命名秘密" : "Named secret" })));
      setActiveIndex(0);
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
    if (namedSecretSearch !== undefined) return;
    if (!mention || mention.trigger === "/" || loadMentions === undefined) {
      setActiveIndex(0);
      setCandidates([]);
      return;
    }
    let cancelled = false;
    setActiveIndex(0);
    setCandidates([]);
    void loadMentions(mention.trigger, mention.query).then((items) => {
      if (cancelled) return;
      setCandidates(orderMentionCandidates(items));
    }).catch(() => { if (!cancelled) setCandidates([]); });
    return () => {
      cancelled = true;
    };
  }, [mention, loadMentions, namedSecretSearch]);

  const changeMentionScope = (scope: import("@omp-studio/studio-protocol").ComposerMentionCategory | undefined, shortcut?: string) => {
    const editor = editorRef.current;
    if (!editor || !mention || mention.trigger === "/") return;
    const at = mentionAtCaret(editor) ?? findMentionToken(editor, mention.query, mention.trigger);
    if (!at) return;
    const query = shortcut ?? (scope ? scopedMentionQuery(scope, mention.query) : mentionSearch(mention.query));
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
    if (item.namespaceShortcut && item.category && item.category !== "skills") {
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

  const clearCommandDraft = (): void => {
    const editor = editorRef.current;
    if (!editor) return;
    dictationEditorRef.current?.invalidate();
    setDictationSpanActive(false);
    imagesRef.current.clear();
    editor.replaceChildren();
    emit();
    placeCaretAtEnd(editor);
  };

  const replaceSlashCommand = (
    replacement: string,
    mode: "prefix" | "bare-slash" | "overlay" = "prefix",
  ): void => {
    const editor = editorRef.current;
    if (!editor) return;
    dictationEditorRef.current?.invalidate();
    setDictationSpanActive(false);
    const currentDoc = readDoc(editor, imagesRef.current);
    const nextNodes: ComposerNode[] = [];
    if (mode === "overlay") {
      // Compose arguments on their own line; they must never overwrite the existing draft.
      placeCaretAtEnd(editor);
      insertPlainText(editor, (currentDoc.nodes.length ? "\n" : "") + replacement);
      emit();
      refreshMention();
      return;
    } else {
      let replaced = false;
      for (const node of currentDoc.nodes) {
        if (!replaced && node.type === "chip" && node.chip.kind === "mode") {
          nextNodes.push(node);
          continue;
        }
        if (!replaced && node.type === "text") {
          replaced = true;
          const stripped = mode === "bare-slash"
            ? (node.value.startsWith("/") ? node.value.slice(1) : node.value)
            : node.value.replace(/^\/[^\s:\r\n]*[ \t:]*/u, "");
          const combined = `${replacement}${stripped}`;
          if (combined.length > 0) nextNodes.push({ type: "text", value: combined });
          continue;
        }
        nextNodes.push(node);
      }
      if (!replaced && replacement.length > 0) {
        nextNodes.unshift({ type: "text", value: replacement });
      }
    }
    writeDoc(editor, { nodes: nextNodes }, imagesRef.current, zh);
    emit();
    if (replacement.length > 0) {
      for (const child of Array.from(editor.childNodes)) {
        if (child.nodeType === Node.ELEMENT_NODE && (child as Element).classList.contains("cm-chip-mode")) continue;
        if (child.nodeType === Node.TEXT_NODE) {
          const textNode = child as Text;
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.setStart(textNode, Math.min(replacement.length, textNode.data.length));
            range.collapse(true);
            selection.removeAllRanges();
            selection.addRange(range);
            return;
          }
        }
        break;
      }
    }
    placeCaretAtEnd(editor);
  };

  const slashDraft = parseSlashDraft(slashSource);
  const slashCompletion = /^\/[^\s:]*$/u.test(slashSource) ? slashDraft : null;
  // Keep a leading slash command in charge of its own arguments.
  const inlineSlash = !detachedCommand && slashCompletion === null && !slashSource.startsWith("/") && lineSlash !== null && !lineSlash.hasSpace ? lineSlash : null;
  const menuCatalog = useMemo(() => skillLoader ? withSkillPicker(slashCatalog, zh) : slashCatalog, [skillLoader, slashCatalog, zh]);
  const commandItems = detachedCommand
    ? filterSlashCommands("", menuCatalog, zh)
    : slashCompletion
      ? filterSlashCommands(slashCompletion.name, menuCatalog, zh)
      : inlineSlash
        ? filterSlashCommands(inlineSlash.name, menuCatalog, zh)
        : [];
  const commandOpen = (detachedCommand || slashCompletion !== null || inlineSlash !== null) && mention === null && !commandDismissed;
  keyboardBlockedRef.current = !!disabled || !!mention || commandOpen || !!legacyPrediction;
  useEffect(()=>{
    setPrediction(null);
    if(!predict||disabled||composingRef.current||mention||commandOpen)return;
    const editor=editorRef.current;const selection=window.getSelection();
    if(!editor||document.activeElement!==editor||!selection?.isCollapsed||!selection.rangeCount||selection.anchorNode?.nodeType!==Node.TEXT_NODE||!editor.contains(selection.anchorNode))return;
    const range=selection.getRangeAt(0);const tail=range.cloneRange();tail.selectNodeContents(editor);tail.setStart(range.endContainer,range.endOffset);
    if(tail.toString()||tail.cloneContents().querySelector("[contenteditable=false]"))return;
    const text=snapshotOf(editor,imagesRef.current).text;
    const prefix=/[\p{L}\p{N}_-]*$/u.exec(text)?.[0]??"";
    if(prefix.length>256||!text.trim())return;
    const version=predictionVersion.current;let active=true;
    const timer=setTimeout(()=>{if(predictionBusy.current)return;predictionBusy.current=true;void predict(text.slice(0,text.length-prefix.length).slice(-8192),prefix,version).then(result=>{
      if(!active||predictionVersion.current!==version||result.version!==version||!result.suffix||composingRef.current||document.activeElement!==editor)return;
      const rect=range.getBoundingClientRect();const parent=editor.parentElement!.getBoundingClientRect();
      setPrediction({suffix:result.suffix,version,left:rect.right-parent.left,top:rect.top-parent.top});
    }).catch(()=>{}).finally(()=>{predictionBusy.current=false;});},200);
    return()=>{active=false;clearTimeout(timer);};
  },[documentVersion,predict,disabled,mention,commandOpen]);

  useEffect(() => {
    setCommandIndex(0);
  }, [slashDraft?.name, inlineSlash?.name, detachedCommand]);

  useEffect(() => {
    if (!commandOpen) return;
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      const target = event.target as Node | null;
      if (!target) return;
      if (editorRef.current?.contains(target)) return;
      if (editorRef.current?.parentElement?.querySelector(".cm-command")?.contains(target)) return;
      closeCommandMenu();
    };
    const onSelectionChange = (): void => {
      if (detachedCommand) return;
      const editor = editorRef.current, selection = window.getSelection();
      if (!editor || !selection?.isCollapsed || !selection.rangeCount || !editor.contains(selection.anchorNode)) {
        closeCommandMenu();
        return;
      }
      const inline = lineSlashAtCaret(editor);
      if (inline && !inline.hasSpace && inline.name === lineSlash?.name) return;
      const range = selection.getRangeAt(0).cloneRange();
      range.selectNodeContents(editor);
      range.setEnd(selection.anchorNode!, selection.anchorOffset);
      const prefix = range.cloneContents();
      prefix.querySelectorAll(".cm-chip-mode").forEach(chip => chip.remove());
      if (!/^\/[^\s:]*$/u.test(prefix.textContent ?? "")) closeCommandMenu();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [commandOpen, detachedCommand, document, window, lineSlash?.name]);

  const acceptCommand = (item: StudioSlashCommand): void => {
    if (item.name === "skill:" && skillLoader && editorRef.current) {
      const editor = editorRef.current;
      if (detachedCommand) {
        placeCaretAtEnd(editor);
        insertPlainText(editor, (editorIsEmpty(editor) ? "" : "\n") + "/skill:");
      } else {
        const token = lineSlashAtCaret(editor);
        if (!token) return;
        token.node.replaceData(token.start, token.end - token.start, "/skill:");
        window.getSelection()?.collapse(token.node, token.start + "/skill:".length);
      }
      closeCommandMenu();
      emit();
      refreshMention(true);
      return;
    }
    if (inlineSlash && editorRef.current) {
      const token = lineSlashAtCaret(editorRef.current);
      if (item.availability === "disabled" || !token) return;
      if (item.select === "complete-args" && token.args.length === 0) {
        // Needs arguments: complete the name in place and let the user type them.
        const completed = `/${item.name} `;
        token.node.replaceData(token.start, token.end - token.start, completed);
        const range = editorRef.current.ownerDocument.createRange();
        range.setStart(token.node, token.start + completed.length); range.collapse(true);
        const selection = editorRef.current.ownerDocument.defaultView?.getSelection();
        selection?.removeAllRanges(); selection?.addRange(range);
        closeCommandMenu(); emit(); refreshMention();
        return;
      }
      // Remove just this line's `/command`; the rest of the draft stays put.
      token.node.deleteData(token.start, token.end - token.start);
      setLineSlash(null);
      closeCommandMenu();
      emit();
      if (item.select === "chip") { insertModeChip(item.name); return; }
      onRunCommand?.(item, token.args);
      return;
    }
    const args = slashDraft !== null && (slashDraft.name === item.name || item.aliases.includes(slashDraft.name))
      ? slashDraft.args
      : "";
    if (item.availability === "disabled") return;
    const overlay = detachedCommand;
    closeCommandMenu();
    if (item.select === "chip") {
      setDetachedCommand(false);
      if (!overlay) replaceSlashCommand("", "prefix");
      insertModeChip(item.name);
      return;
    }
    if (item.select === "complete-args" && args.length === 0) {
      setDetachedCommand(false);
      replaceSlashCommand(`/${item.name} `, overlay ? "overlay" : "prefix");
      setCommandIndex(0);
      return;
    }
    if (!overlay && (item.name === "btw" || item.side) && editorRef.current) {
      onRunCommand?.(item, args, snapshotOf(editorRef.current, imagesRef.current).images);
    } else onRunCommand?.(item, args);
    setDetachedCommand(false);
    if (!overlay) clearCommandDraft();
  };

  const refreshMention = (typing = false): void => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    if (typing && skillLoader && editor.textContent?.includes("/skill:")) {
      const skill = skillAtCaret(editor);
      if (skill) {
        setMention({ trigger: "/", query: skill.query });
        setLineSlash(null);
        return;
      }
    }
    const at = mentionAtCaret(editor);
    setMention(at ? { trigger: at.trigger, query: at.query } : null);
    const line = lineSlashAtCaret(editor);
    if (line && !line.hasSpace && line.name !== lineSlash?.name) setCommandDismissed(false);
    setLineSlash(line ? { name: line.name, hasSpace: line.hasSpace } : null);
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

  const shouldOfferLargePaste = (plain: string, plainOnly: boolean): boolean => {
    if (plainOnly || !plain) return false;
    const threshold = inputPreferences["paste.largeMenuThreshold"];
    if (!Number.isFinite(threshold) || threshold <= 0) return false;
    if (plain.includes(SESSION_REFERENCE_START) || hasSerializedReference(plain)) return false;
    if (lookupSessions) {
      const trimmed = plain.trim();
      const uriSessionId = !/\s/u.test(trimmed) ? parseSessionUri(trimmed) : undefined;
      if (lookupSessions.copiedIdentity(uriSessionId ?? trimmed) || uriSessionId || isSessionIdCandidate(trimmed)) return false;
    }
    const normalized = plain.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    return normalized.split("\n").length >= threshold;
  };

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

  const applyLargePaste = async (
    editor: HTMLDivElement,
    normalized: string,
    safe: readonly RichTextPart[] | undefined,
    sessionId: string | undefined,
    restorePasteCaret: () => void,
    current: () => boolean,
  ): Promise<boolean> => {
    const lines = normalized.split("\n").length;
    const hasSecret = safe ? richTextHasSecret(safe) : false;
    const canFile = !pureChat && !hasSecret && (previewMode || Boolean(importAttachment));
    const choice = await new Promise<PasteChoice>(resolve => {
      setLargePaste({
        lines,
        canFile,
        secretProtected: hasSecret,
        resolve: picked => {
          setLargePaste(undefined);
          resolve(picked);
        },
      });
    });
    if (!current() || editorRef.current !== editor || choice === "cancel") return false;
    restorePasteCaret();
    if (choice === "wrapped" || choice === "inline") {
      insertPasteChip(editor, safe ?? [normalized], choice === "wrapped", sessionId);
      return true;
    }
    if (choice === "editable") {
      if (safe) {
        insertRichTextDoc(editor, safe, { ...(sessionId ? { sessionId } : {}), plainOnly: false });
      } else {
        dictationEditorRef.current?.beforeEdit();
        insertSerializedText(editor, normalized);
        emit();
        refreshMention();
      }
      return true;
    }
    // `choice === "file"`: never write secret-bearing pastes to a plain local file.
    if (hasSecret) {
      insertPasteChip(editor, safe ?? [normalized], false, sessionId);
      return true;
    }
    if (previewMode) {
      const next = ++demoPasteCounterRef.current;
      dictationEditorRef.current?.beforeEdit();
      insertPlainText(editor, `local://paste-${next}.md `);
      emit();
      refreshMention();
      return true;
    }
    if (!importAttachment) {
      insertPasteChip(editor, [normalized], false, sessionId);
      return true;
    }
    const loading = mountLoadingChip(editor, "file", zh ? "保存为会话文件…" : "Saving session file…");
    try {
      const imported = await importAttachment("paste.md", textToBase64(normalized), {
        onProgress: percent => updateLoadingChipProgress(loading.element, percent),
        signal: loading.controller.signal,
      });
      if (loading.controller.signal.aborted) {
        finishLoadingChip(loading.element);
        return false;
      }
      if (!current() || editorRef.current !== editor) {
        finishLoadingChip(loading.element);
        return false;
      }
      finishLoadingChip(loading.element, [document.createTextNode(`${imported.uri} `)]);
      emit();
      refreshMention();
      return true;
    } catch (cause) {
      const aborted = loading.controller.signal.aborted;
      finishLoadingChip(loading.element);
      if (aborted) return false;
      if (!current() || editorRef.current !== editor) return false;
      insertPasteChip(editor, [normalized], false, sessionId);
      onError?.(cause instanceof Error
        ? `${zh ? "保存会话文件失败，已改为折叠文本芯片：" : "Failed to save session file; attached as inline chip: "}${cause.message}`
        : (zh ? "保存会话文件失败，已改为折叠文本芯片。" : "Failed to save session file; attached as inline chip."));
      return true;
    }
  };

  // Files on the clipboard (Explorer Ctrl+C, screenshot) become capsules. Rich
  // HTML (documents, web pages) becomes Markdown with ordered images; code-editor
  // copies and Ctrl+Shift+V stay plain text, so a pasted path stays a path.
  const pasteChecked = (
    { plain: text, html, files, plainOnly }: PasteSnapshot,
    rich = plainOnly ? null : richPasteFromHtml(html, text),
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
    if (resolveImagePaste && /\.(?:png|jpe?g|gif|webp|svg|svgz|bmp|tiff?|avif|heic|heif)["']?\s*$/iu.test(text)) {
      void enqueueAttachment(async current => {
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
    if (shouldOfferLargePaste(text, plainOnly)) {
      const normalized = text.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
      const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).cloneRange() : undefined;
      const restore = () => {
        if (!range || !editor.contains(range.commonAncestorContainer)) return;
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      };
      void enqueueAttachment(current => applyLargePaste(editor, normalized, undefined, undefined, restore, current));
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
    const custom = snapshot.plainOnly || snapshot.files.length ? undefined : readRichClipboard(data, secretChannel?.sessionId);
    if (previewMode || secrets === false) {
      setSecretPasteFailed(false);
      if (custom?.some(part => typeof part !== "string")) {
        insertRichTextDoc(editor, custom, { plainOnly: false });
        return;
      }
      pasteChecked(snapshot);
      return;
    }
    const { plain, html, plainOnly } = snapshot;
    const rich = !plainOnly ? richPasteFromHtml(html, plain) : null;
    const htmlText = rich?.parts.map(part => part.kind === "text" ? part.text : part.alt).join("") ?? "";
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0).cloneRange() : undefined;
    const restorePasteCaret = () => {
      if (!range || !editor.contains(range.commonAncestorContainer)) return;
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    };
    if (!plain && !htmlText && !custom) { pasteChecked(snapshot, rich); return; }
    setSecretPasteFailed(false);
    const scopeVersion = secretScopeRef.current.version;
    void enqueueAttachment(async current => {
      try {
        let channel = secretChannel;
        let safe: readonly RichTextPart[] | undefined;
        let images: readonly PromptImage[] = [];
        if (!channel) {
          const needsSecrets = await pasteNeedsSecrets(plain, rich, custom);
          if (!current() || editorRef.current !== editor) return false;
          if (!needsSecrets) {
            if (!custom) {
              restorePasteCaret();
              const isPlainTextPaste = snapshot.files.length === 0 && !rich && !(resolveImagePaste && /\.(?:png|jpe?g|gif|webp|svg|svgz|bmp|tiff?|avif|heic|heif)["']?\s*$/iu.test(plain));
              if (isPlainTextPaste && shouldOfferLargePaste(plain, plainOnly)) {
                const normalized = plain.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
                return await applyLargePaste(editor, normalized, undefined, undefined, restorePasteCaret, current);
              }
              pasteChecked(snapshot, rich);
              return true;
            }
            safe = custom;
          } else {
            channel = secretScopeRef.current.channel ?? await prepareSecrets?.();
            if (!channel) { setSecretPasteFailed(true); return false; }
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
          const detect = (text: string) => client.query("secrets.detectPaste", { sessionId, text });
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
        }
        if (!current() || editorRef.current !== editor || !ownsChannel()) return false;
        restorePasteCaret();
        const isPlainTextPaste = !custom && snapshot.files.length === 0 && !rich && !(resolveImagePaste && /\.(?:png|jpe?g|gif|webp|svg|svgz|bmp|tiff?|avif|heic|heif)["']?\s*$/iu.test(plain));
        if (isPlainTextPaste && shouldOfferLargePaste(plain, plainOnly)) {
          const normalized = plain.replaceAll("\r\n", "\n").replaceAll("\r", "\n");
          return await applyLargePaste(editor, normalized, safe, channel?.sessionId, restorePasteCaret, current);
        }
        if (!safe) { pasteChecked(snapshot, rich); return true; }
        insertRichTextDoc(editor, safe, { ...(channel ? { sessionId: channel.sessionId } : {}), images, plainOnly, ...(!custom && !rich ? { original: plain } : {}) });
        return true;
      } catch {
        if (current()) setSecretPasteFailed(true);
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
      const capsule = (event.target as Element).closest<HTMLElement>(".cm-chip-github, .cm-chip-git-commit, .cm-chip-browser, .cm-chip-session, .cm-chip-paste");
      const payload = capsule && parseChipPayload(capsule.dataset.chip ?? "");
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
        const mode = inputMode(text.data, sessionKind);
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
    if(legacyPrediction&&!mention&&!commandOpen&&(event.key==="Tab"||event.key==="Escape")){
      event.preventDefault();const accepted=legacyPrediction;predictionVersion.current++;setPrediction(null);
      if(event.key==="Tab"&&!event.shiftKey&&accepted.version===predictionVersion.current-1&&editorRef.current){insertPlainText(editorRef.current,accepted.suffix);emit();}
      return;
    }
    if(event.key.startsWith("Arrow")||event.key==="Home"||event.key==="End")invalidatePrediction();
    if (commandOpen && commandItems.length > 0) {
      const current = commandItems[commandIndex];
      if (current?.name === "skill:" && (event.key === "Enter" || event.key === "Tab")
        && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
        acceptCommand(current);
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setCommandIndex((index) => (index + 1) % commandItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setCommandIndex((index) => (index - 1 + commandItems.length) % commandItems.length);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (slashDraft && slashDraft.name.length === 0 && !detachedCommand) {
          event.preventDefault();
          return;
        }
        const exact = slashDraft ? lookupSlashCommand(slashDraft.name, slashCatalog, zh) : undefined;
        if (detachedCommand || exact === undefined) {
          const item = commandItems[commandIndex];
          if (item) {
            event.preventDefault();
            acceptCommand(item);
          }
          return;
        }
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeCommandMenu();
        if (slashDraft && slashDraft.name.length === 0) replaceSlashCommand("", "bare-slash");
        return;
      }
      if (event.key === "Tab" && commandItems[commandIndex]) {
        event.preventDefault();
        const item = commandItems[commandIndex];
        if (!item) return;
        if (detachedCommand) {
          acceptCommand(item);
          return;
        }
        if (inlineSlash && editorRef.current) {
          const token = lineSlashAtCaret(editorRef.current);
          if (token) {
            const completed = item.allowArgs ? `/${item.name} ` : `/${item.name}`;
            token.node.replaceData(token.start, token.end - token.start, completed);
            const range = editorRef.current.ownerDocument.createRange();
            range.setStart(token.node, token.start + completed.length);
            range.collapse(true);
            const selection = editorRef.current.ownerDocument.defaultView?.getSelection();
            selection?.removeAllRanges(); selection?.addRange(range);
            emit(); refreshMention();
          }
          if (item.allowArgs) closeCommandMenu();
          return;
        }
        replaceSlashCommand(item.allowArgs ? `/${item.name} ` : `/${item.name}`, "prefix");
        closeCommandMenu();
        return;
      }
    }
    if (mention?.trigger === "@" && event.key === "Enter" && !event.shiftKey && runtime195.runtime195 && isDeprecatedMentionQuery(mention.query)) {
      // `@mcp:` was renamed; Enter converts the prefix in place instead of sending.
      event.preventDefault(); changeMentionScope("int"); return;
    }
    if (mention?.trigger === "@" && event.key === "Tab" && !mentionSearch(mention.query)) {
      event.preventDefault();
      const index = mentionScopes.indexOf(mentionScope(mention.query) ?? "files");
      changeMentionScope(mentionScopes[(index + (event.shiftKey ? -1 : 1) + mentionScopes.length) % mentionScopes.length]);
      return;
    }
    if (mention?.trigger === "@" && event.key === "Backspace" && mentionScope(mention.query) && !mentionSearch(mention.query)) {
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
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % candidates.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + candidates.length) % candidates.length);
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
      if (commandOpen) {
        event.preventDefault();
        closeCommandMenu();
        if (slashDraft && slashDraft.name.length === 0) replaceSlashCommand("", "bare-slash");
        return;
      }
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
    const lineCommand = editor && !slashSource.startsWith("/") ? lineSlashAtCaret(editor) : null;
    const lineItem = lineCommand && (lineCommand.hasSpace || !commandDismissed) ? lookupSlashCommand(lineCommand.name, slashCatalog, zh) : undefined;
    if (lineCommand && lineItem && lineItem.availability !== "disabled") {
      lineCommand.node.deleteData(lineCommand.start, lineCommand.end - lineCommand.start);
      setLineSlash(null);
      emit();
      onRunCommand?.(lineItem, lineCommand.args);
      return;
    }
    const slash = editor === null ? undefined : composerSlashExecute(snapshotOf(editor, imagesRef.current), slashCatalog, zh);
    if (slash !== undefined) {
      onSubmit?.();
      return;
    }
    if (running) onQueue?.();
    else onSubmit?.();
  };

  const annotating = annotatingId === null ? null : (thumbs.find((thumb) => thumb.id === annotatingId) ?? null);

  return (
    <div ref={rootRef} className={`chip-composer${compact ? " is-compact" : ""}`} style={{position:"relative"}}>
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
        onMouseUp={() => { invalidatePrediction(); dictationEditorRef.current?.rememberSelection(); }}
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
            activeLoadsRef.current.get(loadingChip)?.abort();
            finishLoadingChip(loadingChip);
            return;
          }
          const capsule = target.closest<HTMLElement>(".cm-chip-github, .cm-chip-git-commit, .cm-chip-browser, .cm-chip-session, .cm-chip-paste");
          const payload = capsule ? parseChipPayload(capsule.dataset.chip ?? "") : null;
          if (payload?.reference && !target.closest(".cm-chip-x")) setGithubPreview(payload.reference);
          const chipId = chipRemoveTarget(event.target);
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
          invalidatePrediction();
          setMention(null);
          const next = event.relatedTarget;
          if (next instanceof Node && (editorRef.current?.contains(next) || (next instanceof Element && next.closest(".cm-mention") !== null))) {
            onBlur?.(event);
            return;
          }
          closeCommandMenu();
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
          invalidatePrediction();
        }}
        onCompositionEnd={() => {
          dictationKeyboardRef.current?.compositionEnd();
          composingRef.current = false;
          invalidatePrediction();
          emit(true, true);
          refreshMention(true);
        }}
      />
      {predictionState.ghost?<span className="cm-prediction" aria-hidden="true" style={{left:predictionState.ghost.left,top:predictionState.ghost.top,maxWidth:predictionState.ghost.width}}>{predictionState.ghost.suffix}<kbd>Tab</kbd></span>:null}
      {predictionState.menuChoices ? <div className="cm-prediction-options" role="listbox" aria-label="Message suggestions">{predictionState.menuChoices.map((text, index) => <button type="button" role="option" aria-selected={index === predictionState.choiceIndex} key={text} onMouseDown={event => event.preventDefault()} onClick={() => predictionState.choose(index)}>{text}</button>)}</div> : null}
      {predictionState.error?<span className="cm-prediction-error" role="status">{predictionState.error}</span>:null}
      {legacyPrediction?<span aria-hidden="true" data-prediction="true" style={{position:"absolute",left:legacyPrediction.left,top:legacyPrediction.top,opacity:0.45,pointerEvents:"none",whiteSpace:"pre"}}>{legacyPrediction.suffix}</span>:null}
      {commandOpen ? (
        <CommandMenu
          query={detachedCommand ? "" : inlineSlash ? inlineSlash.name : (slashDraft?.name ?? "")}
          items={commandItems}
          activeIndex={commandIndex}
          onSelect={acceptCommand}
          onHover={setCommandIndex}
        />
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
          onHover={setActiveIndex}
          onScope={changeMentionScope}
          onConvert={() => changeMentionScope("int")}
        />
      ) : null}
      <input
        ref={fileRef}
        type="file"
        accept={fileAccept}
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
      {largePaste ? (
        <LargePasteMenu
          lines={largePaste.lines}
          canFile={!pureChat && largePaste.canFile}
          secretProtected={largePaste.secretProtected}
          onChoose={largePaste.resolve}
        />
      ) : null}
      {pastePreview ? (
        <PasteChipPreview
          label={pastePreview.label}
          atom={pastePreview.atom}
          onClose={() => setPastePreview(undefined)}
          onToggleWrapped={() => {
            const editor = editorRef.current;
            if (!editor) return;
            const element = Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-paste"))
              .find(chip => parseChipPayload(chip.dataset.chip ?? "")?.id === pastePreview.chipId);
            if (!element) return;
            const parsed = parseChipPayload(element.dataset.chip ?? "");
            if (!parsed || parsed.atom?.type !== "paste") return;
            const nextAtom: Extract<RichTextAtom, { type: "paste" }> = { ...parsed.atom, wrapped: !parsed.atom.wrapped };
            element.dataset.chip = chipPayload({ ...parsed, atom: nextAtom });
            setPastePreview({ chipId: parsed.id, label: parsed.label, atom: nextAtom });
            emit();
          }}
          onExpand={() => {
            const editor = editorRef.current;
            if (!editor) return;
            const element = Array.from(editor.querySelectorAll<HTMLElement>(".cm-chip-paste"))
              .find(chip => parseChipPayload(chip.dataset.chip ?? "")?.id === pastePreview.chipId);
            if (!element) { setPastePreview(undefined); return; }
            const parsed = parseChipPayload(element.dataset.chip ?? "");
            const content = parsed?.atom?.type === "paste" ? parsed.atom.content : pastePreview.atom.content;
            const doc = richTextToComposerDoc(content, { ...(secretChannel ? { sessionId: secretChannel.sessionId } : {}), zh, parseReferences: false });
            const nodes: Node[] = [];
            for (const node of doc.nodes) {
              if (node.type === "text") {
                const lines = node.value.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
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
