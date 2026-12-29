import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import type { ModelAdaptationResult, ModelCatalogEntry, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider, useI18n } from "../../i18n";
import { selectOption } from "../../test/selectOption";
import { ModelParametersDialog } from "./ModelParametersDialog";
import { applyOverrideToDraft, blankCustomForm, blankDraft, blankOverrideForm, draftFromProvider, draftsEqual, entryFromCustomForm, previewProviderFromDraft, providerUpsertFromDraft, withPreviewLogin } from "./drafts";
import type { Draft, ModelEditState } from "./types";
import { formatProviderStatusDetail } from "./presentation";
import { createPreviewModelConfig } from "../../preview/modelConfigFixtures";

beforeAll(() => { Element.prototype.scrollIntoView = () => undefined; });
afterEach(cleanup);

const adaptation: ModelAdaptationResult = { catalogVersion: "test", status: "none", candidates: [], values: {}, sources: {} };
const host: Draft = { ...blankDraft(), id: "gateway" };

function Dialog({ initial, client, preview, save }: { initial: ModelEditState; client: StudioClient; preview: boolean; save: (draft: Draft) => void }) {
  const { t } = useI18n();
  const [edit, setEdit] = useState<ModelEditState | null>(initial);
  return edit ? <ModelParametersDialog context={{ client }} availableModels={[]} modelEditLeaving={false} setModelEdit={setEdit}
    modelEditView={edit} t={t} client={client} preview={preview} modelEditHost={host} data={null}
    persistProviderDraft={async next => { save(next); }} setEditor={next => { if (next && typeof next !== "function") save(next); }}
    toast={() => undefined} setModelsTab={() => undefined} /> : null;
}

function triStateControl(label: string): HTMLElement {
  const field = screen.getByText(label, { selector: "label" }).closest<HTMLElement>(".field")!;
  return within(field).getByRole("combobox");
}

function switchControl(label: string): HTMLElement {
  return within(screen.getByText(label, { selector: ".k" }).closest<HTMLElement>(".kv-row")!).getByRole("switch");
}

