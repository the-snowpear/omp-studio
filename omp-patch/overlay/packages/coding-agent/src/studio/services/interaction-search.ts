import { randomUUID } from "node:crypto";
import type {
	ExtensionUISearchItem,
	ExtensionUISearchPage,
	ExtensionUISearchSource,
} from "../../extensibility/extensions/search-select";
import type { InteractionSearchPage } from "../generated/contracts/interactions";
import { runtimeText } from "../locale";

function identity(item: ExtensionUISearchItem<unknown>): string {
	return JSON.stringify([item.label, item.description ?? ""]);
}

const MAX_CACHED_OPTIONS = 4096;

/** The extension owns values and cursors. The GUI only sees display fields and one-dialog option ids. */
export class StudioInteractionSearch<T> {
	readonly #values = new Map<string, T>();
	readonly #direct = new Map<string, number>();
	#next: { query: string; cursor: string } | undefined;
	#request: AbortController | undefined;

	constructor(private readonly source: ExtensionUISearchSource<T>) {}

	cancel() {
		this.#request?.abort();
		this.#values.clear();
		this.#direct.clear();
		this.#next = undefined;
	}

	async read(text: string, more = false): Promise<InteractionSearchPage> {
		const query = text.trim();
		const cursor = more && this.#next?.query === query ? this.#next.cursor : undefined;
		if (more && cursor === undefined) throw Error(runtimeText("请重新搜索。", "Start a new search."));
		if (!more) this.cancel();
		else this.#request?.abort();
		const controller = (this.#request = new AbortController());
		const term = query.length >= (this.source.minQueryLength ?? 1) ? query : "";
		const direct = !more && query ? (this.source.direct?.(query) ?? []) : [];
		let page: ExtensionUISearchPage<T>;
		let searchFailed = false;
		try {
			page = await this.source.search(term, cursor, controller.signal);
		} catch (cause) {
			if (!direct.length || controller.signal.aborted) throw cause;
			page = { items: [] };
			searchFailed = true;
		}
		controller.signal.throwIfAborted();
		this.#next = page.next !== undefined ? { query, cursor: page.next } : undefined;
		// The same option may arrive first as a direct match, then again on any page.
		// Count occurrences so distinct rows sharing a label remain selectable.
		for (const item of direct) {
			const key = identity(item);
			this.#direct.set(key, (this.#direct.get(key) ?? 0) + 1);
		}
		const hits = page.items.filter(item => {
			const key = identity(item);
			const remaining = this.#direct.get(key) ?? 0;
			if (!remaining) return true;
			this.#direct.set(key, remaining - 1);
			return false;
		});
		const options = [...direct, ...hits].map(({ label, description, icon, value }) => {
			const id = randomUUID();
			this.#values.set(id, value);
			if (this.#values.size > MAX_CACHED_OPTIONS) {
				const oldest = this.#values.keys().next().value;
				if (oldest !== undefined) this.#values.delete(oldest);
			}
			return { id, label, ...(description && { description }), ...(icon && { icon }) };
		});
		return { options, more: !!this.#next, ...(searchFailed && { searchFailed: true as const }) };
	}

	has(id: unknown): boolean {
		return typeof id === "string" && this.#values.has(id);
	}

	value(id: unknown): T | undefined {
		return typeof id === "string" ? this.#values.get(id) : undefined;
	}
}
