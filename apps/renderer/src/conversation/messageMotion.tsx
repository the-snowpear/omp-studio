import "./messageMotion.css";
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes, type ReactNode } from "react";
import { MOTION_EASE, MOTION_MS, STAGGER_MS, motionReduced } from "../motion";
import type { ComposerDoc } from "../composer/types";
import { timelineRowKey, type TimelineRow } from "./conversationViewModel";
import { AT_TAIL_PX, distanceFromBottom } from "./useConversationScroll";

/*
 * Message arrival choreography for the conversation transcript.
 *
 * Messages used to pop into the transcript fully formed. This module gives each
 * kind its own arrival, and keeps all of it out of the shared row components:
 *
 * - Your message lifts out of the composer and travels on an arc to its bubble
 *   (`armComposerLaunch` + `UserArrival`). The real bubble stays hidden while a
 *   ghost flies, and is shown in the frame the ghost lands.
 * - A reply arrives as a run: the avatar settles in on a spring, the name and
 *   the first block rise after it (`AssistantArrival`, CSS only).
 * - Streaming text inks in: the characters of each delta start faint and reach
 *   full colour over `--dur-slow` (`useStreamingInk`, in streamingInk.ts).
 *
 * Only messages that arrive while you watch animate. The transcript is
 * virtualized, so rows remount whenever they scroll back into view; the
 * arrival registry (`useMessageArrivals`) remembers which rows are new, so a
 * remount, a loaded page of history or a session switch never replays.
 */

// ---------- Arrival registry -------------------------------------------------

/** How long a new row counts as arriving: its first mount must land inside it. */
const FRESH_MS = 4000;
/** More new rows than this in one update is history arriving, not a message. */
const MAX_FRESH_PER_UPDATE = 3;

type Arrivals = { readonly isFresh: (key: string) => boolean };
const NEVER_FRESH: Arrivals = { isFresh: () => false };
const ArrivalContext = createContext<Arrivals>(NEVER_FRESH);

function liveRow(row: TimelineRow): boolean {
  return (row.type === "user" && row.pending !== undefined) || (row.type === "assistant" && row.status === "streaming");
}

function pendingUserRow(row: TimelineRow): boolean {
  return row.type === "user" && row.pending !== undefined;
}

type Registry = {
  seen: Map<string, TimelineRow["type"]>;
  fresh: Map<string, number>;
  rows: readonly TimelineRow[] | null;
  token?: object | null;
  scope?: string | undefined;
};

/**
 * Decides which rows are arriving. Pure bookkeeping on the row list, never on
 * mounted DOM, so virtualization cannot make an old row look new.
 *
 * - The first list a transcript shows is history, except rows that are live
 *   by definition (a Sending message, or a sole streaming reply on an empty start).
 *   Switching into an already-streaming session does not replay its arrival.
 * - Later, a new row appended after the last known one arrives, unless it
 *   replaces a row of its kind that left in the same update: the Sending row
 *   that becomes your saved message, a streamed reply that is saved. That is
 *   the same message continuing, and it has already arrived.
 * - Rows inserted before the known ones (an older page) never arrive.
 */
