import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useI18n } from "../i18n";
import { CommandMenu } from "./CommandMenu";
import { CommandArguments } from "./CommandArguments";
import { filterSlashCommands, lookupSlashCommand, typedSlashSource, withSkillPicker, type StudioSlashCommand } from "./commands";
import { acceptsParameters, argumentProblem, parseSlashDraft } from "./slashDraft";
import { inputMode } from "./inputMode";
import { insertPlainText, lineSlashAtCaret, placeCaretAtEnd } from "./editorDom";
import { editableText, skillAtCaret } from "./skillEditor";
import type { ComposerSnapshot } from "./types";
import "./slashMenu.css";

type Options = {
  editor: RefObject<HTMLElement | null>;
  catalog: readonly StudioSlashCommand[] | undefined;
  skills: boolean;
  sessionKind: "agent" | "chat";
  composing: RefObject<boolean>;
  mention: boolean;
  run: ((item: StudioSlashCommand, args: string) => void | boolean | Promise<boolean>) | undefined;
  emit: () => void;
  refresh: () => void;
  insertMode: (name: string) => void;
  sendText: (() => void) | undefined;
  issue: string | undefined;
  catalogPending: boolean;
};

function paint(range: Range, name: string) {
  const view = range.startContainer.ownerDocument?.defaultView;
  if (!view?.CSS?.highlights || !view.Highlight) return;
  const registry = view.CSS.highlights;
  const highlight = registry.get(name) ?? new view.Highlight();
  if (!registry.has(name)) registry.set(name, highlight);
  highlight.add(range);
  return () => {
    highlight.delete(range);
    if (!highlight.size) registry.delete(name);
  };
}

