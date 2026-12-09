import { useLayoutEffect, useRef } from "react";

/** Size tier of the top bar. `widthSource` is the full row when the top bar shares it with conversation tabs:
    there the top bar is only as wide as its own controls, so measuring itself would always land in "compact". */
export function useCompactTopbar(widthSource?: HTMLElement | null) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const source = widthSource ?? element;
    const Observer = source.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(([entry]) => {
      const width = entry?.borderBoxSize?.[0]?.inlineSize ?? entry?.contentRect.width;
      // Detached (an inactive conversation's top bar) or not laid out yet: keep the last tier.
      if (!width) return;
      const mode = width <= 520 ? "narrow" : width <= 1000 ? "compact" : "full";
      if (element.dataset.chromeSize !== mode) element.dataset.chromeSize = mode;
    });
    observer.observe(source, { box: "border-box" });
    return () => observer.disconnect();
  }, [widthSource]);
  return ref;
}