export function updateArrivals(
  registry: Registry,
  rows: readonly TimelineRow[],
  now: number,
  shapeToken?: object,
  scope?: string,
): void {
  const scopeChanged = scope !== undefined && registry.scope !== undefined && registry.scope !== scope;
  if (!scopeChanged && shapeToken !== undefined && registry.token === shapeToken) return;
  if (!scopeChanged && shapeToken === undefined && registry.rows === rows) return;
  registry.rows = rows;
  registry.token = shapeToken ?? null;
  registry.scope = scope;
  for (const [key, at] of registry.fresh) if (now - at > FRESH_MS) registry.fresh.delete(key);
  const keys = rows.map(timelineRowKey);
  const known = !scopeChanged && keys.some(key => registry.seen.has(key));
  if (!known) {
    if (scopeChanged) registry.fresh.clear();
    registry.seen.clear();
    rows.forEach((row, index) => {
      registry.seen.set(keys[index]!, row.type);
      // Mark a newly sent pending user row fresh; only mark a streaming assistant
      // fresh on initial mount if it has no prior saved history (never on session switch).
      if (pendingUserRow(row) || (!scopeChanged && rows.length === 1 && liveRow(row))) {
        registry.fresh.set(keys[index]!, now);
      }
    });
    return;
  }
  let lastKnown = -1;
  keys.forEach((key, index) => { if (registry.seen.has(key)) lastKnown = index; });
  const current = new Set(keys);
  const left = new Map<TimelineRow["type"], number>();
  for (const [key, type] of registry.seen) if (!current.has(key)) left.set(type, (left.get(type) ?? 0) + 1);
  const appended: number[] = [];
  rows.forEach((row, index) => {
    const key = keys[index]!;
    if (registry.seen.has(key)) return;
    if (index < lastKnown) return;
    const replaced = left.get(row.type) ?? 0;
    if (replaced > 0) { left.set(row.type, replaced - 1); return; }
    appended.push(index);
  });
  if (appended.length <= MAX_FRESH_PER_UPDATE) for (const index of appended) registry.fresh.set(keys[index]!, now);
  registry.seen.clear();
  rows.forEach((row, index) => registry.seen.set(keys[index]!, row.type));
}

function nextRegistrySnapshot(
  base: Registry,
  rows: readonly TimelineRow[],
  now: number,
  shapeToken?: object,
  scope?: string,
): Registry {
  const scopeChanged = scope !== undefined && base.scope !== undefined && base.scope !== scope;
  if (!scopeChanged && shapeToken !== undefined && base.token === shapeToken) return base;
  if (!scopeChanged && shapeToken === undefined && base.rows === rows) return base;
  const next: Registry = {
    seen: new Map(base.seen),
    fresh: new Map(base.fresh),
    rows: base.rows,
    token: base.token ?? null,
    scope: base.scope,
  };
  updateArrivals(next, rows, now, shapeToken, scope);
  return next;
}

/** One registry per transcript. Call during render, before rows mount. */
export function useMessageArrivals(
  rows: readonly TimelineRow[],
  shapeToken?: object,
  scope?: string,
): Arrivals {
  const committed = useRef<Registry>({ seen: new Map(), fresh: new Map(), rows: null, token: null, scope: undefined });
  const next = useMemo(
    () => nextRegistrySnapshot(committed.current, rows, Date.now(), shapeToken, scope),
    // `shapeToken` stays reference-equal across streaming text/tool deltas, keeping
    // streaming renders O(1) while still tracking row additions, replacements and scope switches.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shapeToken ?? rows, scope],
  );
  const activeFresh = useRef<Map<string, number>>(next.fresh);
  activeFresh.current = next.fresh;
  useLayoutEffect(() => {
    committed.current = next;
  }, [next]);
  return useMemo(() => ({ isFresh: (key: string) => {
    const at = activeFresh.current.get(key);
    return at !== undefined && Date.now() - at <= FRESH_MS;
  } }), []);
}

export function MessageArrivalProvider({ arrivals, children }: { arrivals: Arrivals; children: ReactNode }) {
  return <ArrivalContext.Provider value={arrivals}>{children}</ArrivalContext.Provider>;
}

/**
 * Whether this mount is the row's arrival. Read once: a row that keeps
 * rendering while it streams keeps the answer it mounted with.
 */
function useArrival(key: string): boolean {
  const arrivals = useContext(ArrivalContext);
  const first = useRef<boolean | null>(null);
  if (first.current === null) first.current = arrivals.isFresh(key);
  return first.current;
}

// ---------- Your message: the flight from the composer ------------------------

type LaunchThumb = {
  readonly element: HTMLElement;
  readonly from: DOMRect;
  readonly clip: string | undefined;
};

