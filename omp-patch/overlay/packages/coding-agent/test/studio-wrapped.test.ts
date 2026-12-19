import { expect, test } from "bun:test";
import { StudioWrappedService } from "../src/studio/services/wrapped-service";
import { casualReport } from "./helpers/wrapped-report";

test("Wrapped shows and exports the same private-data-free cards in deck order across Bridge chunks", async () => {
	const report = casualReport();
	report.projects.top[0]!.name = "secret-project";
	report.projects.titles[0] = "secret-title";
	report.voice.first!.text = "secret-prompt";
	report.agent.topTools.push({ name: "mcp__secret-server__fetch", calls: 42 });
	const gif = new Uint8Array(700_000).fill(23);
	const seen: string[] = [];
	const service = new StudioWrappedService(
		async () => report,
		async cards => {
			seen.push(JSON.stringify(cards));
			return gif;
		},
	);
	const deck = await service.read("2026");
	if (!deck.available) throw Error("Expected a deck");
	const json = JSON.stringify(deck);
	expect(json).not.toContain("secret-");
	expect(Buffer.byteLength(json)).toBeLessThan(1024 * 1024);
	expect(deck.cards[0]!.svg).toContain("<svg");
	const ids = deck.cards.map(card => card.id);
	const request = {
		kind: "stats.wrapped.gif",
		sessionId: "s",
		deckId: deck.deckId,
		ids: [...ids].reverse(),
		offset: 0,
	} as const;
	expect(service.gif(request).pending).toBe(true);
	await Bun.sleep(0);
	const first = service.gif(request);
	if (first.pending || !first.next) throw Error("Expected the first GIF fragment");
	const last = service.gif({ ...request, offset: first.next });
	if (last.pending || last.next) throw Error("Expected the last GIF fragment");
	expect(Buffer.concat([Buffer.from(first.data, "base64"), Buffer.from(last.data, "base64")]).equals(gif)).toBe(true);
	expect(seen).toHaveLength(1);
	expect(seen[0]).not.toContain("secret-");
	expect(JSON.parse(seen[0]!).map((card: { id: string }) => card.id)).toEqual(ids);
	service.dispose();
});

test("Wrapped exposes the native activity thresholds instead of an empty or invented year", async () => {
	const service = new StudioWrappedService(async () => null);
	expect(await service.read("2025")).toEqual({ available: false, year: 2025, minimumPrompts: 50, minimumDays: 3 });
	service.dispose();
});

test("Wrapped preserves render error details and lets a new deck supersede a hung render", async () => {
	const report = casualReport();
	const hung = Promise.withResolvers<Uint8Array>();
	let renders = 0;
	const service = new StudioWrappedService(
		async () => report,
		async () => {
			renders += 1;
			if (renders === 1) return hung.promise;
			throw new Error("rasterizer crashed");
		},
	);
	const firstDeck = await service.read("2026");
	if (!firstDeck.available) throw Error("Expected first deck");
	const firstRequest = {
		kind: "stats.wrapped.gif",
		sessionId: "s",
		deckId: firstDeck.deckId,
		ids: [firstDeck.cards[0]!.id],
		offset: 0,
	} as const;
	expect(service.gif(firstRequest).pending).toBe(true);

	const secondDeck = await service.read("2026");
	if (!secondDeck.available) throw Error("Expected second deck");
	const secondRequest = {
		kind: "stats.wrapped.gif",
		sessionId: "s",
		deckId: secondDeck.deckId,
		ids: [secondDeck.cards[0]!.id],
		offset: 0,
	} as const;
	expect(service.gif(secondRequest).pending).toBe(true);
	await Bun.sleep(0);
	expect(() => service.gif(secondRequest)).toThrow("rasterizer crashed");
	hung.resolve(new Uint8Array([1, 2, 3]));
	await Bun.sleep(0);
	service.dispose();
});
