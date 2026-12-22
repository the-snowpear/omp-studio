/** Sizes are in lines of the user's rendered text, independent of display scale. */
export const BUBBLE_LINES = { min: 3, initial: 6, threshold: 8, max: 12 } as const;

type BubbleState = { expanded: boolean; lines: number; scrollTop: number };
export type UserBubbleBook = Map<string, BubbleState>;
type Identity = { itemId: string; requestId?: string | undefined; clientSubmissionId?: string | undefined };

// A document slot can outlive many pages of history. Only keep manually changed bubbles.
const MAX_OVERRIDES = 2_000;

export class UserBubbleMemory {
  constructor(private readonly book: UserBubbleBook, private readonly session: string | undefined, private readonly demo: boolean) {}

  /** Called on mount, after commit. Only the sending document may hand off a pending choice. */
  open({ itemId, requestId, clientSubmissionId }: Identity) {
    const key = JSON.stringify([this.demo, this.session, requestId ? "pending" : "item", requestId ?? itemId]);
    const submission = requestId ?? clientSubmissionId;
    if (submission) {
      // A first submission can acquire a session ID between the optimistic row and receipt.
      for (const session of [this.session, undefined]) {
        const prior = JSON.stringify([this.demo, session, "pending", submission]);
        if (prior === key) continue;
        const pending = this.book.get(prior);
        if (!pending) continue;
        if (!this.book.has(key)) this.book.set(key, pending);
        this.book.delete(prior);
      }
    }
    const state: BubbleState = this.book.get(key) ?? { expanded: false, lines: BUBBLE_LINES.initial, scrollTop: 0 };
    const save = () => {
      this.book.delete(key);
      if (!state.expanded && state.lines === BUBBLE_LINES.initial && !state.scrollTop) return;
      this.book.set(key, state);
      if (this.book.size > MAX_OVERRIDES) this.book.delete(this.book.keys().next().value!);
    };
    return { state, save };
  }
}
