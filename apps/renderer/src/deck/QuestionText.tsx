import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";

/** Measure actual wrapping, including changes in the reading column and font size. */
export function QuestionText({ children }: { children: ReactNode }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const id = useId();
  const text = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useLayoutEffect(() => {
    const element = text.current!;
    const measure = () => {
      if (!expanded) setOverflow(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    if (expanded || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    observer.observe(element.firstElementChild!);
    return () => observer.disconnect();
  }, [expanded]);

  useLayoutEffect(() => {
    if (!overflow) return;
    const element = text.current!;
    const card = element.closest<HTMLElement>(".ask-card, .approval-card") ?? element.parentElement!;
    const toggle = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || event.key.toLowerCase() !== "o"
        || event.isComposing || element.closest("[inert], [hidden]")) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setExpanded(value => !value);
    };
    card.addEventListener("keydown", toggle, true);
    return () => card.removeEventListener("keydown", toggle, true);
  }, [overflow]);

  return <div className="dk-question">
    <div ref={text} id={id} className={`dk-sub${expanded ? "" : " dk-question-clamped"}`}><div>{children}</div></div>
    {overflow ? <button type="button" className="btn small ghost" aria-controls={id} aria-expanded={expanded}
      aria-keyshortcuts="Control+O" onClick={() => setExpanded(value => !value)}>
      {expanded ? (zh ? "收起问题" : "Collapse question") : (zh ? "展开问题" : "Expand question")}
      <kbd>Ctrl+O</kbd>
    </button> : null}
  </div>;
}
