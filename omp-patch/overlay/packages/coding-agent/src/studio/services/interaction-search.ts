import { randomUUID } from "node:crypto";
import type { ExtensionUISearchSource } from "../../extensibility/extensions/search-select";
import type { InteractionSearchPage } from "../generated/contracts/interactions";
import { runtimeText } from "../locale";

/** The extension owns values and cursors. The GUI only sees display fields and one-dialog option ids. */
export class StudioInteractionSearch<T> {
	readonly #values = new Map<string, T>();
	#next: { query: string; cursor: string } | undefined;
	#request: AbortController | undefined;

	constructor(private readonly source: ExtensionUISearchSource<T>) {}

	cancel() {
		this.#request?.abort();
		this.#values.clear();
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
		const direct = more ? [] : (this.source.direct?.(query) ?? []);
		const page = await this.source.search(term, cursor, controller.signal);
		controller.signal.throwIfAborted();
		this.#next = page.next !== undefined ? { query, cursor: page.next } : undefined;
		const options = [...direct, ...page.items].map(({ label, description, icon, value }) => {
			const id = randomUUID();
			this.#values.set(id, value);
			return { id, label, ...(description && { description }), ...(icon && { icon }) };
		});
		return { options, more: !!this.#next };
	}

	value(id: unknown): T | undefined {
		return typeof id === "string" ? this.#values.get(id) : undefined;
	}
}