type Launch = {
  readonly armedAt: number;
  readonly host: HTMLElement;
  readonly ghost: HTMLElement;
  readonly lift: HTMLElement;
  readonly thumbs: readonly LaunchThumb[];
  readonly atTail: boolean;
  /** Where the first character of the draft sat, in viewport pixels. */
  readonly textLeft: number;
  readonly textTop: number;
  readonly timer: ReturnType<typeof setTimeout>;
  claimed: boolean;
};

type Flight = {
  readonly launch: Launch;
  readonly scroller: HTMLElement;
  readonly text: string;
  readonly draft: ComposerDoc | undefined;
  target: HTMLElement;
  readonly targets: Set<HTMLElement>;
  ghostLeft: number;
  ghostTop: number;
  frame: number;
  landed: boolean;
};

/** A launch nobody claims in this long was not a message (a slash command, a queued follow-up). */
const CLAIM_WINDOW_MS = 1200;
const launches: Launch[] = [];
const flights = new Set<Flight>();

const SKIP_ATTRIBUTES = ["id", "contenteditable", "data-placeholder", "aria-placeholder", "role", "tabindex", "aria-label", "aria-multiline"];

function inert<T extends Node>(node: T): T {
  if (!(node instanceof Element)) return node;
  for (const element of [node, ...node.querySelectorAll("*")]) {
    for (const name of SKIP_ATTRIBUTES) element.removeAttribute(name);
  }
  node.setAttribute("aria-hidden", "true");
  return node;
}

/** Fixed-position boxes inside a contained or transformed ancestor measure from it, not the viewport. */
function fixedOrigin(host: HTMLElement): { x: number; y: number } {
  const probe = document.createElement("div");
  probe.className = "msg-flight-probe";
  host.appendChild(probe);
  const rect = probe.getBoundingClientRect();
  probe.remove();
  return { x: rect.left, y: rect.top };
}

function place(element: HTMLElement, origin: { x: number; y: number }, rect: { left: number; top: number; width: number; height: number }) {
  element.style.left = `${rect.left - origin.x}px`;
  element.style.top = `${rect.top - origin.y}px`;
  element.style.width = `${rect.width}px`;
  element.style.height = `${rect.height}px`;
}

function dissolve(ghost: HTMLElement) {
  if (motionReduced() || typeof ghost.animate !== "function") { ghost.remove(); return; }
  const leave = ghost.animate([{ opacity: 1, translate: "0 0" }, { opacity: 0, translate: "0 calc(var(--shift-sm) * -1)" }], { duration: MOTION_MS.slow, easing: MOTION_EASE.in, fill: "forwards" });
  void leave.finished.then(() => ghost.remove(), () => ghost.remove());
}

/** Both strips follow document order. Lift only the pixels, never the edit/remove controls. */
function liftThumbs(composer: HTMLElement, ghost: HTMLElement, origin: { x: number; y: number }): LaunchThumb[] {
  const strip = composer.querySelector(".cm-thumbs");
  if (!strip) return [];
  const bounds = strip.getBoundingClientRect();
  return Array.from(strip.querySelectorAll("img"), image => {
    const from = image.getBoundingClientRect();
    // Images outside a scrolled strip emerge from its edge, not from another panel.
    from.x = Math.max(bounds.left - from.width, Math.min(from.left, bounds.right));
    const left = Math.max(0, bounds.left - from.left);
    const right = Math.max(0, from.right - bounds.right);
    const clip = left || right ? `inset(0 ${100 * right / from.width}% 0 ${100 * left / from.width}%)` : undefined;
    const element = document.createElement("div");
    element.className = "cm-thumb msg-flight-thumb";
    element.appendChild(image.cloneNode());
    place(element, origin, from);
    if (clip) element.style.clipPath = clip;
    ghost.appendChild(element);
    return { element, from, clip };
  });
}

function travel(start: number, end: number, progress: number) {
  return start + (end - start) * progress;
}

/**
 * Call just before the composer is cleared for a send. Lifts a copy of the
 * draft off the composer at the exact place it was typed, so clearing the
 * editor never shows an empty frame; the Sending row that mounts next claims
 * it and the copy flies to the bubble.
 */
