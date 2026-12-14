import { useLayoutEffect, useRef, type RefObject } from "react";
import { surfaceWindow } from "../dock/SurfaceContext";

type PopoverOptions = {
  align: "left" | "right";
  placement?: "up" | "down";
  /** Portals have no positioned parent next to the trigger. */
  anchor?: RefObject<HTMLElement | null>;
  width?: number;
  maxHeight?: number;
};

const EDGE = 16;
const GAP = 10;
const TITLE_BAR = 36;

/** Measure the button wrapper, never the animated panel's bounding rectangle. */
export function useComposerPopover(open: boolean, { align, placement = "up", anchor, width, maxHeight }: PopoverOptions) {
  const panel = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = panel.current;
    const trigger = anchor ? anchor.current : element?.parentElement;
    if (!open || !element || !trigger) return;
    const win = surfaceWindow(trigger.ownerDocument);
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const w = width ? Math.min(width, win.innerWidth - 2 * EDGE) : element.offsetWidth;
      const ideal = align === "left" ? rect.left : rect.right - w;
      const left = Math.max(EDGE, Math.min(ideal, win.innerWidth - w - EDGE));
      const above = rect.top - GAP - TITLE_BAR;
      const below = win.innerHeight - rect.bottom - GAP - EDGE;
      const preferredSpace = placement === "up" ? above : below;
      const down = preferredSpace >= element.offsetHeight ? placement === "down" : below > above;
      const height = Math.max(0, Math.min(maxHeight ?? Infinity, down ? below : above));
      const edge = anchor ? `${(down ? rect.bottom : win.innerHeight - rect.top) + GAP}px` : `calc(100% + ${GAP}px)`;
      if (width) element.style.width = `${w}px`;
      const fromRight = !anchor && align === "right";
      element.style.left = fromRight ? "auto" : `${anchor ? left : left - rect.left}px`;
      element.style.right = fromRight ? `${rect.right - left - w}px` : "auto";
      element.style.top = down ? edge : "auto";
      element.style.bottom = down ? "auto" : edge;
      element.style.maxHeight = `${height}px`;
      element.style.setProperty("--cmp-menu-max-height", `${height}px`);
      element.style.setProperty("--pop-from", down ? "-1" : "1");
      element.dataset.placement = down ? "down" : "up";
    };
    place();
    const observer = win.ResizeObserver && new win.ResizeObserver(place);
    observer?.observe(trigger);
    observer?.observe(element);
    const bar = trigger.closest(".composer-bar");
    if (bar) observer?.observe(bar);
    const scroll = (event: Event) => {
      if (!(event.target instanceof win.Node && element.contains(event.target))) place();
    };
    win.addEventListener("resize", place);
    win.addEventListener("scroll", scroll, true);
    return () => {
      observer?.disconnect();
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", scroll, true);
    };
  }, [open, align, placement, anchor, width, maxHeight]);
  return panel;
}
