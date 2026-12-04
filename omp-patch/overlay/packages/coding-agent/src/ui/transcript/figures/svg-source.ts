/** Browser-safe SVG prefix closing and theme-token preparation helpers. */

/**
 * Where the markup construct opening at `lt` ends (just past its `>`), or -1
 * while it is incomplete. Quoted attribute values and a doctype's internal
 * subset may hold `>`.
 */
function constructEnd(source: string, lt: number): number {
	for (const [open, close] of [
		["<!--", "-->"],
		["<![CDATA[", "]]>"],
		["<?", "?>"],
	] as const) {
		if (!source.startsWith(open, lt)) continue;
		const at = source.indexOf(close, lt + open.length);
		return at < 0 ? -1 : at + close.length;
	}
	let quote: string | undefined;
	let subset = false;
	for (let at = lt + 1; at < source.length; at++) {
		const char = source[at]!;
		if (quote !== undefined) {
			if (char === quote) quote = undefined;
		} else if (char === '"' || char === "'") quote = char;
		else if (char === "[" && source[lt + 1] === "!") subset = true;
		else if (char === "]") subset = false;
		else if (char === ">" && !subset) return at + 1;
	}
	return -1;
}

/**
 * The drawable part of a (possibly partial) SVG source: everything through
 * its last complete markup construct, with the elements still open closed in
 * order. Null until the root `<svg …>` tag is complete.
 */
export function closePartialSvg(source: string): string | null {
	const start = source.search(/<svg[\s>/]/i);
	if (start < 0) return null;
	const open: string[] = [];
	let rooted = false;
	let end = start;
	while (end < source.length) {
		const lt = source.indexOf("<", end);
		if (lt < 0) {
			end = source.length;
			break;
		}
		const close = constructEnd(source, lt);
		if (close < 0) {
			end = lt;
			break;
		}
		const markup = source.slice(lt, close);
		const tag = /^<(\/)?([A-Za-z][\w:.-]*)/.exec(markup);
		if (tag) {
			if (tag[1]) {
				const index = open.lastIndexOf(tag[2]!);
				if (index >= 0) open.length = index;
			} else if (!/\/\s*>$/.test(markup)) open.push(tag[2]!);
			rooted = true;
		}
		end = close;
		// Whatever follows the closed root is not part of the drawing.
		if (rooted && open.length === 0) break;
	}
	if (!rooted) return null;
	let out = source.slice(start, end);
	for (let i = open.length - 1; i >= 0; i--) out += `</${open[i]}>`;
	return out;
}

const VAR_REFERENCE = /var\(\s*--([\w-]+)\s*(?:,\s*([^)]*))?\)/g;
const ROOT_TAG = /<svg\b[^>]*>/i;

/**
 * An SVG ready to draw in a theme: `var(--token)` colors resolved from the
 * palette, and the root given the text color (`currentColor`), a sans-serif
 * default font and the namespaces it needs.
 */
export function prepareSvg(svg: string, palette: Readonly<Record<string, string>>): string {
	const fg = palette.fg ?? "currentColor";
	const resolved = svg.replace(VAR_REFERENCE, (_match, name: string, fallback: string | undefined) => {
		return palette[name] ?? (fallback?.trim() || fg);
	});
	const xlink = resolved.includes("xlink:");
	return resolved.replace(ROOT_TAG, tag => {
		let added = "";
		if (!/\scolor\s*=/.test(tag)) added += ` color="${fg}"`;
		if (!/\sfont-family\s*=/.test(tag)) added += ` font-family="sans-serif"`;
		if (!/\sxmlns\s*=/.test(tag)) added += ` xmlns="http://www.w3.org/2000/svg"`;
		if (xlink && !/\sxmlns:xlink\s*=/.test(tag)) added += ` xmlns:xlink="http://www.w3.org/1999/xlink"`;
		return added ? tag.replace(/^<svg/i, `<svg${added}`) : tag;
	});
}
