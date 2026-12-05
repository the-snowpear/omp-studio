import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStudioProtocolMirrors, syncStudioProtocol } from "./sync-studio-protocol.mjs";

test("protocol mirrors are deterministic and current", async () => {
	const first = await buildStudioProtocolMirrors();
	const second = await buildStudioProtocolMirrors();
	assert.deepEqual([...first], [...second]);
	assert.equal((await syncStudioProtocol({ check: true })).files, first.size);
});

test("mirrors retain contract types and kinds without executable validators", async () => {
	const mirrors = await buildStudioProtocolMirrors();
	const workbench = mirrors.get("contracts/workbench.ts");
	assert.match(workbench, /export type WorkbenchOperation\s*=/u);
	assert.match(workbench, /WORKBENCH_OPERATION_KINDS/u);
	assert.doesNotMatch([...mirrors.values()].join("\n"), /\b(?:validate|assert|parse)\w*(?:Result|Event)\w*\b/u);
	assert.doesNotMatch([...mirrors.values()].join("\n"), /from ["']\.\/[^"']+\.js["']/u);
});

test("write mirrors an applied vendor and check uses only the overlay", async () => {
	const directory = await mkdtemp(join(tmpdir(), "studio-protocol-sync-"));
	const contracts = join(directory, "contracts");
	const overlay = join(directory, "overlay");
	const vendor = join(directory, "vendor", "studio");
	try {
		await mkdir(contracts, { recursive: true });
		await mkdir(vendor, { recursive: true });
		await writeFile(join(contracts, "sample.ts"), `
export const OPTIONS = ["off", "on"] as const;
export type Option = (typeof OPTIONS)[number];
export type Sample = { kind: "sample.read"; option: Option };
export const SAMPLE_KINDS = ["sample.read"] as const;
export const SAMPLE_READ_KINDS = SAMPLE_KINDS;
export const isSampleKind = (kind: string): kind is Sample["kind"] => (SAMPLE_KINDS as readonly string[]).includes(kind);
export function validateInput(value: unknown): void { if (!value) throw new Error("missing"); }
`);
		await syncStudioProtocol({ contracts, overlay, vendor });
		const generated = await readFile(join(overlay, "contracts", "sample.ts"), "utf8");
		assert.equal(generated, await readFile(join(vendor, "generated", "contracts", "sample.ts"), "utf8"));
		assert.match(generated, /type ContractType_OPTIONS = readonly \["off", "on"\]/u);
		assert.match(generated, /export const isSampleKind/u);
		assert.doesNotMatch(generated, /validateInput|throw|export const OPTIONS/u);
		await rm(join(directory, "vendor"), { recursive: true });
		await syncStudioProtocol({ check: true, contracts, overlay, vendor });
		await writeFile(join(overlay, "contracts", "sample.ts"), generated.replace('"sample.read"', '"sample.changed"'));
		await assert.rejects(syncStudioProtocol({ check: true, contracts, overlay, vendor }), /Generated Studio protocol is stale/u);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
});