export function armComposerLaunch(composer: HTMLElement | null): () => void {
  if (composer === null || motionReduced() || typeof document === "undefined") return () => {};
  const editor = composer.querySelector<HTMLElement>(".chip-composer-editor");
  if (editor === null) return () => {};
  const scroller = composer.closest(".convo-wrap, .workbench-main, main")?.querySelector<HTMLElement>(".convo-scroll") ?? document.querySelector<HTMLElement>(".convo-scroll");
  const atTail = scroller !== null && distanceFromBottom(scroller) <= AT_TAIL_PX;
  let host: HTMLElement | null = composer.parentElement;
  while (host !== null && scroller !== null && !host.contains(scroller)) host = host.parentElement;
  host ??= composer.parentElement ?? document.body;
  const style = getComputedStyle(editor);
  const rect = editor.getBoundingClientRect();
  const padLeft = Number.parseFloat(style.paddingLeft) || 0;
  const padTop = Number.parseFloat(style.paddingTop) || 0;
  const padRight = Number.parseFloat(style.paddingRight) || 0;
  const textLeft = rect.left + padLeft;
  const textTop = rect.top + padTop;
  const ghost = document.createElement("div");
  ghost.className = "msg-flight";
  ghost.setAttribute("aria-hidden", "true");
  const thumbs = liftThumbs(composer, ghost, { x: textLeft, y: textTop });
  if (!thumbs.length && !(editor.textContent ?? "").trim()) return () => {};
  const lift = inert(editor.cloneNode(true) as HTMLElement);
  lift.className = "msg-flight-lift";
  lift.style.fontFamily = style.fontFamily;
  lift.style.fontSize = style.fontSize;
  lift.style.fontWeight = style.fontWeight;
  lift.style.lineHeight = style.lineHeight;
  lift.style.letterSpacing = style.letterSpacing;
  lift.style.color = style.color;
  lift.style.whiteSpace = style.whiteSpace;
  lift.style.width = `${Math.max(0, rect.width - padLeft - padRight)}px`;
  ghost.appendChild(lift);
  host.appendChild(ghost);
  place(ghost, fixedOrigin(host), { left: textLeft, top: textTop, width: 0, height: 0 });
  const launch: Launch = {
    armedAt: performance.now(),
    host,
    ghost,
    lift,
    thumbs,
    atTail,
    textLeft,
    textTop,
    claimed: false,
    timer: setTimeout(() => {
      if (launch.claimed) return;
      launch.claimed = true;
      const index = launches.indexOf(launch);
      if (index >= 0) launches.splice(index, 1);
      dissolve(ghost);
    }, CLAIM_WINDOW_MS),
  };
  launches.push(launch);
  return () => {
    if (launch.claimed) return;
    launch.claimed = true;
    clearTimeout(launch.timer);
    const index = launches.indexOf(launch);
    if (index >= 0) launches.splice(index, 1);
    ghost.remove();
  };
}

function bubbleOf(row: HTMLElement): HTMLElement | null {
  return row.querySelector<HTMLElement>(".ev-copy-host > .ev-body") ?? row.querySelector<HTMLElement>(".ev-body");
}

function visibleIn(scroller: HTMLElement, rect: DOMRect): boolean {
  const view = scroller.getBoundingClientRect();
  return rect.bottom > view.top + 1 && rect.top < view.bottom - 1 && rect.height > 0;
}

function land(flight: Flight) {
  if (flight.landed) return;
  flight.landed = true;
  cancelAnimationFrame(flight.frame);
  flights.delete(flight);
  for (const row of flight.targets) {
    if (row.dataset.motion === "flight") row.dataset.motion = "landed";
  }
  flight.targets.clear();
  flight.launch.ghost.remove();
}

function thumbRects(row: HTMLElement) {
  return Array.from(row.querySelectorAll(".ev-thumbs .cm-thumb"), thumb => thumb.getBoundingClientRect());
}

