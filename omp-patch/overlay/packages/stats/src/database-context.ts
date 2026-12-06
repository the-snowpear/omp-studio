import type { Database } from "bun:sqlite";

/** Shared handle; importing it does not initialize the database or the rollup layer. */
export let db: Database | null = null;

export function setCurrentDb(database: Database | null): void {
	db = database;
}

export function currentDb(): Database | null {
	return db;
}

/**
 * Predicate counting one stored request as "unpriced" — the public rate card
 * has no charge for it, so its zero is unknown spend rather than free usage.
 * Two shapes store that zero:
 *   - `xai-oauth` bills through the SuperGrok subscription, so ingestion
 *     deliberately records no per-request price;
 *   - `cost_unpriced = 1`, set by `insertMessageStats` when `resolveStoredCost`
 *     refuses to price a scheduled (time-based) card whose entry carried no
 *     recoverable request timestamp — the epoch would silently become the
 *     tariff. Such a row keeps its real tokens and its zero until a re-parse
 *     recovers the time.
 *
 * Nothing else sets the marker: an explicit recorded zero, a free flat card,
 * and a model with no catalog card at all keep `cost_unpriced = 0` even at the
 * parser's timestamp sentinel, because their zero is a real price.
 * `prefix` qualifies the columns for queries that alias `messages`.
 */
export function unpricedRequestSql(prefix = ""): string {
	return `CASE WHEN ${prefix}total_tokens > 0 AND ${prefix}cost_total = 0
		AND (${prefix}provider = 'xai-oauth' OR ${prefix}cost_unpriced = 1) THEN 1 ELSE 0 END`;
}
