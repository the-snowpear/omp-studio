import { useLayoutEffect, useState } from "react";

const modes = ["full", "tools", "compact", "minimal"] as const;
type Mode = typeof modes[number];
type Widths = Record<Exclude<Mode, "minimal">, number>;
const measurements = new WeakMap<HTMLElement, { signature: string; widths: Widths }>();

/** Menus extend outside the toolbar. Only their triggers participate in this row. */
function controlsSignature(items: Element[]) {
  return JSON.stringify(items.map(item => {
    const controls = item.matches(".cb-group, .cmp-mode-cluster") ? [...item.children]
      : item.matches(".queue-edit") ? [item] : [item.firstElementChild];
    return [item.className, ...controls.map(control => control && [control.className,
      control.matches(".prompt-history, .dictation-control") ? "" : control.textContent,
      Boolean(control.querySelector(".cmp-task-dot"))])];
  }));
}

function measureWidths(view: Window, items: Element[], ruler: Element, current: Mode): Widths {
  const metrics = view.getComputedStyle(ruler);
  const gap = parseFloat(metrics.columnGap);
  let full = 2 * parseFloat(metrics.paddingLeft) + (items.length - 1) * gap;
  let toolsSaving = 0;
  let compactSaving = 0;
  for (const item of items) {
    if (item.classList.contains("spacer")) continue;
    let width = item.getBoundingClientRect().width;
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
    full += width;
  }
  return { full, tools: full - toolsSaving, compact: full - toolsSaving - compactSaving };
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
    const measure = () => {
      frame = 0;
      const available = width || bar.getBoundingClientRect().width;
      const ruler = bar.querySelector(".cmp-bar-metrics");
      if (!available || !ruler) return;
      const items = [...bar.children];
      const html = doc.documentElement;
      const signature = JSON.stringify([controlsSignature(items), html.lang, html.dataset.density, html.style.cssText,
        reading?.dataset.readingNarrow, reading?.dataset.readingShort]);
      const current = (bar.dataset.collapse ?? "full") as Mode;
      let cached = measurements.get(bar);
      if (cached?.signature !== signature) {
        cached = { signature, widths: measureWidths(view, items, ruler, current) };
        measurements.set(bar, cached);
      }
      const next = modes.find(mode => mode === "minimal" || cached.widths[mode] <= available + 1)!;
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
    const mutation = new view.MutationObserver(schedule);
    mutation.observe(bar, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-expanded", "hidden"] });
    mutation.observe(doc.documentElement, { attributes: true, attributeFilter: ["style", "lang", "data-density"] });
    if (reading) mutation.observe(reading, { attributes: true, attributeFilter: ["data-reading-short", "data-reading-narrow"] });
    const fontsChanged = () => { measurements.delete(bar); schedule(); };
    doc.fonts?.addEventListener("loadingdone", fontsChanged);
    if (!resize) { view.addEventListener("resize", schedule); schedule(); }
    return () => {
      if (frame) view.cancelAnimationFrame(frame);
      resize?.disconnect();
      mutation.disconnect();
      doc.fonts?.removeEventListener("loadingdone", fontsChanged);
      if (!resize) view.removeEventListener("resize", schedule);
    };
  }, [bar]);
  return barRef;
}
