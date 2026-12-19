import { randomUUID } from "node:crypto";
import { buildWrappedCards, WRAPPED_CARD_MS, type WrappedCard } from "../../modes/view-model/overlays/wrapped";
import { loadWrappedReport } from "../../stats/activity-client";
import { WRAPPED_ENTRANCE_MS, wrappedSceneSvg } from "../../wrapped/card-svg";
import {
	defaultWrappedYear,
	isWrappedEligible,
	WRAPPED_MIN_PROMPTS,
	WRAPPED_MIN_ACTIVE_DAYS,
} from "../../wrapped/offer";
import { renderWrappedGifInWorker, shareableReport } from "../../wrapped/share";
import type { RuntimeViewOperation, WrappedDeck, WrappedGifPart } from "../generated/contracts/runtime-views";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

type ExportRequest = Extract<RuntimeViewOperation, { kind: "stats.wrapped.gif" }>;
type Deck = { id: string; year: number; cards: readonly WrappedCard[] };
type Gif = { key: string; bytes?: Uint8Array; failed?: boolean; error?: string };
// Independent base64 chunks fit the 1 MiB Bridge frame, including its envelope.
const CHUNK_BYTES = 512 * 1024;

/** One redacted deck and at most one render per session. No path or prompt crosses the Bridge. */
export class StudioWrappedService {
	#load?: AbortController;
	#deck: Deck | undefined;
	#gif: Gif | undefined;
	#expire: ReturnType<typeof setTimeout> | undefined;

	constructor(
		private readonly load = loadWrappedReport,
		private readonly render = renderWrappedGifInWorker,
	) {}

	async read(value?: string): Promise<WrappedDeck> {
		const year = value === undefined ? defaultWrappedYear(new Date()) : Number(value);
		this.#load?.abort();
		const controller = (this.#load = new AbortController());
		const report = await this.load(year, controller.signal);
		controller.signal.throwIfAborted();
		this.#deck = undefined;
		this.#clearGif();
		if (!report || !isWrappedEligible(report)) {
			return { year, available: false, minimumPrompts: WRAPPED_MIN_PROMPTS, minimumDays: WRAPPED_MIN_ACTIVE_DAYS };
		}
		const cards = buildWrappedCards(shareableReport(report));
		const id = randomUUID();
		this.#deck = { id, year, cards };
		return {
			year,
			available: true,
			deckId: id,
			durationMs: WRAPPED_CARD_MS,
			cards: cards.map((card, index) => ({
				id: card.id,
				category: card.category,
				title: card.kicker,
				description: [card.hero, card.unit, card.copy, card.foot].filter(Boolean).join(" "),
				svg: wrappedSceneSvg({
					card,
					age: WRAPPED_ENTRANCE_MS,
					progress: { index, count: cards.length, fill: 1 },
					footer: `omp Wrapped ${year}`,
				}),
			})),
		};
	}

	gif({ deckId, ids, offset }: ExportRequest): WrappedGifPart {
		const deck = this.#deck;
		if (deck?.id !== deckId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("请重新打开年度回顾。", "Reopen your year in review."),
			);
		const cards = deck.cards.filter(card => ids.includes(card.id));
		const key = JSON.stringify([deck.id, ...cards.map(card => card.id)]);
		if (cards.length !== ids.length || (offset > 0 && this.#gif?.key !== key))
			throw new SessionControlError("INVALID_ARGUMENT", runtimeText("请重新选择卡片。", "Select the cards again."));
		if (this.#gif?.key !== key) {
			if (this.#gif && !this.#gif.bytes && !this.#gif.failed)
				throw new SessionControlError(
					"COMMAND_BLOCKED",
					runtimeText("正在生成上一份动图。", "The previous GIF is still rendering."),
				);
			this.#clearGif();
			const job: Gif = { key };
			this.#gif = job;
			void this.render(cards, deck.year)
				.then(
					bytes => {
						if (this.#gif !== job) return;
						job.bytes = bytes;
					},
					(error: unknown) => {
						if (this.#gif !== job) return;
						job.failed = true;
						const detail = (error instanceof Error ? error.message : String(error)).trim().slice(0, 240);
						if (detail) job.error = detail;
					},
				)
				.finally(() => {
					if (this.#gif === job) this.#expire = setTimeout(() => this.#clearGif(), 120_000).unref();
				});
		}
		if (this.#gif.failed) {
			const detail = this.#gif.error;
			this.#clearGif();
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				detail
					? runtimeText(`动图生成失败：${detail}`, `GIF rendering failed: ${detail}`)
					: runtimeText("动图生成失败，请重试。", "GIF rendering failed. Try again."),
			);
		}
		const { bytes } = this.#gif;
		if (!bytes) return { pending: true };
		const part = bytes.subarray(offset, offset + CHUNK_BYTES);
		const next = offset + part.length;
		if (next >= bytes.length) this.#clearGif();
		return { pending: false, data: Buffer.from(part).toString("base64"), ...(next < bytes.length && { next }) };
	}

	#clearGif(): void {
		clearTimeout(this.#expire);
		this.#gif = undefined;
	}

	dispose(): void {
		this.#load?.abort();
		this.#deck = undefined;
		this.#clearGif();
	}
}
