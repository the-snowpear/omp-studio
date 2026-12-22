import { toolOwnerKey } from "@omp-studio/studio-protocol";
import { scrollOffsetToCenter } from "./ConversationMinimap";
import { MOTION_MS } from "../motion";

const FLASH_MS = MOTION_MS.flash;
export const CONVERSATION_REVEAL = "omp-conversation-reveal";
export type ConversationRevealRequest = {
  toolCallId?: string;
  itemId?: string;
  offset?: number;
  flash?: boolean;
  finish: (found: boolean) => void;
};

/** The transcript resolves data identity before the virtualizer mounts the row. */
export function revealConversationTarget(scroller: HTMLElement | null, target: Omit<ConversationRevealRequest, "finish">): Promise<boolean> {
  if (scroller === null) return Promise.resolve(false);
  return new Promise(resolve => {
    const request: ConversationRevealRequest = { ...target, finish: resolve };
    if (scroller.dispatchEvent(new CustomEvent(CONVERSATION_REVEAL, { detail: request, cancelable: true }))) resolve(false);
  });
}

type ToolAddress = { readonly toolCallId: string; readonly itemId?: string | undefined };

function findTool(scroller: HTMLElement, target: ToolAddress): HTMLElement | undefined {
  let found: HTMLElement | undefined;
  for (const node of scroller.querySelectorAll<HTMLElement>(".tl-item[data-tool-call-id]")) {
    if (node.dataset.toolCallId !== target.toolCallId) continue;
    const owner = node.dataset.toolItemId ?? node.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
    if (target.itemId !== undefined && owner !== target.itemId) continue;
    if (found) return;
    found = node;
  }
  return found;
}

function openTool(node: HTMLElement) {
  node.closest(".ev-batch")?.querySelector<HTMLElement>('.batch-sum[aria-expanded="false"]')?.click();
  node.querySelector<HTMLElement>('.tl-row[aria-expanded="false"]')?.click();
}

/** A virtual reply group uses the first message's id on the outside. Tool
 * addresses always refer to the card's own message inside that group. */
export function revealMountedConversationItem(scroller: HTMLElement, request: ConversationRevealRequest): (() => void) | undefined {
  const { itemId, toolCallId } = request;
  const reveal = (node: HTMLElement) => {
    const top = request.offset === undefined ? scrollOffsetToCenter(scroller, node)
      : scroller.scrollTop + node.getBoundingClientRect().top - scroller.getBoundingClientRect().top - request.offset;
    scroller.scrollTop = top;
    if (request.flash !== false) flashRow(node);
    request.finish(true);
  };
  if (toolCallId === undefined) {
    const item = [...scroller.querySelectorAll<HTMLElement>("[data-item-id]")].find(node => node.dataset.itemId === itemId);
    if (item) reveal(item);
    else request.finish(false);
    return;
  }
  const address = { itemId, toolCallId };
  let opened = false;
  let frame = 0;
  const locate = (attempts: number) => {
    const card = findTool(scroller, address);
    if (card) {
      openTool(card);
      reveal(card);
      return;
    }
    if (!opened && itemId) {
      const slot = toolOwnerKey(itemId, toolCallId);
      for (const group of scroller.querySelectorAll<HTMLElement>("[data-collapsed-tools]")) {
        if (!(JSON.parse(group.dataset.collapsedTools!) as string[]).includes(slot)) continue;
        group.querySelector<HTMLElement>(".batch-sum")?.click();
        opened = true;
        break;
      }
    }
    if (attempts && scroller.isConnected) frame = requestAnimationFrame(() => locate(attempts - 1));
    else request.finish(false);
  };
  locate(4);
  return () => cancelAnimationFrame(frame);
}

const activeFlashes = new WeakMap<HTMLElement, () => void>();
function flashRow(node: HTMLElement): void {
  const scope = node.closest<HTMLElement>(".convo") ?? node.parentElement ?? node;
  activeFlashes.get(scope)?.();
  const row = node.querySelector<HTMLElement>(".tl-row");
  node.classList.remove("mm-flash");
  void node.offsetWidth;
  node.classList.add("mm-flash");
  // Expanding a lazy card commits a new className on the next frame.
  // Preserve the selection through that commit without mounting siblings.
  const observer = row && new MutationObserver(() => {
    if (!node.classList.contains("mm-flash")) node.classList.add("mm-flash");
  });
  observer?.observe(node, { attributes: true, attributeFilter: ["class"] });
  const clear = () => {
    window.clearTimeout(timer);
    observer?.disconnect();
    node.classList.remove("mm-flash");
    activeFlashes.delete(scope);
  };
  const timer = window.setTimeout(clear, FLASH_MS);
  activeFlashes.set(scope, clear);
}

/** Scroll the conversation scroller to the matching bash card. Never uses scrollIntoView. */
export function revealConversationTool(
  scroller: HTMLElement | null,
  target: ToolAddress,
): boolean {
  if (!scroller) return false;
  const node = findTool(scroller, target);
  if (!node) return false;
  openTool(node);
  const top = scrollOffsetToCenter(scroller, node);
  if (typeof scroller.scrollTo === "function") {
    scroller.scrollTo({ top, behavior: "smooth" });
  } else {
    scroller.scrollTop = top;
  }
  flashRow(node);
  return true;
}