/** Menus can operate on an independent selection. Only a leading authored token owns a send. */
export function useSlashMenu({
  editor, catalog, skills, sessionKind, composing, mention, run, emit, refresh, insertMode, sendText, issue, catalogPending,
}: Options) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [source, setSource] = useState("");
  const [literal, setLiteral] = useState(false);
  const [inline, setInline] = useState<string>();
  const [detached, setDetached] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [selection, select] = useState({ index: 0, explicit: false });
  const [panel, setPanel] = useState<{ command: StudioSlashCommand; caret?: Range | undefined }>();
  const revision = useRef(0);
  const pending = useRef(false);
  const hasPrefix = useRef(false);
  const localInput = useRef(false);
  const menu = useMemo(() => skills ? withSkillPicker(catalog, zh) : catalog, [skills, catalog, zh]);
  const draft = useMemo(() => literal ? null : parseSlashDraft(source, menu), [source, menu, literal]);
  const command = draft?.name ? lookupSlashCommand(draft.name, catalog, zh) : undefined;
  const query = detached ? "" : draft?.completing ? draft.name : !draft ? inline : undefined;
  const open = query !== undefined && !mention && !dismissed && !panel && !literal && (!issue || detached) && catalog?.length !== 0;
  const items = useMemo(() => open ? filterSlashCommands(query, menu, zh) : [], [open, query, menu, zh]);
  const active = items[selection.index];
  const livePanelCommand = panel && lookupSlashCommand(panel.command.name, catalog, zh);

  const close = () => { setDetached(false); setDismissed(true); };
  const reset = () => {
    revision.current++;
    pending.current = false;
    setPanel(undefined);
    setSource("");
    setLiteral(false);
    setInline(undefined);
    hasPrefix.current = false;
    close();
  };
  function sync(snapshot: ComposerSnapshot, interactive: boolean) {
    revision.current++;
    if (composing.current) return;
    const typed = typedSlashSource(snapshot.doc);
    const leading = typed.trimStart().startsWith("/");
    localInput.current = !!inputMode(snapshot.text, sessionKind);
    setLiteral(!!snapshot.doc.literal);
    setSource(leading ? typed : "");
    // Escape dismisses the current completion, not the next command pasted over it.
    const replaced = typed !== source && (typed.trim() === "/" ||
      !draft?.completing || (!typed.startsWith(source) && !source.startsWith(typed)));
    if (leading && (!hasPrefix.current || replaced)) setDismissed(!interactive);
    hasPrefix.current = leading;
    if (panel) setPanel(undefined);
    if (detached) setDetached(false);
    if (inline !== undefined) setInline(undefined);
  }
  function updateCaret() {
    const root = editor.current;
    const token = root && !hasPrefix.current && !localInput.current ? lineSlashAtCaret(root) : null;
    const name = token && !token.hasSpace ? token.name : undefined;
    if (name !== undefined && name !== inline) setDismissed(false);
    setInline(name);
  }
  function toolbar(snapshot: ComposerSnapshot) {
    const root = editor.current;
    if (!root) return;
    root.focus();
    setDismissed(false);
    if (!snapshot.text && !snapshot.doc.nodes.some(node => node.type === "chip" && node.chip.kind !== "mode")) {
      insertPlainText(root, "/");
      emit();
    } else setDetached(!!issue || !draft?.completing);
  }
  useLayoutEffect(() => { select({ index: 0, explicit: false }); }, [query, detached]);
  useLayoutEffect(() => {
    const root = editor.current;
    if (!root || composing.current) return;
    if (skills && mention && !literal) {
      const skill = skillAtCaret(root);
      if (skill) return paint(skill.range, "omp-skill");
    }
    if (!draft?.name || catalog?.length === 0) return;
    const exact = command?.availability === "available";
    if (!exact && (!open || !items.some(item => item.name.startsWith(draft.name)))) return;
    const { text, rangeOf } = editableText(root);
    if (text.slice(draft.start, draft.end) !== "/" + draft.name) return;
    return paint(rangeOf(draft.start, draft.end), exact ? "omp-command" : "omp-completion");
  });
  useEffect(() => {
    const root = editor.current;
    if (!root || !open) return;
    const doc = root.ownerDocument;
    const outside = (event: PointerEvent) => {
      if (!root.parentElement?.contains(event.target as Node)) close();
    };
    const moved = () => {
      if (detached) return;
      const caret = doc.getSelection();
      if (!caret?.isCollapsed || !root.contains(caret.anchorNode)) { close(); return; }
      if (inline !== undefined && !draft) {
        if (lineSlashAtCaret(root)?.name !== inline) close();
        return;
      }
      const tail = caret.getRangeAt(0).cloneRange();
      tail.selectNodeContents(root);
      tail.setStart(caret.anchorNode!, caret.anchorOffset);
      if (tail.toString()) close();
    };
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("selectionchange", moved);
    return () => {
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("selectionchange", moved);
    };
  }, [open, detached, draft, inline, editor]);

  function tokenRange(root: HTMLElement) {
    if (detached) return;
    if (draft) return editableText(root).rangeOf(draft.start, draft.end);
    const token = lineSlashAtCaret(root);
    if (!token) return;
    const range = root.ownerDocument.createRange();
    range.setStart(token.node, token.start);
    range.setEnd(token.node, token.end);
    return range;
  }
  function replace(root: HTMLElement, range: Range | undefined, value: string) {
    if (range) {
      range.deleteContents();
      root.ownerDocument.getSelection()?.collapse(range.startContainer, range.startOffset);
    } else placeCaretAtEnd(root);
    if (value) insertPlainText(root, value);
    emit();
    close();
  }
  function finishPanel() {
    setPanel(undefined);
    const root = editor.current;
    if (!root) return;
    root.focus({ preventScroll: true });
    if (panel?.caret && root.contains(panel.caret.startContainer)) {
      const sel = root.ownerDocument.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(panel.caret);
    }
  }
  function accept(item: StudioSlashCommand, completeOnly = false) {
    const root = editor.current;
    if (!root || pending.current || item.availability !== "available") return;
    const range = tokenRange(root);
    if (!range && !detached) return;
    close();
    if (skills && item.name === "skill:") {
      replace(root, range, (detached ? "\n" : "") + "/skill:");
      refresh();
      return;
    }
    const independent = detached || !draft;
    if (completeOnly || !independent && acceptsParameters(item)) {
      replace(root, range, "/" + item.name + (item.allowArgs ? " " : ""));
      return;
    }
    if (item.select === "chip") {
      if (range) replace(root, range, "");
      insertMode(item.name);
      return;
    }
    if (independent && acceptsParameters(item)) {
      if (range) replace(root, range, "");
      const sel = root.ownerDocument.getSelection();
      setPanel({ command: item, caret: sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : undefined });
      return;
    }
    if (!run) return;
    const version = revision.current;
    const done = (ok: boolean | void) => {
      pending.current = false;
      if (ok !== false && range && revision.current === version && root.contains(range.startContainer)) replace(root, range, "");
    };
    const result = run(item, "");
    if (result instanceof Promise) {
      pending.current = true;
      void result.then(done, () => done(false));
    } else done(result);
  }
  function key(event: KeyboardEvent) {
    if (!open || composing.current || event.nativeEvent.isComposing) return false;
    if (event.key === "Escape") {
      close();
      const root = editor.current;
      if (root && !detached && draft?.name === "") replace(root, tokenRange(root), "");
      return true;
    }
    if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
    if (items.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const step = event.key === "ArrowDown" ? 1 : -1;
      let index = selection.index;
      for (let count = 0; count < items.length; count++) {
        index = (index + step + items.length) % items.length;
        if (items[index]?.availability === "available") break;
      }
      select({ index, explicit: true });
      return true;
    }
    if (event.key === "Tab" && active) {
      accept(active, !detached);
      return true;
    }
    if (event.key !== "Enter") return false;
    if (detached || selection.explicit) {
      if (active) accept(active);
      return true;
    }
    if (!draft) { close(); return false; }
    if (!draft.name) return true;
    if (command || !active || ![active.name, ...active.aliases].some(name => name.startsWith(draft.name))) {
      close();
      return false;
    }
    accept(active, true);
    return true;
  }
  function actionHint() {
    if (issue) return issue;
    if (!command) {
      if (catalogPending) return zh ? "正在读取指令目录…" : "Loading commands…";
      if (open && items.length) return zh ? "回车补全" : "Enter to complete";
      return "";
    }
    if (command.availability === "disabled") {
      return open ? "" : command.disabledReason ?? (zh ? "此指令暂不可用" : "Command unavailable");
    }
    const id = "/" + command.name;
    const problem = argumentProblem(command, draft?.args ?? "", zh);
    if (problem) return command.hint ?? (zh ? "检查指令参数" : "Check the arguments");
    if (command.select === "native-ui" && !draft?.args) return (zh ? "回车打开 " : "Enter to open ") + id;
    if (command.select === "chip" && !draft?.args) return (zh ? "回车选择 " : "Enter to select ") + id;
    return (zh ? "回车执行 " : "Enter to run ") + id;
  }
  return {
    open: open || !!panel, sync, updateCaret, reset, close, toolbar, key,
    hint: literal ? <div className="cm-slash-hint">
      <span role="status">{zh ? "回车作为正文发送" : "Enter to send as text"}</span>
      <button type="button" className="btn small ghost" onClick={() => {
        editor.current?.removeAttribute("data-literal");
        emit();
        editor.current?.focus();
      }}>{zh ? "识别为指令" : "Use as command"}</button>
    </div> : !panel && (issue || (draft?.name && (command || sendText))) ? <div className={issue ? "cm-slash-hint composer-error" : "cm-slash-hint"}>
      <span role={issue ? "alert" : "status"}>{actionHint()}</span>
      {draft?.name && sendText && <button type="button" className="btn small ghost" onClick={sendText}>{zh ? "作为正文发送" : "Send as text"}</button>}
    </div> : null,
    popup: panel ? <CommandArguments command={livePanelCommand ?? panel.command} onCancel={finishPanel} onRun={async args => {
      if (!livePanelCommand || livePanelCommand.availability !== "available" || !run) return false;
      const version = revision.current;
      const ok = await run(livePanelCommand, args);
      if (ok !== false && version === revision.current) finishPanel();
      return ok !== false;
    }} /> : open ? <CommandMenu query={query} items={items} activeIndex={selection.index} onSelect={accept}
      keyboardActive={selection.explicit} onHover={index => select({ index, explicit: false })} /> : null,
  };
}
