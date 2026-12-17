import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestOpenAiRemoteCompaction, requestRemoteCompaction } from "@oh-my-pi/pi-agent-core/compaction/openai";
import { transportFetch } from "@oh-my-pi/pi-ai/utils/transport-fetch";
import { kNoAuth, ModelRegistry } from "../src/config/model-registry";
import { Settings } from "../src/config/settings";
import { AuthStorage } from "../src/session/auth-storage";

const keys = ["OMP_STUDIO_MODEL_ACCESS", "OMP_STUDIO_MODEL_OWNER", "PI_PROXY", "PI_PROXY_MAGPIE", "NO_PROXY"];
const endpoint = "http://magpie-scope.gateway.omp.invalid/v1";
const direct = "http://127.0.0.1:3425/v1";
let directory: string;
let registry: ModelRegistry;
let storage: AuthStorage;
let saved: (string | undefined)[];

async function policy(owner: string, enabled: boolean, baseUrl = endpoint) {
	const path = join(directory, "access.json");
	await Bun.write(
		path + ".tmp",
		JSON.stringify({
			owner,
			disabled: enabled ? [] : ["magpie"],
			hosted: enabled && baseUrl === endpoint ? ["magpie"] : [],
			direct: enabled && baseUrl === direct ? { magpie: [direct] } : {},
		}),
	);
	await rename(path + ".tmp", path);
}

beforeEach(async () => {
	directory = await mkdtemp(join(tmpdir(), "studio-managed-"));
	saved = keys.map(k => Bun.env[k]);
	Bun.env.OMP_STUDIO_MODEL_ACCESS = join(directory, "access.json");
	Bun.env.OMP_STUDIO_MODEL_OWNER = "issuer-A";
	await policy("issuer-A", true);
	const file = join(directory, "models.yml");
	await Bun.write(
		file,
		JSON.stringify({
			providers: {
				magpie: {
					api: "openai-responses",
					baseUrl: endpoint,
					auth: "none",
					models: [{ id: "probe", preferWebsockets: true }],
				},
			},
		}),
	);
	storage = await AuthStorage.create(":memory:", { copilotBillingProbe: false });
	storage.keys.setRuntime("magpie", "stale-credential");
	registry = new ModelRegistry(storage, file, {
		settings: Settings.isolated({}),
		cacheDbPath: join(directory, "models.db"),
	});
});

afterEach(async () => {
	storage.close();
	for (const [i, key] of keys.entries()) {
		const previous = saved[i];
		if (previous === undefined) delete Bun.env[key];
		else Bun.env[key] = previous;
	}
	await rm(directory, { recursive: true, force: true });
});

test("managed discovery and inference ignore existing secrets and provider-specific or explicit proxies", async () => {
	let calls = 0;
	const proxy = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch(req) {
			calls++;
			return Response.json({ key: req.headers.get("authorization"), path: new URL(req.url).pathname });
		},
	});
	try {
		Bun.env.PI_PROXY = proxy.url.href;
		Bun.env.PI_PROXY_MAGPIE = "http://127.0.0.1:1";
		Bun.env.NO_PROXY = "*";
		const model = registry.find("magpie", "probe")!;
		expect(await registry.getApiKey(model)).toBe(kNoAuth);
		expect(await registry.getApiKeyForProvider(model.provider)).toBe(kNoAuth);
		expect(model.preferWebsockets).toBe(false);
		const send = transportFetch(model, async () => {
			throw new Error("must not call a custom proxy");
		});
		const request = { method: "POST", proxy: "http://127.0.0.1:1" };
		const response = await send(endpoint + "/responses", request);
		expect(await response.json()).toEqual({ key: null, path: "/v1/responses" });
		expect(calls).toBe(1);
	} finally {
		proxy.stop(true);
	}
});

test("a retained fetch and same-selector lookups lose access on takeover or direct revocation", async () => {
	const model = registry.find("magpie", "probe")!;
	const retained = transportFetch(model, async () => new Response("unexpected"));
	await policy("issuer-B", true);
	expect(registry.find("magpie", "probe")).toBeUndefined();
	expect(await registry.getApiKey(model)).toBeUndefined();
	const refusal = await retained(endpoint + "/responses");
	expect(refusal.status).toBe(403);
	expect(refusal.headers.get("x-should-retry")).toBe("false");
	expect(await refusal.text()).toContain("MODEL_ACCESS_REVOKED");
	await policy("issuer-A", true, direct);
	const sendDirect = transportFetch({ ...model, baseUrl: direct }, async () => new Response("direct"));
	expect(await (await sendDirect(direct + "/models")).text()).toBe("direct");
	await policy("issuer-A", false);
	expect((await sendDirect(direct + "/models")).status).toBe(403);
	expect(registry.getAvailable().some(item => item.provider === "magpie")).toBe(false);
});

test("remote compaction never sends history using a revoked direct model", async () => {
	const model = { ...registry.find("magpie", "probe")!, baseUrl: direct };
	await policy("issuer-A", true, direct);
	let attempts = 0;
	const fetch = async () => {
		attempts++;
		return Response.json({ output: [{ type: "compaction", encrypted_content: "synthetic" }] });
	};
	const compact = () => requestOpenAiRemoteCompaction(model, "key", [], "summarize", undefined, { fetch });
	await compact();
	await policy("issuer-A", false);
	await expect(compact()).rejects.toThrow("MODEL_ACCESS_REVOKED");
	await expect(
		requestRemoteCompaction(
			direct + "/chat/completions",
			{ systemPrompt: "summarize", prompt: "history" },
			undefined,
			{ model, fetch },
		),
	).rejects.toThrow("MODEL_ACCESS_REVOKED");
	expect(attempts).toBe(1);
});