function startFlight(launch: Launch, row: HTMLElement, scroller: HTMLElement, draft: ComposerDoc | undefined): boolean {
  const bubble = bubbleOf(row);
  if (bubble === null) return false;
  const from = bubble.getBoundingClientRect();
  // A tall new row can start below the viewport for one layout pass, before
  // the pinned transcript catches up with the collapsed composer.
  if (!visibleIn(scroller, from) && !(launch.atTail && from.height > 0)) return false;
  const yLayer = document.createElement("div");
  if (typeof yLayer.animate !== "function") return false;
  const bubbleStyle = getComputedStyle(bubble);
  const padLeft = Number.parseFloat(bubbleStyle.paddingLeft) || 0;
  const padTop = Number.parseFloat(bubbleStyle.paddingTop) || 0;
  const { ghost, lift, thumbs } = launch;
  const destinations = thumbs.length ? thumbRects(row) : [];
  // The skin is the bubble itself, rebuilt inside an `.ev-user` so every bubble
  // rule (theme colours, chips, links) applies to the copy as it does to the row.
  const skin = document.createElement("div");
  skin.className = "ev-user msg-flight-skin";
  const shell = inert(bubble.cloneNode(false) as HTMLElement);
  const ink = document.createElement("div");
  ink.className = "msg-flight-ink";
  for (const child of bubble.childNodes) {
    if (child.nodeType === Node.COMMENT_NODE) continue;
    ink.appendChild(inert(child.cloneNode(true)));
  }
  shell.appendChild(ink);
  skin.appendChild(shell);
  const xLayer = document.createElement("div");
  xLayer.className = "msg-flight-x";
  yLayer.className = "msg-flight-y";
  lift.style.left = `${padLeft}px`;
  lift.style.top = `${padTop}px`;
  yLayer.append(skin, lift);
  xLayer.appendChild(yLayer);
  ghost.appendChild(xLayer);
  const origin = fixedOrigin(launch.host);
  const ghostLeft = from.left - origin.x;
  const ghostTop = from.top - origin.y;
  place(ghost, origin, from);
  const dx = launch.textLeft - (from.left + padLeft);
  const dy = launch.textTop - (from.top + padTop);
  const timing = { duration: MOTION_MS.hero, fill: "both" } as const;
  const rise = { ...timing, easing: MOTION_EASE.nav };
  const slide = { ...timing, easing: MOTION_EASE.emphasis };
  const blend = { ...timing, easing: MOTION_EASE.standard };
  // Two axes, two curves: the rise leads and the sideways travel follows, so
  // the message leaves the composer upward and swings into place on an arc.
  const clock = yLayer.animate([{ translate: `0 ${dy}px` }, { translate: "0 0" }], rise);
  const sideways = xLayer.animate([{ translate: `${dx}px 0` }, { translate: "0 0" }], slide);
  // The bubble grows around the words on the way: fill and corner shadow.
  shell.animate([
    { backgroundColor: "transparent", boxShadow: "none", offset: 0 },
    { backgroundColor: "transparent", boxShadow: "none", offset: 0.12 },
    { backgroundColor: bubbleStyle.backgroundColor, boxShadow: "var(--shadow-sm, none)", offset: 0.7 },
    { backgroundColor: bubbleStyle.backgroundColor, boxShadow: "none", offset: 1 },
  ], blend);
  // The draft's own lines hand over to the bubble's lines while it travels.
  lift.animate([{ opacity: 1, offset: 0 }, { opacity: 1, offset: 0.1 }, { opacity: 0, offset: 0.46 }, { opacity: 0, offset: 1 }], blend);
  ink.animate([{ opacity: 0, offset: 0 }, { opacity: 0, offset: 0.1 }, { opacity: 1, offset: 0.46 }, { opacity: 1, offset: 1 }], blend);
  // Keep the two axes on the same document timeline as the bubble. A JS-only
  // transform would trail the compositor whenever a streaming render is busy.
  thumbs.forEach(({ element, from: source, clip }, index) => {
    const end = destinations[index];
    if (!end?.width) { element.remove(); return; }
    place(element, { x: from.left, y: from.top }, end);
    element.animate([{ translate: `${source.left - end.left}px 0` }, { translate: "0 0" }], slide);
    element.animate([
      { transform: `translateY(${source.top - end.top}px) scale(${source.width / end.width})` },
      { transform: "translateY(0) scale(1)" },
    ], rise);
    if (clip) element.animate([{ clipPath: clip }, { clipPath: "inset(0)" }], blend);
  });
  // Hide the real row only after the ghost and its animations are live.
  row.dataset.motion = "flight";
  launch.claimed = true;
  clearTimeout(launch.timer);
  const launchIndex = launches.indexOf(launch);
  if (launchIndex >= 0) launches.splice(launchIndex, 1);
  const flight: Flight = {
    launch,
    scroller,
    text: bubble.textContent ?? "",
    draft,
    target: row,
    targets: new Set([row]),
    ghostLeft,
    ghostTop,
    frame: 0,
    landed: false,
  };
  flights.add(flight);
  // The bubble can move while the copy is in the air (the transcript glides up
  // to make room, the Sending row becomes the saved one). The start of the path
  // stays where the draft was; its end follows the bubble.
  const follow = () => {
    if (flight.landed) return;
    const target = flight.target.isConnected ? bubbleOf(flight.target) : null;
    if (target !== null) {
      // Read all rects before writing styles, deriving the live fixed origin from
      // the ghost's own viewport box instead of inserting/removing a probe element.
      const now = target.getBoundingClientRect();
      const ghostRect = ghost.getBoundingClientRect();
      const liveOrigin = ghostRect.width > 0 || ghostRect.height > 0
        ? { x: ghostRect.left - flight.ghostLeft, y: ghostRect.top - flight.ghostTop }
        : origin;
      const ends = thumbs.length ? thumbRects(flight.target) : [];
      const y = clock.effect?.getComputedTiming().progress ?? 0;
      const x = sideways.effect?.getComputedTiming().progress ?? 0;
      const left = travel(from.left, now.left, x);
      const top = travel(from.top, now.top, y);
      flight.ghostLeft = left - liveOrigin.x;
      flight.ghostTop = top - liveOrigin.y;
      place(ghost, liveOrigin, { left, top, width: now.width, height: now.height });
      // Only the destination can change on handoff or reflow.
      ends.forEach((end, index) => {
        const initial = destinations[index];
        const thumb = thumbs[index];
        if (!initial || !thumb) return;
        thumb.element.style.left = `${travel(initial.left, end.left, x) - left}px`;
        thumb.element.style.top = `${travel(initial.top, end.top, y) - top}px`;
      });
    }
    flight.frame = requestAnimationFrame(follow);
  };
  flight.frame = requestAnimationFrame(follow);
  void clock.finished.then(() => land(flight), () => land(flight));
  return true;
}

