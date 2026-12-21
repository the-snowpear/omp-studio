import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Compartment, EditorState, Prec, StateEffect, StateField, Transaction, type EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, keymap, showTooltip, type Tooltip } from "@codemirror/view";
import { gotoLine, openSearchPanel } from "@codemirror/search";
import { editorBinding, externalText, restoreEditor } from "./editorBinding";
import { editorRange } from "./references";
import { resolveLanguage } from "../languages/resolve";
import type { FileSelection } from "./selectionContext";
import type { Language } from "../languages/catalog";
import type { SyntaxStatus } from "./fileLanguage";
import { editorSyntax, SYNTAX_MAX_UNITS } from "../languages/editorSyntax";
import { coreEditorExtensions } from "../structured-editor/extensions";
import type { FileDocument } from "./fileDocuments";
import type { FilePanelDescriptor } from "../dock/types";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import type { PatchMarks } from "../git/parsePatch";
import { gitChangeGutter, setGitMarks, draftMarks } from "./gitMarks";

/** Caret and selection summary for the status bar. */
export interface EditorCursor { line: number; column: number; selected: number; selectedLines: number }
/** What the pane can ask of a mounted editor (search, go to line, current selection; `from`/`to` are 1-based lines). */
export interface EditorController { search(): void; gotoLine(): void; focus(): void; selection(): FileSelection | null; scrollToRatio(ratio: number): void }
export interface EditorCommands {
  onCursor?: (cursor: EditorCursor) => void;
  onReady?: (controller: EditorController | null) => void;
  onToggleWrap?: () => void;
  onFontSize?: (delta: number | null) => void;
  /** Present when the selection can be sent to the Composer. */
  onAddSelection?: (selection: FileSelection) => void;
  onCopy?: (text: string) => void;
  onNavigation?: (exact: boolean) => void;
  onSyntax?: (status: SyntaxStatus) => void;
}

function lineRange(state: EditorState): FileSelection | null {
  const range = state.selection.main;
  if (range.empty) return null;
  return {
    text: state.sliceDoc(range.from, range.to), start: range.from, end: range.to, multiple: state.selection.ranges.length > 1,
    from: state.doc.lineAt(range.from).number, to: state.doc.lineAt(range.to - 1).number,
  };
}
function cursorOf(state: EditorState): EditorCursor {
  const range = state.selection.main, line = state.doc.lineAt(range.head);
  const selected = (state.selection as EditorSelection).ranges.reduce((sum, item) => sum + item.to - item.from, 0);
  return { line: line.number, column: range.head - line.from + 1, selected, selectedLines: selected ? state.doc.lineAt(Math.max(range.from, range.to - 1)).number - state.doc.lineAt(range.from).number + 1 : 0 };
}
type EditorSource = { session: FileDocument; value?: string; onChange?: never; onSave?: never } |
  { session?: undefined; value: string; onChange?: (text: string) => void; onSave?: () => void };
