import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject, type UIEvent } from "react";
import { cancelConversationReflow, isConversationReflowing, isConversationReflowScroll, registerConversationScroll } from "./conversationReflow";
import { CONVERSATION_REVEAL } from "./conversationReveal";
import { MOTION_MS, motionReduced } from "../motion";

export const FOLLOW_THRESHOLD_PX = 72;
export const AT_TAIL_PX = 1;
/** 主动脱离后的回钉冷却窗口。向上滚轮/拖动的头几拍，平滑滚动的中间位置还在
 *  FOLLOW_THRESHOLD_PX 以内，此刻按「接近底部」回钉，贴底 writer 会在下一帧
 *  内容增长时把页面拽回底部——观感是滚一格被弹回去，滚很多下才挣脱。 */
export const UNPIN_REPIN_GRACE_MS = 500;
/** The tail glide closes about 63% of the remaining distance in this long: a line lands in ~3 of these. */
const GLIDE_TAU_MS = MOTION_MS.base / 3;
/** A conversation opening (or switching) lands at its tail at once for this long. */
const GLIDE_AFTER_OPEN_MS = MOTION_MS.flash;
/** Growth taller than this share of the viewport lands at once: gliding it would scroll past unread text. */
const GLIDE_MAX_VIEWPORTS = 0.75;
export type ScrollDirection = "up" | "down";
export function distanceFromBottom(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): number { return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight); }
export function shouldFollow(distance: number, threshold = FOLLOW_THRESHOLD_PX): boolean { return distance <= threshold; }
export function keyScrollDirection(key: string): ScrollDirection | null {
  if (["ArrowUp", "PageUp", "Home"].includes(key)) return "up";
  if (["ArrowDown", "PageDown", "End", " "].includes(key)) return "down";
  return null;
}
export type ScrollBoxLike = { readonly scrollTop: number; readonly scrollHeight: number; readonly clientHeight: number; readonly containsOverscroll: boolean };
export function innerAbsorbsScroll(chain: readonly ScrollBoxLike[], direction: ScrollDirection): boolean {
  return chain.some((box) => {
    if (box.scrollHeight - box.clientHeight <= 1) return false;
    if (box.containsOverscroll) return true;
    return direction === "up" ? box.scrollTop > 1 : box.scrollHeight - box.clientHeight - box.scrollTop > 1;
  });
}
function nestedScrollChain(target: EventTarget | null, root: HTMLElement): ScrollBoxLike[] {
  const boxes: ScrollBoxLike[] = [];
  let node = target instanceof HTMLElement ? target : null;
  while (node !== null && node !== root) {
    const style = getComputedStyle(node);
    if (/(auto|scroll)/.test(style.overflowY)) boxes.push({ scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight, containsOverscroll: /^(contain|none)$/.test(style.overscrollBehaviorY) });
    node = node.parentElement;
  }
  return boxes;
}
export function bindTailGestures(el: HTMLElement, pinned: () => boolean, unpin: () => void): () => void {
  const canScroll = () => el.scrollHeight > el.clientHeight + 1;
  const wheel = (event: WheelEvent) => {
    if (pinned() && canScroll() && event.deltaY < 0 && !innerAbsorbsScroll(nestedScrollChain(event.target, el), "up")) unpin();
  };
  const key = (event: KeyboardEvent) => {
    if (pinned() && canScroll() && keyScrollDirection(event.key) === "up") unpin();
  };
  const scrollbar = (event: PointerEvent) => {
    if (event.target === el && pinned() && canScroll() && event.clientX >= el.getBoundingClientRect().right - Math.max(12, el.offsetWidth - el.clientWidth)) unpin();
  };
  let touchY: number | null = null;
  const touchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null; };
  const touchMove = (event: TouchEvent) => {
    const y = event.touches[0]?.clientY;
    if (pinned() && canScroll() && touchY !== null && y !== undefined && y > touchY + 2) unpin();
    if (y !== undefined) touchY = y;
  };
  el.addEventListener("wheel", wheel, { passive: true });
  el.addEventListener("keydown", key);
  el.addEventListener("pointerdown", scrollbar);
  el.addEventListener("touchstart", touchStart, { passive: true });
  el.addEventListener("touchmove", touchMove, { passive: true });
  return () => {
    el.removeEventListener("wheel", wheel);
    el.removeEventListener("keydown", key);
    el.removeEventListener("pointerdown", scrollbar);
    el.removeEventListener("touchstart", touchStart);
    el.removeEventListener("touchmove", touchMove);
  };
}
export type ScrollAnchor = { readonly itemId: string; readonly offset: number; readonly scrollTop: number; readonly scrollHeight: number };
export function captureAnchor(scroller: HTMLElement): ScrollAnchor | null {
  const metrics = { scrollTop: scroller.scrollTop, scrollHeight: scroller.scrollHeight };
  const top = scroller.getBoundingClientRect().top;
  for (const node of scroller.querySelectorAll<HTMLElement>("[data-item-id]")) {
    const rect = node.getBoundingClientRect();
    if (rect.bottom >= top) return { itemId: node.dataset.itemId ?? "", offset: rect.top - top, ...metrics };
  }
  // Still worth an anchor: the metrics alone let `restoreAnchor` compensate.
  return { itemId: "", offset: 0, ...metrics };
}
export function firstItemId(scroller: HTMLElement): string | null { return scroller.querySelector<HTMLElement>("[data-item-id]")?.dataset.itemId ?? null; }
/**
 * Restore the reading position after older pages are prepended.
 *
 * Under virtualization the anchored row is frequently no longer mounted by the
 * time this runs, so the DOM lookup cannot be the only strategy — returning
 * early there silently drops the reader wherever the browser left them. Fall
 * back to compensating by however much the scrollable content grew above.
 */