/**
 * A user row mounted. Hides it while a flight carries its words in, starts
 * that flight when a launch is waiting, and otherwise lets the bubble settle
 * in place if the message is arriving (it came from elsewhere: another window,
 * a queued follow-up).
 */
function userRowMounted(row: HTMLElement, fresh: boolean, draft: ComposerDoc | undefined): void {
  const scroller = row.closest<HTMLElement>(".convo-scroll");
  if (scroller === null) { if (fresh) row.dataset.motion = "arrive"; return; }
  const text = bubbleOf(row)?.textContent ?? "";
  for (const flight of flights) {
    if (flight.scroller !== scroller || flight.landed) continue;
    // Runtime may have changed the displayed text while keeping the original draft.
    if (!flight.target.isConnected && ((draft && flight.draft === draft) || flight.text === text)) {
      flight.target = row;
      flight.targets.add(row);
      row.dataset.motion = "flight";
      return;
    }
  }
  if (!fresh) return;
  const now = performance.now();
  const launch = launches.find(candidate => !candidate.claimed && now - candidate.armedAt <= CLAIM_WINDOW_MS && candidate.host.contains(scroller));
  if (launch !== undefined && !motionReduced()) {
    if (startFlight(launch, row, scroller, draft)) return;
    // The bubble is out of view (you are reading further up) or WAAPI is unavailable: float the draft away.
    launch.claimed = true;
    clearTimeout(launch.timer);
    const launchIndex = launches.indexOf(launch);
    if (launchIndex >= 0) launches.splice(launchIndex, 1);
    dissolve(launch.ghost);
  }
  row.dataset.motion = "arrive";
}