const empty: Extension = [];
const noDocument = () => () => {};
const searchPhrases = {
  "Go to line": "跳转到行", go: "跳转", Find: "查找", Replace: "替换", next: "下一个", previous: "上一个",
  all: "全选", "match case": "区分大小写", regexp: "正则表达式", "by word": "全字匹配", replace: "替换",
  "replace all": "全部替换", close: "关闭", "current match": "当前匹配", "on line": "所在行",
  "replaced match on line $": "已替换第 $ 行的匹配项", "replaced $ matches": "已替换 $ 个匹配项",
};
export default function FileTextEditor({ session, descriptor, onViewState, readOnly = false, value, onChange, onSave, label, viewId = "default", wrap = true, fontSize, gitMarks, commands, onScrollRatio, displayExtension, syntax, retrySyntax, visible = true }: EditorSource & {
  descriptor: Pick<FilePanelDescriptor, "path" | "line" | "column" | "endLine" | "endColumn" | "jump" | "scroll">; onViewState?: (patch: Partial<FilePanelDescriptor>) => void; readOnly?: boolean; label?: string; viewId?: string;
  wrap?: boolean; fontSize?: number | undefined; gitMarks?: PatchMarks | undefined; commands?: EditorCommands | undefined;
  /** Split view: reports the proportional scroll position so the paired preview can follow. */
  onScrollRatio?: ((ratio: number) => void) | undefined;
  displayExtension?: Extension | undefined;
  syntax?: Language | null | undefined;
  retrySyntax?: number;
  visible?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null), view = useRef<EditorView | null>(null), surface = useSurfaceDocument();
  const zh = useI18n().resolvedLanguage === "zh";
  const latest = useRef({ onViewState, commands, onScrollRatio, onChange, onSave, zh }); latest.current = { onViewState, commands, onScrollRatio, onChange, onSave, zh };
  const controlled = value !== undefined;
  const synchronized = useRef(value);
  const language = useRef(new Compartment()), wrapping = useRef(new Compartment()), access = useRef(new Compartment()), locale = useRef(new Compartment());
  const display = useRef(new Compartment());
  const appliedDisplay = useRef(displayExtension);
  const navigation = useRef<string | undefined>(undefined);
  const wrappingRules = wrap ? EditorView.lineWrapping : empty;
  const accessRules = useMemo<Extension>(() => [
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    ...(label ? [EditorView.contentAttributes.of({ role: "textbox", "aria-label": label, "aria-readonly": String(readOnly), "aria-multiline": "true", tabindex: "0" })] : []),
  ], [readOnly, label]);
  const overBudget = useSyncExternalStore(session?.subscribe ?? noDocument, () =>
    (value?.length ?? session?.getSnapshot().draft.length ?? 0) > SYNTAX_MAX_UNITS);
  const following = useRef(false);
  useLayoutEffect(() => {
    const parent = host.current!;
    synchronized.current = value;
    appliedDisplay.current = displayExtension;
    const binding = !controlled && session ? editorBinding(session, viewId) : undefined;
    const entry = binding && session ? restoreEditor(session, viewId) : undefined;
    navigation.current = entry?.navigation;
    const initial = entry?.state;
    const command = (run: (actions: EditorCommands) => void) => () => { const actions = latest.current.commands; if (!actions) return false; run(actions); return true; };
    const selectionBar = StateField.define<Tooltip | null>({
      create: () => null,
      update(tooltip, transaction) {
        if (!transaction.selection && !transaction.docChanged && !transaction.effects.length) return tooltip;
        const range = transaction.state.selection.main;
        if (range.empty || transaction.state.selection.ranges.length > 1) return null;
        const above = range.head === range.from;
        return { pos: range.head, above, strictSide: false, arrow: false, create: editor => {
          const owner = editor.dom.ownerDocument, dom = owner.createElement("div"); dom.className = "file-selection-bar";
          const button = (label: string, tip: string, run: () => void) => { const element = owner.createElement("button"); element.type = "button"; element.textContent = label; element.dataset.tip = tip; element.onmousedown = event => event.preventDefault(); element.onclick = run; dom.append(element); };
          const zh = latest.current.zh;
          if (latest.current.commands?.onAddSelection) button(zh ? "＠ 添加到对话" : "@ Add to conversation", zh ? "将选区加入对话草稿（Ctrl / Cmd Shift L）" : "Add selection to the conversation draft (Ctrl / Cmd Shift L)", () => { const selection = lineRange(editor.state); if (selection) latest.current.commands?.onAddSelection?.(selection); });
          button(zh ? "复制" : "Copy", zh ? "复制选区" : "Copy selection", () => latest.current.commands?.onCopy?.(editor.state.sliceDoc(editor.state.selection.main.from, editor.state.selection.main.to)));
          return { dom, offset: { x: 0, y: 6 } };
        } };
      },
      provide: field => showTooltip.from(field),
    });
    const extensions = [
      ...coreEditorExtensions({ historySlot: binding?.history }), wrapping.current.of(wrappingRules), access.current.of(accessRules), language.current.of(empty),
      locale.current.of(EditorState.phrases.of(zh ? searchPhrases : {})), display.current.of(displayExtension ?? []),
      ...(session ? [gitChangeGutter()] : []), ...(!controlled ? [selectionBar] : []),
      Prec.high(keymap.of([
        { key: "Mod-s", run: () => { if (session) void session.save(); else latest.current.onSave?.(); return true; } },
        { key: "Mod-Enter", run: () => { if (!latest.current.onSave) return false; latest.current.onSave(); return true; } },
        { key: "Mod-g", run: gotoLine },
        { key: "Alt-z", run: command(actions => actions.onToggleWrap?.()) },
        { key: "Mod-=", run: command(actions => actions.onFontSize?.(1)) },
        { key: "Mod-+", run: command(actions => actions.onFontSize?.(1)) },
        { key: "Mod--", run: command(actions => actions.onFontSize?.(-1)) },
        { key: "Mod-0", run: command(actions => actions.onFontSize?.(null)) },
        { key: "Mod-Shift-l", run: editor => { const selection = lineRange(editor.state), add = latest.current.commands?.onAddSelection; if (!selection || !add) return false; add(selection); return true; } },
      ])),
      EditorView.updateListener.of(update => {
        if (update.docChanged && !update.state.readOnly && !update.transactions.some(transaction => transaction.annotation(externalText))) {
          if (binding) binding.changed(update);
          else {
            synchronized.current = update.state.doc.toString();
            latest.current.onChange?.(synchronized.current);
          }
        }
        if (update.docChanged || update.selectionSet) latest.current.commands?.onCursor?.(cursorOf(update.state));
      }),
    ];
    const editor = new EditorView({ parent, state: initial ? initial.update({ effects: StateEffect.reconfigure.of(extensions) }).state : EditorState.create({ doc: value ?? session!.getSnapshot().draft, extensions }) });
    view.current = editor;
    latest.current.commands?.onCursor?.(cursorOf(editor.state));
    latest.current.commands?.onReady?.({ search: () => { openSearchPanel(editor); }, gotoLine: () => { gotoLine(editor); }, focus: () => editor.focus(), selection: () => lineRange(editor.state),
      scrollToRatio: ratio => { const element = editor.scrollDOM, top = Math.round(ratio * (element.scrollHeight - element.clientHeight)); if (Math.abs(element.scrollTop - top) > 1) { following.current = true; element.scrollTop = top; } } });
    const detach = binding?.attach(editor);
    let scrollTimer: ReturnType<typeof setTimeout> | undefined;
    const scroll = () => {
      if (latest.current.onViewState) { clearTimeout(scrollTimer); scrollTimer = setTimeout(() => latest.current.onViewState?.({ scroll: editor.scrollDOM.scrollTop }), 200); }
      if (following.current) { following.current = false; return; }
      const element = editor.scrollDOM, range = element.scrollHeight - element.clientHeight;
      latest.current.onScrollRatio?.(range > 0 ? element.scrollTop / range : 0);
    };
    editor.scrollDOM.addEventListener("scroll", scroll);
    editor.scrollDOM.scrollTop = descriptor.scroll ?? 0;
    const observer = new ResizeObserver(() => { const root = parent.getRootNode() as Document; if (editor.root !== root) editor.setRoot(root); editor.requestMeasure(); });
    observer.observe(parent);
    return () => {
      clearTimeout(scrollTimer);
      latest.current.commands?.onReady?.(null);
      detach?.(navigation.current);
      if (binding && !session?.isViewClosed(viewId)) latest.current.onViewState?.({ scroll: editor.scrollDOM.scrollTop });
      observer.disconnect(); editor.destroy(); view.current = null;
    };
  }, [session, viewId, controlled]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const effects = appliedDisplay.current === displayExtension ? [] : [display.current.reconfigure(displayExtension ?? [])];
    appliedDisplay.current = displayExtension;
    if (value !== undefined && value !== synchronized.current) {
      synchronized.current = value;
      // Style ranges and their text must land in the same transaction on reload.
      editor.dispatch({ changes: { from: 0, to: editor.state.doc.length, insert: value }, annotations: [externalText.of(true), Transaction.addToHistory.of(false)], effects });
    } else if (effects.length) editor.dispatch({ effects });
  }, [value, displayExtension, session, viewId, controlled]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor) return;
    const effects = [];
    if (access.current.get(editor.state) !== accessRules) effects.push(access.current.reconfigure(accessRules));
    if (wrapping.current.get(editor.state) !== wrappingRules) effects.push(wrapping.current.reconfigure(wrappingRules));
    if (effects.length) editor.dispatch({ effects });
  }, [accessRules, wrappingRules]);
  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || editor.state.phrase("Find") === (zh ? searchPhrases.Find : "Find")) return;
    const { scrollTop, scrollLeft } = editor.scrollDOM;
    editor.dispatch({ effects: locale.current.reconfigure(EditorState.phrases.of(zh ? searchPhrases : {})) });
    editor.scrollDOM.scrollTop = scrollTop;
    editor.scrollDOM.scrollLeft = scrollLeft;
  }, [zh]);
  useEffect(() => {
    const match = editorSyntax(syntax === undefined ? resolveLanguage(descriptor.path).language : syntax ?? undefined);
    let active = true;
    const editor = view.current;
    if (!editor) return;
    if (language.current.get(editor.state) !== empty) editor.dispatch({ effects: language.current.reconfigure(empty) });
    if (!visible || !match) {
      latest.current.commands?.onSyntax?.("none");
      return;
    }
    if (overBudget) {
      latest.current.commands?.onSyntax?.("overBudget");
      return;
    }
    latest.current.commands?.onSyntax?.("loading");
    void match.load().then(extension => {
      if (!active || editor !== view.current) return;
      editor.dispatch({ effects: language.current.reconfigure(extension) });
      latest.current.commands?.onSyntax?.("active");
    }).catch(() => { if (active) latest.current.commands?.onSyntax?.("failed"); });
    return () => { active = false; };
  }, [descriptor.path, session, viewId, controlled, syntax, visible, overBudget, retrySyntax]);
  useEffect(() => { view.current?.requestMeasure(); }, [fontSize]);
  useEffect(() => {
    if (!gitMarks || controlled) return;
    const state = session?.getSnapshot();
    const mapped = state?.dirty ? draftMarks(gitMarks, state) : gitMarks;
    view.current?.dispatch({ effects: setGitMarks.of(mapped) });
  }, [gitMarks, session, viewId, controlled]);
  useEffect(() => { if (view.current) { view.current.setRoot(surface); view.current.requestMeasure(); } }, [surface]);
  useEffect(() => {
    const editor = view.current;
    if (!editor || descriptor.line === undefined) return;
    const key = JSON.stringify([descriptor.line, descriptor.column, descriptor.endLine, descriptor.endColumn, descriptor.jump]);
    if (navigation.current === key) return;
    navigation.current = key;
    const selection = editorRange(editor.state.doc, descriptor);
    latest.current.commands?.onNavigation?.(!!selection);
    if (selection) editor.dispatch({ selection, effects: EditorView.scrollIntoView(selection.anchor, { y: "center" }) });
  }, [descriptor.line, descriptor.column, descriptor.endLine, descriptor.endColumn, descriptor.jump, session]);
  return <div className="file-text-editor" ref={host} style={fontSize ? { ["--file-editor-fs" as string]: `${fontSize}px` } : undefined} />;
}
