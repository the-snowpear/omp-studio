import { useLayoutEffect, useState } from "react";

const modes = ["full", "tools", "compact", "minimal"] as const;
type Mode = typeof modes[number];
type Widths = Record<Exclude<Mode, "minimal">, number>;

function measureWidths(view: Window, items: Element[], ruler: Element, current: Mode): Widths {
  const metrics = view.getComputedStyle(ruler);
  const gap = parseFloat(metrics.columnGap);
  let full = 2 * parseFloat(metrics.paddingLeft);
  let toolsSaving = 0;
  let compactSaving = 0;
  for (const item of items) {
    // The spacer contributes no width. Count one gap for every other control.
    if (item.classList.contains("spacer")) continue;
    let width = item.getBoundingClientRect().width;
    if (item.matches(".cmp-shortcuts-toggle")) {
      // Chat only needs a plus button once the three shortcuts collapse.
      toolsSaving -= width + gap;
      continue;
    }
    if (item.matches(".cb-shortcuts, .cmp-mode-cluster")) {
      width = Math.max(width, item.scrollWidth);
      toolsSaving += width + gap;
    } else if (item.matches(".queue-edit")) {
      const label = item.querySelector(".qe-label")!;
      const saving = label.getBoundingClientRect().width + parseFloat(view.getComputedStyle(item).columnGap);
      if (current !== "full") width += saving;
      toolsSaving += saving;
    } else {
      const pill = item.querySelector(":scope > .cmp-responsive-pill");
      if (pill) {
        const model = item.classList.contains("cmp-pill-wrap");
        if (current === "minimal" || (model && current === "compact")) {
          const parts = [...pill.children].filter(part => !part.classList.contains("cmp-compact-icon"));
          width = 2 * parseFloat(metrics.marginLeft) + (parts.length - 1) * parseFloat(view.getComputedStyle(pill).rowGap);
          for (const part of parts) {
            const natural = part.getBoundingClientRect().width;
            width += part.classList.contains("chip") ? Math.max(part.scrollWidth, natural) : natural;
          }
        }
        if (model) compactSaving += width - parseFloat(metrics.width);
      }
    }
    full += width + gap;
  }
  return { full, tools: full - toolsSaving, compact: full - toolsSaving - compactSaving };
}

function collapseMode(widths: Widths, available: number): Mode {
  return modes.find(mode => mode === "minimal" || widths[mode] <= available)!;
}

export function useComposerCollisionCollapse() {
  const [bar, barRef] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!bar) return;
    const doc = bar.ownerDocument;
    const view = doc.defaultView!;
    const reading = bar.closest<HTMLElement>(".convo-wrap");
    let frame = 0;
    let width = 0;
    let widths: Widths | undefined;
    const measure = () => {
      frame = 0;
      const available = width || bar.getBoundingClientRect().width;
      if (!available) return;
      const current = bar.dataset.collapse as Mode;
      // A resize only changes the space available. Measure the controls again
      // when their content, typography or the reading column's insets change.
      widths ??= measureWidths(view, [...bar.children], bar.querySelector(".cmp-bar-metrics")!, current);
      const next = collapseMode(widths, available);
      if (next === current) return;
      if (modes.indexOf(next) < modes.indexOf(current) && bar.querySelector('[aria-expanded="true"]')) return;
      bar.dataset.collapse = next;
    };
    const schedule = () => { if (!frame) frame = view.requestAnimationFrame(measure); };
    const Observer = view.ResizeObserver ?? globalThis.ResizeObserver;
    const resize = Observer && new Observer(([entry]) => {
      if (!entry) return;
      width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
      if (width) schedule();
    });
    resize?.observe(bar, { box: "border-box" });
    const invalidate = () => { widths = undefined; schedule(); };
    const mutation = new view.MutationObserver(invalidate);
    mutation.observe(bar, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-expanded", "hidden"] });
    mutation.observe(doc.documentElement, { attributes: true, attributeFilter: ["style", "lang", "data-density"] });
    if (reading) mutation.observe(reading, { attributes: true, attributeFilter: ["data-reading-short", "data-reading-narrow"] });
    doc.fonts?.addEventListener("loadingdone", invalidate);
    if (!resize) { view.addEventListener("resize", schedule); schedule(); }
    return () => {
      if (frame) view.cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation.disconnect();
      doc.fonts?.removeEventListener("loadingdone", invalidate);
      if (!resize) view.removeEventListener("resize", schedule);
    };
  }, [bar]);
  return barRef;
}
