import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Keep the header in place and scroll only this list, never the conversation. */
export function CompletionList({ label, search, keyboardIndex, children }: {
  label: string;
  search?: string;
  keyboardIndex: number | undefined;
  children: ReactNode;
}) {
  const results = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    results.current!.scrollTop = 0;
  }, [search]);
  useLayoutEffect(() => {
    if (keyboardIndex === undefined) return;
    const list = results.current!;
    const active = list.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!active) return;
    const bounds = list.getBoundingClientRect(), item = active.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [keyboardIndex]);
  return <div ref={results} className="cm-mention-results" role="listbox" aria-label={label}>{children}</div>;
}
