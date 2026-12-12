import { useLayoutEffect, useRef } from "react";
import { DockCardRegion } from "../dock/DockRegions";
import type { PanelHosts } from "../dock/hosts";
import { MOTION_EASE, MOTION_MS } from "../motion";
import { useRegionPresence } from "../pageTransition";

const FOLD_MS = MOTION_MS.slower;
const slots = (node: HTMLElement) => [...node.querySelectorAll<HTMLElement>("[data-dock-slot]")];

/** The chat Dock no longer owns the old slots. Keep only their paint for the exit. */
function snapshot(source: HTMLElement, hosts: PanelHosts) {
  const scroll: Array<() => void> = [];
  // Walk the two trees together, skipping SVG subtrees. Keep only non-zero
  // offsets, without looking up every cloned icon or guessing scrollport classes.
  const remember = (source: Element, clone: Element) => {
    if (!(source instanceof HTMLElement)) return;
    const { scrollLeft, scrollTop } = source;
    if (scrollLeft || scrollTop) scroll.push(() => { clone.scrollTop = scrollTop; clone.scrollLeft = scrollLeft; });
    for (let src = source.firstElementChild, dst = clone.firstElementChild; src && dst; src = src.nextElementSibling, dst = dst.nextElementSibling) remember(src, dst);
  };
  const copy = (node: HTMLElement) => {
    const clone = node.cloneNode(true) as HTMLElement;
    remember(node, clone);
    return clone;
  };
  const root = copy(source), copies = slots(root);
  slots(source).forEach((slot, i) => {
    const body = hosts.contentForSlot(slot);
    if (!body || body.hidden || slot.contains(body)) return;
    const clone = copy(body);
    clone.removeAttribute("style");
    clone.setAttribute("data-dock-embedded", "");
    copies[i]!.style.position = "relative";
    copies[i]!.append(clone);
  });
  for (const node of root.querySelectorAll("[id]")) node.removeAttribute("id");
  return (stage: HTMLElement) => { stage.replaceChildren(root); scroll.forEach(restore => restore()); };
}

/** The split takes its final size once. Reveal paint, not flex-basis: resizing
 * a live slot every frame makes the entire fixed-host Dock measure itself. */
export function SidebarDockCards({ shown, expanded, share, visible, hosts }: {
  shown: boolean; expanded: boolean; share: number; visible: boolean; hosts: PanelHosts;
}) {
  const region = useRef<HTMLDivElement>(null), live = useRef<HTMLDivElement>(null), ghost = useRef<HTMLDivElement>(null);
  const still = useRef<ReturnType<typeof snapshot> | null>(null);
  const paintedHosts = useRef(hosts);
  useLayoutEffect(() => { paintedHosts.current = hosts; }, [hosts]);
  const start = useRef({ opacity: 0, height: 0, folded: false });
  const phase = useRegionPresence(shown, FOLD_MS, entering => {
    const box = region.current;
    start.current = { opacity: box ? Number(getComputedStyle(box).opacity) : 0,
      height: box?.offsetHeight ?? 0, folded: box?.classList.contains("is-folded") ?? false };
    still.current = !entering && live.current ? snapshot(live.current, paintedHosts.current) : null;
  });
  const leaving = phase === "leave";
  useLayoutEffect(() => {
    const box = region.current;
    if (!phase || !box) { still.current = null; return; }
    const stage = ghost.current ?? box;
    if (ghost.current) still.current?.(stage);
    const { top, height } = stage.getBoundingClientRect();
    const from = start.current.opacity, to = phase === "leave" ? 0 : 1;
    const options: KeyframeAnimationOptions = { duration: FOLD_MS, easing: MOTION_EASE.emphasis, fill: "both" };
    const animations: Animation[] = [], observers: MutationObserver[] = [];
    const play = (node: Element, frames: Keyframe[]) => {
      if (!node.animate) return;
      const animation = node.animate(frames, options);
      const clock = animations[0]?.startTime;
      if (clock != null) animation.startTime = clock;
      animations.push(animation);
    };
    const fade = (node: Element) => play(node, [{ opacity: from }, { opacity: to }]);
    const reveal = (node: Element, offset: number) => play(node, [from, to].map(progress => ({
      clipPath: `inset(${(1 - progress) * height - offset}px 0 0)`,
    })));
    fade(box);
    reveal(stage, 0);
    // Bodies in the fixed host layer do not inherit the sidebar's clip. Keep
    // their own dock clipping intact and reveal their content from the same edge.
    if (!leaving) for (const slot of slots(box)) {
      const body = hosts.contentForSlot(slot);
      if (!body || box.contains(body)) continue;
      fade(body);
      const offset = slot.getBoundingClientRect().top - top;
      for (const child of body.children) reveal(child, offset);
      // A deferred body can arrive after its slot. Join the existing sweep;
      // don't start a second entrance or display it above the reveal edge.
      const observer = new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) if (node instanceof Element) reveal(node, offset);
      });
      observer.observe(body, { childList: true });
      observers.push(observer);
    }
    return () => {
      observers.forEach(observer => observer.disconnect());
      animations.forEach(animation => animation.cancel());
    };
  }, [phase, leaving, hosts]);
  if (!shown && !leaving) return null;
  return <div ref={region} className={`dock-left-cards${(leaving ? start.current.folded : !expanded) ? " is-folded" : ""}`}
    data-motion={phase} inert={leaving || undefined} aria-hidden={leaving || undefined}
    style={{ flex: leaving ? "0 0 0px" : expanded ? `1 1 ${share}%` : "0 0 auto" }}>
    {leaving ? <div ref={ghost} className="dock-left-ghost" style={{ height: start.current.height }} />
      : <div ref={live} className="dock-left-live"><DockCardRegion region="left" visible={visible} /></div>}
  </div>;
}
