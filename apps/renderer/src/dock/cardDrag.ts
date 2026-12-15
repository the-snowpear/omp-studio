import { isInstancePanelId, panelBaseId, type PanelId } from "./types";

export const usesNaturalHeight = (id: PanelId) => {
  const base = panelBaseId(id);
  return base !== "terminal" && base !== "browser" && base !== "computer" && base !== "agent-detail" && base !== "disassembler" && !isInstancePanelId(id);
};

export function contextCardGeometry(host: HTMLElement) {
  const card = host.querySelector<HTMLElement>(".context-card");
  const rows = card?.querySelector<HTMLElement>(".context-card-rows");
  if (!card || !rows) return null;
  const pixels = (value: string) => Number.parseFloat(value) || 0;
  const css = getComputedStyle(card);
  let fixed = pixels(css.paddingTop) + pixels(css.paddingBottom);
  for (const child of [...card.children].filter(child => child !== rows)) {
    const style = getComputedStyle(child);
    fixed += child.getBoundingClientRect().height + pixels(style.marginTop) + pixels(style.marginBottom);
  }
  const content = [...rows.children].reduce((height, row) => {
    const style = getComputedStyle(row);
    return height + row.getBoundingClientRect().height + pixels(style.marginTop) + pixels(style.marginBottom);
  }, 0);
  return { minimum: Math.ceil(fixed), natural: Math.ceil(fixed + content) };
}