it.each([
  { kind: "override" as const, preview: false }, { kind: "add" as const, preview: false },
  { kind: "override" as const, preview: true }, { kind: "add" as const, preview: true },
])("edits and saves shared advanced fields in $kind (preview=$preview) without losing state on zh → en → zh", async ({ kind, preview }) => {
  const initial: ModelEditState = kind === "override" ? { kind, modelId: "example", draft: blankOverrideForm() }
    : { kind, draft: { ...blankCustomForm(), id: "example" } };
  const query = vi.fn().mockResolvedValue(adaptation), save = vi.fn();
  const client = { query } as unknown as StudioClient;
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><Dialog initial={initial} client={client} preview={preview} save={save} /></I18nProvider>;
  const view = render(page("zh"));
  const advanced = view.container.querySelector<HTMLDetailsElement>(".mc-model-adv")!;
  fireEvent.click(advanced.querySelector("summary")!);
  expect(advanced.open).toBe(true);
  const body = screen.getByLabelText("compat.extraBody") as HTMLTextAreaElement;
  const submit = screen.getByRole<HTMLButtonElement>("button", { name: kind === "override" ? "保存 Override" : "保存模型" });
  for (const value of ["not JSON", "[]", "null", "123"]) {
    fireEvent.change(body, { target: { value } });
    expect(screen.getByText(/请输入有效的 JSON 对象/)).toBeTruthy();
    expect(submit.disabled).toBe(true);
  }
  fireEvent.change(body, { target: { value: '{"quality":"high"}' } });
  const remote = screen.getByRole<HTMLInputElement>("textbox", { name: "远程压缩模型" });
  fireEvent.change(remote, { target: { value: " gateway/remote " } });
  fireEvent.change(screen.getByLabelText("远程压缩端点"), { target: { value: " https://example.test/compact " } });
  fireEvent.change(screen.getByLabelText("费用倍率"), { target: { value: "0" } });
  fireEvent.change(screen.getByLabelText("图片数量预算"), { target: { value: "8" } });
  fireEvent.change(screen.getByLabelText(/Headers/), { target: { value: "X-Model: value" } });
  fireEvent.change(screen.getByLabelText("Snapcompact 压缩变体"), { target: { value: " compact " } });
  fireEvent.change(screen.getByLabelText("压缩帧大小"), { target: { value: "128" } });
  fireEvent.change(screen.getByLabelText("上下文提升目标"), { target: { value: " gateway/large " } });
  fireEvent.change(screen.getByRole("textbox", { name: "压缩模型" }), { target: { value: " gateway/compact " } });
  selectOption(screen.getByRole("combobox", { name: "加密推理轨迹（SubQ）" }), "关");
  selectOption(screen.getByRole("combobox", { name: "旁路请求缓存" }), "仅在轮次结束时");
  selectOption(screen.getByRole("combobox", { name: "要求包含思考内容" }), "关");
  selectOption(screen.getByRole("combobox", { name: "扩展缓存 TTL Beta" }), "开");
  selectOption(screen.getByRole("combobox", { name: "有状态 Responses（Responses API）" }), "关");
  selectOption(screen.getByRole("combobox", { name: "优先使用 WebSockets" }), "开");
  selectOption(screen.getByRole("combobox", { name: "用 developer 消息发送系统指令" }), "关");
  selectOption(screen.getByRole("combobox", { name: "Bedrock Messages API" }), "关");

  if (kind === "override") {
    selectOption(triStateControl("工具调用"), "关");
    selectOption(triStateControl("输入类型"), "文本、图片和音频");
    selectOption(triStateControl("Omit Max Output Tokens"), "关");
    selectOption(triStateControl("Remote Compaction"), "关");
  } else {
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "工具调用" }).checked).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "读图输入" }).checked).toBe(false);
    fireEvent.click(screen.getByRole("checkbox", { name: "音频输入" }));
    expect(switchControl("Omit Max Output Tokens").getAttribute("aria-checked")).toBe("false");
    expect(switchControl("Remote Compaction").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(switchControl("Omit Max Output Tokens"));
    fireEvent.click(switchControl("Remote Compaction"));
    fireEvent.change(screen.getByPlaceholderText("留空跟随供应商"), { target: { value: " https://example.test/v1 " } });
  }

  view.rerender(page("en"));
  expect(body.value).toBe('{"quality":"high"}');
  expect(screen.getByRole("textbox", { name: "Remote Compaction Model" })).toBe(remote);
  expect(remote.value).toBe(" gateway/remote ");
  expect(screen.getByRole("combobox", { name: "Side-turn cache" }).textContent).toContain("At turn end only");
  expect(screen.getByRole("combobox", { name: "Encrypted reasoning trace (SubQ)" }).textContent).toContain("Off");
  expect(screen.getByRole("combobox", { name: "Requires thinking presence" }).textContent).toContain("Off");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Premium Multiplier" }).value).toBe("0");
  expect(advanced.open).toBe(true);
  view.rerender(page("zh"));
  expect(screen.getByRole("textbox", { name: "远程压缩模型" })).toBe(remote);
  expect(screen.getByRole("combobox", { name: "要求包含思考内容" }).textContent).toContain("关");
  expect(advanced.open).toBe(true);
  const button = screen.getByRole<HTMLButtonElement>("button", { name: kind === "override" ? "保存 Override" : "保存模型" });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  expect(save).toHaveBeenCalledOnce();
  const saved = save.mock.calls[0]![0] as Draft;
  const values = kind === "override" ? saved.modelOverrides.example : saved.models[0];
  expect(values).toMatchObject({
    extraBody: { quality: "high" }, bedrockMessagesApi: false, requiresThinkingPresence: false, extendedCacheTtlBeta: true, statefulResponses: false, uncachedInstructions: false, preferWebsockets: true,
    sideTurnCache: "turn-end", encryptedReasoningTrace: false,
    premiumMultiplier: 0, imageCountBudget: 8, headers: { "X-Model": "value" }, snapcompactShape: { variant: "compact", frameSize: 128 },
    contextPromotionTarget: "gateway/large", compactionModel: "gateway/compact",
    remoteCompaction: { enabled: kind !== "override", endpoint: "https://example.test/compact", model: "gateway/remote" },
    tools: kind !== "override", image: kind === "override", audio: true,
  });
  if (kind === "override") expect(values?.omitMaxOutputTokens).toBe(false);
  else expect(values).toMatchObject({ id: "example", selector: "gateway/example", baseUrl: "https://example.test/v1", omitMaxOutputTokens: true });
  if (preview) expect(query).not.toHaveBeenCalled();
  else expect(query).toHaveBeenCalledWith("models.adaptation.resolve", expect.objectContaining({ modelId: "example" }));
});