type RowProps = HTMLAttributes<HTMLDivElement> & { readonly itemId: string; readonly children: ReactNode };

// Binding a draft to a Host session can mount the same submission in a new
// transcript. The first visible row owns its entrance, including across tabs.
const recentSubmissions = new Set<string>();
function claimSubmission(id: string) {
  if (recentSubmissions.has(id)) return false;
  recentSubmissions.add(id);
  if (recentSubmissions.size > 128) recentSubmissions.delete(recentSubmissions.values().next().value!);
  return true;
}

/** The outer element of a user message row, with its arrival. */
export function UserArrival({ itemId, draft, children, ...props }: RowProps & { draft?: ComposerDoc | undefined }) {
  const fresh = useArrival(itemId);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const submission = row.dataset.submission;
    userRowMounted(row, fresh && (!submission || claimSubmission(submission)), draft);
    // Mount only: the flight owns the attribute from here.
  }, []);
  return <div ref={ref} data-item-id={itemId} {...props}>{children}</div>;
}

/** The avatar's spring plus the staggered rise of the name and first block. */
const ARRIVE_SETTLE_MS = MOTION_MS.slower + STAGGER_MS * 2 + MOTION_MS.base;

/** The outer element of an assistant run, with its arrival. */
export function AssistantArrival({ itemId, children, ...props }: RowProps) {
  const fresh = useArrival(itemId);
  // `arrive` covers the head and the first block; after it the run is `live`,
  // where only tool lines unfold. Blocks of a run can remount when the reply is
  // saved (the copy controls wrap the body), and replaying their rise then
  // would blank the text for a moment.
  const [phase, setPhase] = useState<"arrive" | "live" | undefined>(() => (fresh && !motionReduced() ? "arrive" : undefined));
  useEffect(() => {
    if (phase !== "arrive") return;
    const timer = window.setTimeout(() => setPhase("live"), ARRIVE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [phase]);
  return <div data-item-id={itemId} {...(phase === undefined ? {} : { "data-motion": phase })} {...props}>{children}</div>;
}

// ---------- Leaving the transcript -------------------------------------------

/**
 * Keeps the last value on screen while its slot folds away, so a line at the
 * end of the transcript (the run's activity line) does not vanish in one frame
 * and drop everything above it by its height when the run ends.
 */
export function LeavingSlot<T>({ value, className, children }: {
  value: T | undefined;
  className: string;
  children: (value: T) => ReactNode;
}) {
  const reduced = motionReduced();
  const last = useRef(value);
  if (value !== undefined) last.current = value;
  const [gone, setGone] = useState(value === undefined);
  if (value !== undefined && gone) setGone(false);
  const leaving = value === undefined && !gone && !reduced;
  useEffect(() => {
    if (value !== undefined) return;
    if (reduced || gone) {
      last.current = undefined;
      if (!gone) setGone(true);
      return;
    }
    const timer = window.setTimeout(() => {
      last.current = undefined;
      setGone(true);
    }, MOTION_MS.slow + MOTION_MS.fast);
    return () => window.clearTimeout(timer);
  }, [value, gone, reduced]);
  const shown = value ?? (leaving ? last.current : undefined);
  if (shown === undefined) return null;
  return (
    <div className={className} {...(leaving ? { "data-leaving": "" } : {})} aria-hidden={leaving || undefined}>
      <div className="msg-leaving-inner">{children(shown)}</div>
    </div>
  );
}
