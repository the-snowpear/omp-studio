import { type ModelParameterDraft } from "../modelParameterDraft";
import type { ModelAuthType, ModelCatalogEntry, ModelKind, ModelOverridePatch, ModelProviderTestResult, ModelRoleRecord } from "@omp-studio/client-contract";
import { useI18n } from "../../i18n";

export type I18nT = ReturnType<typeof useI18n>["t"];

/** Connection-test result bound to the surface that triggered it. */
export type TestResultView = ModelProviderTestResult & {
  readonly source: "list" | "editor";
  readonly providerId: string | undefined;
};

export type DraftOverride = { -readonly [K in keyof ModelOverridePatch]?: ModelOverridePatch[K] };

export type Draft = {
  id: string;
  name: string;
  website: string;
  note: string;
  api: string;
  type: string;
  icon: string;
  endpointUrl: string;
  local: boolean;
  enabled: boolean;
  authType: ModelAuthType;
  apiKey: string;
  envName: string;
  command: string;
  discoveryType: string;
  advertisedReasoning?: boolean;
  discoveryTimeoutMs?: number;
  headersText: string;
  disableStrictTools: boolean;
  transport: "" | "pi-native";
  remoteCompactionEnabled: boolean;
  remoteCompactionEndpoint: string;
  remoteCompactionModel: string;
  models: ModelCatalogEntry[];
  modelOverrides: Record<string, DraftOverride>;
};

export type ModelsTab = "catalog" | "discovery" | "custom";

export type ModelEditState =
  | { kind: "override"; modelId: string; draft: DraftOverrideForm; providerId?: string }
  | { kind: "custom"; index: number; draft: CustomModelForm; providerId?: string }
  | { kind: "add"; draft: CustomModelForm; providerId?: string };

export type SharedModelForm = {
  parameters: ModelParameterDraft;
  /** "" inherits the catalog kind; otherwise written as `kind:` on the override. */
  kind: ModelKind | "";
  /** "" inherits the model's API; otherwise written as `api:` on the override. */
  api: string;
  bedrockMessagesApi: "" | "true" | "false";
  requiresThinkingPresence: "" | "true" | "false";
  extendedCacheTtlBeta: "" | "true" | "false";
  statefulResponses: "" | "true" | "false";
  preferWebsockets: "" | "true" | "false";
  supportsNoneToolChoice: "" | "true" | "false";
  supportsPromptCacheBreakpoints: "" | "true" | "false";
  neutralizeDeepseekSpecialTokens: "" | "true" | "false";
  thinkingFormat: string;
  promptCacheSessionHeader: string;
  sessionHeader: string;
  extraBodyText: string;
  hadExtraBody: boolean;
  voice: string;
  speechFormats: string[];
  name: string;
  costIn: string;
  costOut: string;
  costCacheR: string;
  costCacheW: string;
  premiumMultiplier: string;
  imageCountBudget: string;
  headersText: string;
  snapcompactVariant: string;
  snapcompactFrame: string;
  contextPromotionTarget: string;
  compactionModel: string;
  rcEndpoint: string;
  rcModel: string;
};

export type DraftOverrideForm = SharedModelForm & {
  tools: "" | "true" | "false";
  image: "" | "true" | "false";
  omitMaxOutputTokens: "" | "true" | "false";
  rcEnabled: "" | "true" | "false";
};

export type CustomModelForm = SharedModelForm & {
  id: string;
  /** Carried through unchanged; the dialog does not edit it. */
  webSearch: string;
  tools: boolean;
  image: boolean;
  omitMaxOutputTokens: boolean;
  baseUrl: string;
  rcEnabled: boolean;
};

export type ModelRoleDraft = ModelRoleRecord & { readonly thinkingAdjustment?: string };