export function restoreAnchor(scroller: HTMLElement, anchor: ScrollAnchor): void {
  const node = anchor.itemId.length === 0
    ? undefined
    : Array.from(scroller.querySelectorAll<HTMLElement>("[data-item-id]")).find((item) => item.dataset.itemId === anchor.itemId);
  if (node !== undefined) {
    const delta = node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
    if (Math.abs(delta) > 0.5) scroller.scrollTop += delta;
    return;
  }
  const grew = scroller.scrollHeight - anchor.scrollHeight;
  if (grew > 0.5) scroller.scrollTop = anchor.scrollTop + grew;
}
export function conversationFollowKey(state: { readonly liveTools: Record<string, { readonly output?: string }>; readonly liveMessages: Record<string, { readonly blocks: readonly { readonly text: string }[] }> }): string {
  let tools = 0, toolChars = 0, blocks = 0, chars = 0;
  for (const tool of Object.values(state.liveTools)) { tools++; toolChars += tool.output?.length ?? 0; }
  for (const message of Object.values(state.liveMessages)) for (const block of message.blocks) { blocks++; chars += block.text.length; }
  return `${tools}:${toolChars}|${blocks}:${chars}`;
}
export function useConversationScroll({ scrollerRef, identityKey, itemCount, loadingOlder, pin = "bottom", contentKey = "", settling = false }: {
  scrollerRef: RefObject<HTMLElement | null>; identityKey: string; itemCount: number; loadingOlder: boolean; pin?: "top" | "bottom"; contentKey?: string; settling?: boolean;
}) {
  const pinned = useRef(pin === "bottom");
  const anchor = useRef<ScrollAnchor | null>(null);
  const previousFirst = useRef<string | null>(null);
  /** 上一拍 scrollTop：onScroll 判方向用。回钉只认「向下运动」，向上滚动期间
   *  一律不回钉，滚轮回弹的根因就是旧逻辑在向上平滑滚动的第一拍就抢回了钉。 */
  const lastScrollTop = useRef(0);
  /** 上次贴底写入的 scrollTop。原生滚动条 / minimap 拖动没有滚轮手势可脱离，
   *  只有确实离开该位置向上拖时才视为主动脱离；内容增长那一拍 scrollTop 未动
   *  （distance 只因 scrollHeight 变大），不会被误判。 */
  const lastStickTop = useRef(0);
  const unpinnedAt = useRef(0);
  const [follow, setFollow] = useState(pin === "bottom");
  const [hasNewContent, setHasNewContent] = useState(false);
  /**
   * The transcript's single tail writer.
   *
   * Nothing else may assign `scroller.scrollTop` to follow the tail. One
   * ResizeObserver watches the `.convo-doc` box, and that is enough because
   * every growth inside the transcript is in normal flow — a streaming line, an
   * expanding tool card, a mounted virtual row (see ConversationVirtualList):
   * the document grows in the same layout pass, so this writer runs in that
   * frame's pre-paint ResizeObserver window and the reader sees no intermediate
   * position.
   */
  const glideFrame = useRef(0);
  const openedAt = useRef(0);
  const viewportHeight = useRef(0);
  const stopGlide = useCallback(() => {
    if (glideFrame.current !== 0) cancelAnimationFrame(glideFrame.current);
    glideFrame.current = 0;
  }, []);
  /*
   * `glide` is for content that grew while you watch (a message arriving, a
   * line of a streaming reply, a growing log): the tail is caught up over
   * a few frames instead of in one, so each new line slides in rather than
   * jumping the text by a line height. Opening a conversation, a resized
   * window, reflow and large insertions still land in the same frame.
   */
  const stickToTail = useCallback((glide = false) => {
    const el = scrollerRef.current;
    if (el === null || !pinned.current) return;
    const gap = el.scrollHeight - el.clientHeight - el.scrollTop;
    const snap = !glide || gap <= 1 || gap > el.clientHeight * GLIDE_MAX_VIEWPORTS
      || performance.now() - openedAt.current < GLIDE_AFTER_OPEN_MS
      || typeof requestAnimationFrame !== "function" || motionReduced() || isConversationReflowing(el);
    if (snap) {
      stopGlide();
      el.scrollTop = el.scrollHeight;
      lastStickTop.current = el.scrollTop;
      lastScrollTop.current = el.scrollTop;
      return;
    }
    if (glideFrame.current !== 0) return;
    let last = 0;
    const step = (now: number) => {
      glideFrame.current = 0;
      if (!pinned.current || !el.isConnected) return;
      const target = el.scrollHeight - el.clientHeight;
      const remaining = target - el.scrollTop;
      if (remaining <= 0.5) return;
      const elapsed = last === 0 ? 16 : Math.min(MOTION_MS.fast, Math.max(0, now - last));
      last = now;
      const prevTop = el.scrollTop;
      const move = Math.max(1, remaining * (1 - Math.exp(-elapsed / GLIDE_TAU_MS)));
      el.scrollTop = Math.min(target, prevTop + move);
      lastStickTop.current = el.scrollTop;
      lastScrollTop.current = el.scrollTop;
      // Non-integer DPI scaling (e.g. 125%/150% on Windows) can clamp scrollTop
      // slightly below the integer `scrollHeight - clientHeight`; stop once
      // scrollTop stops advancing so rAF never spins while idle.
      if (el.scrollTop <= prevTop + 0.01) return;
      if (target - el.scrollTop <= 0.5) return;
      glideFrame.current = requestAnimationFrame(step);
    };
    glideFrame.current = requestAnimationFrame(step);
  }, [scrollerRef, stopGlide]);
  useEffect(() => stopGlide, [stopGlide]);
  /* 脱离即亮「回到最新」：读者主动离开尾部（手势/锚定/加载更早），不管之后有没有
     新内容到达，按钮都要出现——它此刻的功能是「回去的入口」，不只是「新内容提示」。
     （按钮已外发为宿主 slot，固定在输入框右上角；此处状态与 sticky 时代一致。）
     注意：若内容未溢出一屏（scrollHeight <= clientHeight + 1），整篇内容已全可见，
     不存在离底状态，此时严禁点亮按钮。 */
  const setPinned = useCallback((value: boolean) => {
    pinned.current = value;
    setFollow(value);
    if (value) {
      setHasNewContent(false);
    } else {
      const el = scrollerRef.current;
      const canScroll = el !== null && el.scrollHeight > el.clientHeight + 1;
      if (pin === "bottom" && canScroll) {
        setHasNewContent(true);
      } else {
        setHasNewContent(false);
      }
      unpinnedAt.current = Date.now();
    }
  }, [pin, scrollerRef]);
  const detachFromLatest = useCallback(() => {
    stopGlide();
    const el = scrollerRef.current;
    if (el !== null) cancelConversationReflow(el);
    setPinned(false);
  }, [scrollerRef, setPinned, stopGlide]);
  const jumpToLatest = useCallback(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    cancelConversationReflow(el);
    setPinned(true);
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  }, [scrollerRef, setPinned]);
  useEffect(() => {
    const el = scrollerRef.current;
    el?.addEventListener(CONVERSATION_REVEAL, detachFromLatest);
    return () => el?.removeEventListener(CONVERSATION_REVEAL, detachFromLatest);
  }, [scrollerRef, detachFromLatest]);
  const preparePrepend = useCallback(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    cancelConversationReflow(el, "prepend");
    anchor.current = captureAnchor(el);
    previousFirst.current = firstItemId(el);
    setPinned(false);
  }, [scrollerRef, setPinned]);
  const welcomeAtTop = useRef<HTMLElement | null>(null);
  const onScroll = useCallback((event: UIEvent<HTMLElement>) => {
    const el = event.currentTarget;
    if (pin === "top") {
      welcomeAtTop.current = el.scrollTop === 0 ? el : null;
      return;
    }
    if (el.clientHeight === 0) return;
    // The reader may have moved since a history request started. Preserve
    // their latest offset when that page arrives, even if its row unmounts.
    if (loadingOlder && anchor.current) {
      const pending = anchor.current;
      const delta = el.scrollTop - pending.scrollTop;
      if (delta) anchor.current = { ...pending, scrollTop: el.scrollTop, offset: pending.offset - delta };
    }
    // A block-anchor correction is not user navigation. In particular, a
    // shrinking width/font reflow must not re-pin a detached reader merely
    // because the corrected scrollTop is now within the follow threshold.
    if (isConversationReflowScroll(el)) { lastScrollTop.current = el.scrollTop; return; }
    const canScroll = el.scrollHeight > el.clientHeight + 1;
    if (!canScroll) {
      if (pin === "bottom" && !pinned.current) {
        pinned.current = true;
        setFollow(true);
      }
      setHasNewContent(false);
      return;
    }
    const distance = distanceFromBottom(el);
    const movingDown = el.scrollTop > lastScrollTop.current + 0.5;
    lastScrollTop.current = el.scrollTop;
    // 原生滚动条 / minimap 向上拖动没有滚轮手势，在此脱离跟随。
    // Cached text exists before the first measured viewport. Replacing its
    // estimates can clamp scrollTop; that correction is not a user gesture.
    if (!settling && pinned.current && !movingDown && el.scrollTop < lastStickTop.current - 24 && distance > FOLLOW_THRESHOLD_PX) {
      setPinned(false);
      return;
    }
    if (pinned.current) {
      if (distance <= AT_TAIL_PX) setHasNewContent(false);
      return;
    }
    // 回钉只认「向下运动」；主动脱离后的冷却窗口内，也只有真正贴到 1px 以内
    // （向下滚回底部）才回钉。向上平滑滚动的中间距离无论多小都不再抢回钉。
    const cooling = Date.now() - unpinnedAt.current < UNPIN_REPIN_GRACE_MS;
    if (distance <= AT_TAIL_PX) {
      setPinned(true);
    } else if (movingDown && (!cooling && shouldFollow(distance))) {
      setPinned(true);
    }
  }, [loadingOlder, pin, setPinned, settling]);
  useEffect(() => { const el = scrollerRef.current; return el ? bindTailGestures(el, () => pinned.current, () => setPinned(false)) : undefined; }, [identityKey, scrollerRef, setPinned]);
  /* Identity reset must run before the initial ResizeObserver stick. A reader
     may have left the previous session halfway up; the new session still opens
     at its own tail before it becomes visible. */
  useLayoutEffect(() => { stopGlide(); openedAt.current = performance.now(); pinned.current = pin === "bottom"; setFollow(pin === "bottom"); setHasNewContent(false); anchor.current = null; lastScrollTop.current = 0; lastStickTop.current = 0; unpinnedAt.current = 0; }, [identityKey, pin, stopGlide]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    return el === null ? undefined : registerConversationScroll(el, identityKey, () => pinned.current);
  }, [identityKey, scrollerRef]);
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const doc = el?.querySelector<HTMLElement>(".convo-doc, .sa-inspect-doc") ?? null;
    if (el === null) return;
    // Establish the initial position in the same pre-paint layout pass. Later
    // content/virtualizer growth is owned exclusively by the observer.
    // Top-pinned surfaces (welcome) open at 0 — nothing else ever writes this
    // position, so a switch away from a bottom-pinned transcript lands the
    // welcome at its top instead of wherever the transcript was scrolled.
    if (pin === "top") {
      // Reusing the same unscrolled welcome surface needs no layout read
      // or scroll write while the new draft is taking keyboard focus.
      if (welcomeAtTop.current !== el) el.scrollTop = 0;
      welcomeAtTop.current = el;
      return;
    }
    welcomeAtTop.current = null;
    if (doc === null || typeof ResizeObserver !== "function") return;
    // Height transitions already interpolate their own movement. A second
    // scroll glide falls a frame behind the tool, even in a single-card batch.
    const moving = new Set<Element>();
    let finalResize = false;
    const disclosure = (event: TransitionEvent) => {
      const node = event.target;
      if (event.propertyName !== "grid-template-rows" || !(node instanceof Element) ||
          !node.matches(".tl-card, .batch-chain, .batch-sum-track")) return;
      if (event.type === "transitionrun") moving.add(node);
      else finalResize = moving.delete(node) || finalResize;
    };
    const transitions = ["transitionrun", "transitionend", "transitioncancel"] as const;
    for (const event of transitions) doc.addEventListener(event, disclosure);
    const handleResize = () => {
      // A background tab reports zero height. It has not reached the tail.
      if (el.clientHeight === 0) return;
      if (el.scrollHeight <= el.clientHeight + 1 && !isConversationReflowing(el)) {
        pinned.current = true;
        setFollow(true);
        setHasNewContent(false);
      }
      if (pinned.current) {
        // The transcript grew inside an unchanged viewport: glide. The
        // viewport itself changed size (window, composer, panels): land.
        const resized = el.clientHeight !== viewportHeight.current;
        viewportHeight.current = el.clientHeight;
        for (const node of moving) if (!node.isConnected) moving.delete(node);
        const handoff = doc.querySelector(".ev-batch.is-running:not(.is-single)");
        stickToTail(!resized && !handoff && !moving.size && !finalResize);
        finalResize = false;
      }
    };
    viewportHeight.current = el.clientHeight;
    const observer = new ResizeObserver(handleResize);
    observer.observe(doc);
    observer.observe(el);
    stickToTail();
    return () => {
      observer.disconnect();
      for (const event of transitions) doc.removeEventListener(event, disclosure);
    };
  }, [identityKey, pin, scrollerRef, stickToTail]);
  useLayoutEffect(() => {
    const el = scrollerRef.current; if (el === null) return;
    const pending = anchor.current;
    // Virtualized lists may keep the same first mounted row across a prepend,
    // so a grown scroll height counts as "the page landed" too.
    if (pending !== null && !loadingOlder && (firstItemId(el) !== previousFirst.current || el.scrollHeight > pending.scrollHeight + 0.5)) {
      restoreAnchor(el, pending); anchor.current = null; return;
    }
    if (pin === "top") return;
    if (pinned.current) {
      stickToTail(!settling);
      setHasNewContent(false);
      return;
    }
    // Prepending older pages is not new content: flagging it pops "back to
    // latest" while the reader is deliberately moving away from the tail.
    if (!loadingOlder && anchor.current === null) setHasNewContent(distanceFromBottom(el) > AT_TAIL_PX);
  }, [contentKey, itemCount, loadingOlder, pin, scrollerRef, stickToTail, settling]);
  return { follow, hasNewContent, onScroll, jumpToLatest, preparePrepend, detachFromLatest };
}