it("keeps a family rule sparse and never probes the wildcard as a concrete model", async () => {
  const query = vi.fn(), save = vi.fn();
  const initial: ModelEditState = { kind: "override", modelId: "codex/gpt-6*", draft: blankOverrideForm() };
  render(<I18nProvider forcedLanguage="en"><Dialog initial={initial} preview={false} client={{ query } as unknown as StudioClient} save={save} /></I18nProvider>);
  fireEvent.click(document.querySelector(".mc-model-adv summary")!);
  selectOption(screen.getByRole("combobox", { name: "Side-turn cache" }), "Never reuse");
  fireEvent.click(screen.getByRole("button", { name: "Save Override" }));
  expect(save).toHaveBeenCalledOnce();
  const draft = save.mock.calls[0]![0] as Draft;
  expect(providerUpsertFromDraft(draft).modelOverrides?.["codex/gpt-6*"]).toMatchObject({ sideTurnCache: "never" });
  expect(query).not.toHaveBeenCalled();
});

it("clears inherited flags while preserving explicit false overrides and custom boolean defaults", () => {
  const override = blankOverrideForm({ tools: false, image: false, omitMaxOutputTokens: false, bedrockMessagesApi: false, remoteCompaction: { enabled: false } });
  const explicit = applyOverrideToDraft(host, "example", override).parsed!;
  expect(explicit).toMatchObject({ tools: false, image: false, omitMaxOutputTokens: false, bedrockMessagesApi: false, remoteCompaction: { enabled: false } });
  const inherited = applyOverrideToDraft(host, "example", { ...override, tools: "", inputMode: "", omitMaxOutputTokens: "", bedrockMessagesApi: "", rcEnabled: "" }).parsed!;
  for (const key of ["tools", "image", "omitMaxOutputTokens", "bedrockMessagesApi", "remoteCompaction"] as const) expect(inherited[key]).toBeUndefined();
  const custom = entryFromCustomForm("gateway", { ...blankCustomForm(), id: "example" })!;
  expect(custom).toMatchObject({ tools: true, image: false, reasoning: false });
  expect(custom.omitMaxOutputTokens).toBeUndefined();
  expect(custom.remoteCompaction).toBeUndefined();
  const disabledRemote = entryFromCustomForm("gateway", { ...blankCustomForm(), id: "example", rcModel: "gateway/compact" })!;
  expect(disabledRemote.remoteCompaction).toEqual({ model: "gateway/compact" });
});

it("keeps dynamic prices read-only until fixed costs are entered and detects edited advanced values as unsaved", () => {
  const model: ModelCatalogEntry = {
    id: "example", name: "Example", selector: "gateway/example", tools: true, image: false, reasoning: false, status: "available", source: "custom",
    cost: { input: 2, output: 4 }, pricing: { longContext: { inputThreshold: 100000, input: 3 } },
  };
  const custom = blankCustomForm(model);
  expect(custom.costIn).toBe("");
  expect(custom.costOut).toBe("");
  expect(blankOverrideForm(model).costIn).toBe("2");
  const before = { ...host, models: [model] };
  expect(draftsEqual(before, { ...before, models: [{ ...model, headers: {} }] })).toBe(true);
  const changed = entryFromCustomForm("gateway", { ...custom, costIn: "0", preferWebsockets: "false", rcModel: "gateway/compact" })!;
  expect(changed.cost).toEqual({ input: 0 });
  expect(draftsEqual(before, { ...before, models: [{ ...model, preferWebsockets: false }] })).toBe(false);
  const baseOverride = { ...host, modelOverrides: { example: { bedrockMessagesApi: false } } };
  expect(draftsEqual(baseOverride, { ...baseOverride, modelOverrides: { example: { bedrockMessagesApi: false, headers: {} } } })).toBe(true);
  expect(draftsEqual(baseOverride, { ...baseOverride, modelOverrides: { example: {} } })).toBe(false);
});

it("omits an empty or non-finite optional Snapcompact frame without serializing NaN", () => {
  for (const snapcompactFrame of ["", " ", "not-a-number", "Infinity"]) {
    const override = applyOverrideToDraft(host, "example", { ...blankOverrideForm(), snapcompactVariant: "compact", snapcompactFrame }).parsed!;
    const custom = entryFromCustomForm("gateway", { ...blankCustomForm(), id: "example", snapcompactVariant: "compact", snapcompactFrame })!;
    expect(override.snapcompactShape).toEqual({ variant: "compact" });
    expect(custom.snapcompactShape).toEqual({ variant: "compact" });
  }
  const custom = entryFromCustomForm("gateway", { ...blankCustomForm(), id: "example", snapcompactVariant: "compact", snapcompactFrame: " 128 " })!;
  expect(custom.snapcompactShape).toEqual({ variant: "compact", frameSize: 128 });
});

