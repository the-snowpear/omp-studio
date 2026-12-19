import { createContext, useContext, useLayoutEffect, useMemo, useState, type ComponentPropsWithRef } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n";
import { mentionAtOffset } from "./editorDom";
import { MentionMenu } from "./MentionMenu";
import { mentionScope, scopedMentionQuery } from "./mentionScopes";
import { quoteMentionPath } from "./serialize";
import type { MentionCandidate } from "./types";
import { useComposerPopover } from "./useComposerPopover";
import "./dialogFiles.css";

type Lookup = (query: string) => Promise<readonly MentionCandidate[]>;
export const DialogFiles = createContext<Lookup | undefined>(undefined);

/** Dialogs are text surfaces. Reuse the owning composer's file index without querying models or agents. */
export function DialogFileMenu({ anchor, query, onSelect, onDismiss }: {
  anchor: HTMLElement;
  query: string;
  onSelect(item: MentionCandidate): void;
  onDismiss(): void;
}) {
  const lookup = useContext(DialogFiles);
  const zh = useI18n().resolvedLanguage === "zh";
  const scoped = scopedMentionQuery("files", query);
  const scope = mentionScope(query);
  const [items, setItems] = useState<readonly MentionCandidate[]>([]);
  const [index, setIndex] = useState(0);
  const [keyboard, setKeyboard] = useState(false);
  const origin = useMemo(() => ({ current: anchor }), [anchor]);
  const panel = useComposerPopover(!!items.length, { align: "left", anchor: origin, width: 420, maxHeight: 300 });

  useLayoutEffect(() => {
    setItems([]);
    if (!lookup || (scope && scope !== "files")) return;
    let active = true;
    void lookup(scoped).then(rows => {
      if (!active) return;
      setIndex(0);
      setKeyboard(false);
      setItems(rows.filter(item => !!item.path && (item.kind === "file" || item.kind === "dir")));
    }, () => {});
    return () => { active = false; };
  }, [lookup, scope, scoped, zh]);

  useLayoutEffect(() => {
    if (!items.length) return;
    const handle = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === "Escape") onDismiss();
      else if (event.key === "Tab" || event.key === "Enter") onSelect(items[index]!);
      else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
        setKeyboard(true);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    anchor.addEventListener("keydown", handle);
    return () => anchor.removeEventListener("keydown", handle);
  }, [anchor, items, index, onSelect, onDismiss]);

  if (!items.length) return null;
  return createPortal(<div ref={panel} className="dialog-file-menu">
    <MentionMenu trigger="@" query={scoped} items={items} activeIndex={index} keyboardActive={keyboard}
      onHover={item => { setIndex(items.indexOf(item)); setKeyboard(false); }} onSelect={onSelect} />
  </div>, anchor.ownerDocument.body);
}

type TextControl = HTMLInputElement | HTMLTextAreaElement;
type Props = { onText(text: string): void; value: string; paths?: boolean } & (
  | ({ as: "input" } & Omit<ComponentPropsWithRef<"input">, "value" | "onChange">)
  | ({ as: "textarea" } & Omit<ComponentPropsWithRef<"textarea">, "value" | "onChange">)
);

function atCaret(field: TextControl) {
  if (field.selectionStart === null || field.selectionStart !== field.selectionEnd) return null;
  const match = mentionAtOffset(field.value, field.selectionStart);
  return match?.trigger === "@" ? match : null;
}

/** Leave sensitive and structured inputs (password, URL, number, etc.) on their native path. */
export function DialogText({ onText, paths = true, ...props }: Props) {
  const [target, setTarget] = useState<{ field: TextControl; query: string }>();
  const track = (field: TextControl) => {
    const match = paths && field.type !== "password" && atCaret(field);
    setTarget(match ? { field, query: match.query } : undefined);
  };
  const changed = (event: { currentTarget: TextControl }) => {
    onText(event.currentTarget.value);
    track(event.currentTarget);
  };
  const dismiss = () => setTarget(undefined);
  function pick(item: MentionCandidate) {
    if (!target || !item.path) return;
    const { field, query } = target;
    const match = atCaret(field);
    if (!match || match.query !== query) { dismiss(); return; }
    const path = item.kind === "dir" ? item.path.replace(/[\\/]+$/u, "") + "/" : item.path;
    field.setRangeText(`@${quoteMentionPath(path)}${item.appendSpace === false ? "" : " "}`, match.start, match.end, "end");
    onText(field.value);
    track(field);
  }
  const selectionChanged = () => {
    if (target && atCaret(target.field)?.query !== target.query) dismiss();
  };
  const renderField = () => {
    if (props.as === "textarea") {
      const { as: _tag, ...textarea } = props;
      return <textarea {...textarea} onChange={changed} onSelect={selectionChanged} onBlur={dismiss} />;
    }
    const { as: _tag, ...input } = props;
    return <input {...input} onChange={changed} onSelect={selectionChanged} onBlur={dismiss} />;
  };
  return <>
    {renderField()}
    {target && !props.disabled && <DialogFileMenu anchor={target.field} query={target.query} onSelect={pick} onDismiss={dismiss} />}
  </>;
}
