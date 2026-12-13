import assert from "node:assert/strict";
import { test } from "node:test";
import { buildModelCatalog, generateModelCatalog } from "./model-catalog.mjs";

test("catalog generation keeps only YAML-compatible controls and marks native dependencies", () => {
  const base = { id: "example", api: "openai-completions", contextWindow: 200000, reasoning: true, thinking: { mode: "effort", efforts: ["low", "high"], defaultLevel: "high", requiresEffort: true } };
  const catalog = buildModelCatalog({ provider: { example: base, routed: { ...base, id: "routed", thinking: { ...base.thinking, effortRouting: { high: "other-model" } } } } }, "pinned-commit");
  assert.equal(catalog.entries[0].values.thinkingConfig.requiresEffort, true);
  const probed = buildModelCatalog({ provider: { example: {
    ...base, providerType: "ollama", thinking: { ...base.thinking, dialectUnverified: true },
  } } }, "pinned-commit").entries[0];
  assert.equal(probed.providerType, "ollama");
  assert.equal(probed.values.reasoning, true);
  assert.equal(probed.values.thinkingConfig.dialectUnverified, true);
  assert.equal(catalog.entries[1].values.thinkingConfig, undefined);
  assert.equal(catalog.entries[1].limitation, "native-thinking");
  assert.equal(catalog.entries[1].values.contextWindow, 200000);
  const nativeContext = buildModelCatalog({ provider: { example: { ...base, maxContextWindow: 180000 } } }, "pinned-commit").entries[0];
  assert.equal(nativeContext.values.maxContextWindow, undefined);
  assert.equal(nativeContext.limitation, "native-context");
});

test("Judge-only and native search APIs stay in the directory rather than disappearing behind the chat API whitelist", () => {
  const catalog = buildModelCatalog({ liquid: { decision: { id: "decision", name: "Decision", api: "liquid-systemone", kind: "judge", reasoning: false } }, web: { search: { id: "search", api: "web-search", kind: "search" } } }, "pinned");
  assert.deepEqual(catalog.entries.map(row => [row.api, row.kind]), [["liquid-systemone", "judge"], ["web-search", "search"]]);
  assert.equal(catalog.entries[0].values.thinkingConfig, undefined);
});

test("checked-in catalog and bundled module reproduce from the fixed OMP source without networking", async () => {
  const catalog = await generateModelCatalog(true);
  assert.ok(catalog.entries.length > 1000);
  assert.ok(catalog.entries.some(row => row.id === "MiniMax-M4"));
  assert.ok(catalog.nativeProviders?.some(provider => provider.id === "kimi-code-global"));
  assert.equal(new Set(catalog.entries.map(row => row.key)).size, catalog.entries.length);
});

test("catalog maps only observed intelligence scores and differentiates unknown and free rates", () => {
  const base = { api: "openai-completions", cost: { input: 0, output: 0 } };
  const catalog = buildModelCatalog({ cursor: {
    free: { ...base, id: "free", int: 0, pricingStatus: "free" },
    missing: { ...base, id: "missing", int: null },
    priced: { ...base, id: "priced", int: 45, cost: { input: 1, output: 2 } },
  } }, "pin");
  assert.deepEqual(catalog.entries.map(row => [row.intelligenceScore, row.pricingStatus]), [[0, "free"], [undefined, "unknown"], [45, "known"]]);
});