it("preserves advertised reasoning and discovery timeout when saving and reopening a preview provider", () => {
  for (const advertisedReasoning of [false, true, undefined]) {
    const draft: Draft = { ...blankDraft(), id: "gateway", name: "Gateway", discoveryType: "openai", discoveryTimeoutMs: 3500,
      ...(advertisedReasoning === undefined ? {} : { advertisedReasoning }),
    };
    const preview = previewProviderFromDraft(draft);
    const real = providerUpsertFromDraft(draft);
    expect(preview.discovery?.timeoutMs).toBe(3500);
    expect(preview.discovery?.advertisedReasoning).toBe(advertisedReasoning);
    expect(real.discovery).toEqual(preview.discovery);
    const reopened = draftFromProvider(preview);
    expect(reopened.discoveryTimeoutMs).toBe(3500);
    expect(reopened.advertisedReasoning).toBe(advertisedReasoning);
  }
});

it.each([true, false])("translates edited demo provider statuses on the mounted view (marks=%s)", marks => {
  const config = createPreviewModelConfig(false);
  const details = [withPreviewLogin(config.providers.find(provider => provider.id === "anthropic")!, config).statusDetail,
    previewProviderFromDraft({ ...blankDraft(), id: "gateway" }).statusDetail, "Demo · Disabled", "演示 · 已禁用"];
  function StatusDetails() {
    const { t, resolvedLanguage } = useI18n();
    return <>{details.map((detail, index) => <output key={index} data-testid={`provider-status-${index}`}>{formatProviderStatusDetail(detail, t, marks, resolvedLanguage === "zh")}</output>)}</>;
  }
  const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><StatusDetails /></I18nProvider>;
  const view = render(page("zh"));
  expect(screen.getByTestId("provider-status-0").textContent).toBe(marks ? "已登录 · 演示账号" : "已登录");
  expect(screen.getByTestId("provider-status-1").textContent).toBe(marks ? "演示 · 未写入 Host" : "");
  expect(screen.getByTestId("provider-status-2").textContent).toBe(marks ? "演示 · 已禁用" : "已禁用");
  view.rerender(page("en"));
  expect(screen.getByTestId("provider-status-0").textContent).toBe(marks ? "Logged in · Demo Account" : "Logged in");
  expect(screen.getByTestId("provider-status-1").textContent).toBe(marks ? "Demo · Not written to Host" : "");
  expect(screen.getByTestId("provider-status-3").textContent).toBe(marks ? "Demo · Disabled" : "Disabled");
  view.rerender(page("zh"));
  expect(screen.getByTestId("provider-status-0").textContent).toBe(marks ? "已登录 · 演示账号" : "已登录");
  expect(screen.getByTestId("provider-status-3").textContent).toBe(marks ? "演示 · 已禁用" : "已禁用");
});

it("clears saved extraBody explicitly and leaves unconfigured requests inherited", () => {
  const model = createPreviewModelConfig().providers.find(p => p.id === "image-gateway")!.models[0]!;
  const form = blankCustomForm(model);
  expect(JSON.parse(form.extraBodyText)).toEqual({ quality: "high" });
  const edited = entryFromCustomForm("image-gateway", { ...form, extraBodyText: "" })!;
  expect(providerUpsertFromDraft({ ...host, models: [edited] }).models?.[0]?.extraBody).toEqual({});
  const override = blankOverrideForm({ extraBody: { quality: "low" } });
  expect(applyOverrideToDraft(host, "example", { ...override, extraBodyText: "" }).parsed?.extraBody).toEqual({});
  expect(entryFromCustomForm("gateway", { ...blankCustomForm(), id: "new" })?.extraBody).toBeUndefined();
});

it("updates both audio and input modalities when applying an input override", () => {
  const catalogHost: Draft = {
    ...host,
    models: [{ id: "example", selector: "gateway/example", name: "Example", source: "catalog", status: "available", image: true, reasoning: false, tools: true, input: ["text", "image"] }],
  };
  const updated = applyOverrideToDraft(catalogHost, "example", { ...blankOverrideForm(), inputMode: "audio" });
  expect(updated.parsed).toMatchObject({ image: false, audio: true });
  expect(updated.next.models.find(model => model.id === "example")).toMatchObject({
    image: false,
    audio: true,
    input: ["text", "audio"],
  });
});
