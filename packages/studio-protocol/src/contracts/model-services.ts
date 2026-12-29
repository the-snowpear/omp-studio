import type { RuntimeModelChoice } from "./workbench.js";
import type { AccountResetPolicy, AccountResetPolicyKey } from "./accounts.js";

/** Native system-prompt selection, separate from slash templates and models.yml overrides. */
export interface ModelSystemPromptSelection {
  source: "bundled" | "explicit-template" | "explicit-text" | "discovered-template" | "discovered-text" | "model-template";
  path?: string;
  pattern?: string;
  matchedTemplate?: { pattern: string; path: string };
  fallback?: "missing" | "empty" | "invalid";
}
export interface ModelSystemTemplateBinding {
  pattern: string;
  file: string;
  source: "global" | "project" | "overlay" | "runtime";
  /** The global editor never silently changes a project, --config or session override. */
  editable: boolean;
  effective: boolean;
}
export interface ModelSystemTemplatesList {
  sessionId: string;
  version: string;
  bindings: ModelSystemTemplateBinding[];
}
export interface ModelSystemTemplateFile {
  pattern: string;
  file: string;
  version: string;
  content: string;
  exists: boolean;
  editable: boolean;
}
export interface ModelSystemTemplateWriteResult { pattern: string; file: string; version: string; saved: true }
export interface ModelSystemTemplateInspection {
  selector: string;
  selection: ModelSystemPromptSelection;
  /** Current session/tool context, rendered by the native builder without changing the selected model. */
  preview: string;
  /** Only present for the session's actual model; reflects the committed prompt, not a hypothetical rebuild. */
  live?: { selection?: ModelSystemPromptSelection; content: string; matchesPreview: boolean };
  truncated: boolean;
}
export interface ModelAuthLoginVariant {
  /** Provider-owned identifier, e.g. anthropic-year, otari-region or google-ai-ultra. */
  readonly id: string;
}

export interface ModelAuthProvider {
  id: string;
  name: string;
  available: boolean;
  authenticated: boolean;
  kind: "api-key" | "oauth";
  credentials: Array<{ id: number; label: string; type: "api_key" | "oauth" }>;
  loginBehavior?: "add-account" | "replace";
  credentialProvider?: string;
  /** Native resolution winner, without credential values or environment names. */
  credentialSource?: "runtime" | "config" | "oauth" | "api_key" | "env";
  loginVariant?: ModelAuthLoginVariant["id"];
  priority?: number;
  authStatus?: "active" | "plan-not-enabled" | "ineligible" | "login-disabled" | "quota-exhausted" | "unauthenticated";
  authStatusMessage?: string;
  upgradeUrl?: string;
  deviceBoundDays?: number;
  revokeSupported?: boolean;
  quotaExhausted?: { readonly resetAt?: string; readonly fallbackHints?: readonly string[] };
  deprecation?: { readonly status: "sunsetting" | "sunset"; readonly sunsetDate?: string; readonly message?: string };
  warning?: string;
  paused?: boolean;
  pauseReason?: string;
}
export type ModelAuthProviderSummary = ModelAuthProvider;
export interface ModelAuthProvidersResult { sessionId: string; providers: ModelAuthProviderSummary[] }
export interface ModelAuthLoginResult { providerId: string; authenticated: boolean; cancelled: boolean }
/** Transient browser authorization for the client that started the login. */
export interface ModelAuthDeviceCode { userCode: string; url: string; instructions?: string }
export interface ModelAuthDeviceCodeResult { deviceCode?: ModelAuthDeviceCode }
export type RuntimeModelEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "persistent";
/** Public native thinking metadata, not a models.yml override or a resolved request. */
export interface RuntimeModelThinking {
  mode: "effort" | "budget" | "google-level" | "anthropic-adaptive" | "anthropic-budget-effort";
  efforts: readonly RuntimeModelEffort[];
  defaultLevel?: RuntimeModelEffort;
  effortMap?: Partial<Record<RuntimeModelEffort, string>>;
  supportsDisplay?: boolean;
  prefixBinding?: boolean;
  effortRouting?: Readonly<Partial<Record<RuntimeModelEffort | "off", string>>>;
  effortBudgets?: Readonly<Partial<Record<RuntimeModelEffort, number>>>;
  suppressWhenOff?: boolean;
  requiresEffort?: boolean;
  unverified?: boolean;
  dialectUnverified?: boolean;
}
export interface ProviderEngineDetection {
  type: string;
  source: "explicit" | "discovery" | "name" | "probe-cache";
}
export interface RuntimeModelCost { input: number; output: number; cacheRead: number; cacheWrite: number }
export interface RuntimeModelLongContextCost extends RuntimeModelCost { inputThreshold: number; inputThresholdInclusive?: boolean }
export interface RuntimeModelPricing {
  longContext?: RuntimeModelLongContextCost;
  timeBased?: {
    offPeakMultiplier: number;
    peakWindows: readonly { weekdays: readonly number[]; startMinute: number; endMinute: number }[];
    effectiveRates?: readonly (RuntimeModelCost & { effectiveFrom: number; longContext?: RuntimeModelLongContextCost })[];
  };
}
export interface RuntimeModelDiscovery {
  status: "idle" | "ok" | "empty" | "cached" | "unavailable" | "unauthenticated";
  source?: "bundled" | "cache" | "models.dev" | "provider";
  stale: boolean;
  optional: boolean;
  fetchedAt?: number;
}
export interface ModelRosterEntry extends RuntimeModelChoice {
  intelligenceScore?: number;
  extraBodySupported?: boolean;
  id?: string;
  api: string;
  source?: "registry";
  providerType?: string;
  transport?: "pi-native";
  tools?: boolean;
  input?: readonly ("text" | "image" | "audio")[];
  supportsComputerUse?: boolean;
  supportsDoses?: boolean;
  hostedImage?: boolean;
  maxContextWindow?: number;
  imageCountBudget?: number;
  thinking?: readonly RuntimeModelEffort[];
  thinkingConfig?: RuntimeModelThinking;
  cost?: RuntimeModelCost;
  pricing?: RuntimeModelPricing;
  pricingStatus?: RuntimeModelPricingStatus;
  serviceTierCost?: Readonly<Partial<Record<"flex" | "priority" | "ultrafast", number>>>;
  discovery?: RuntimeModelDiscovery;
  description?: string;
  isNew?: boolean;
  isBeta?: boolean;
  isProviderDefault?: boolean;
  isRecommended?: boolean;
}
export interface RuntimeAvailableModel extends ModelRosterEntry { id: string; source: "registry" }
export type RuntimeModelPricingStatus = "known" | "fixed" | "free" | "included" | "variable" | "unknown";
/** A cursor is opaque and is bound to one frozen Runtime/session/registry generation. */
export interface ModelAvailableReadInput {
  sessionId: string;
  /** Opening a model view asks the native registry to revalidate in the background. */
  revalidate?: boolean;
  cursor?: string;
  providers?: string[];
  limit?: number;
}
export interface ModelAvailableReleaseInput { sessionId: string; snapshotId: string }
/** Refresh completion only; available rows and provider discovery status stay in transient reads. */
export interface ModelAvailableRefreshResult { sessionId: string; refreshed: true }
export type ModelAvailableOperation =
  | ({ kind: "models.available.read" } & ModelAvailableReadInput)
  | ({ kind: "models.available.release" } & ModelAvailableReleaseInput);
export interface ModelAvailablePage {
  sessionId: string;
  snapshotId: string;
  /** Opaque generation, not a credential fingerprint. */
  version: string;
  expiresAt: number;
  /** Re-reading this cursor also checks that the snapshot is still current. */
  cursor: string;
  nextCursor?: string;
  total: number;
  truncated: boolean;
  models: RuntimeAvailableModel[];
  providerEngines?: Readonly<Record<string, ProviderEngineDetection>>;
}
export interface ModelProviderRoster {
  total?: number;
  truncated?: boolean;
  providerId: string;
  authenticated: boolean;
  authoritative: boolean;
  status: "ready" | "unavailable" | "error";
  error?: string;
  models: ModelRosterEntry[];
}

/** Reads are transient: template bodies/previews never enter a reducer or command ledger. */
export interface ModelAntigravityReadiness {
  providerId: "antigravity-cli";
  installed: boolean;
  authenticated: boolean;
  bridgeReady: boolean;
  status: "not-installed" | "not-authenticated" | "bridge-unavailable" | "ready" | "error";
  version?: string;
  source?: "managed" | "override";
  error?: string;
}
/** AgentSession retains one dose recipe, bound to the model id even while a different model is selected. */
export interface ModelDoseState {
  sessionId: string;
  selector: string | null;
  supportsDoses: boolean;
  presets: Readonly<Record<string, string>>;
  saved?: { modelId: string; recipe: string; active: boolean };
}

/** Markdown with models/exclude/at frontmatter, not a systemPromptTemplates binding. */
export interface ModelInstructionKey { scope: "user" | "project"; name: string }
export interface ModelInstructionEntry extends ModelInstructionKey {
  state: "matched" | "unmatched" | "shadowed" | "inactive" | "invalid";
  at?: string;
  diagnostic?: string;
}
export interface ModelInstructionList {
  selector: string | null;
  directories: Record<ModelInstructionKey["scope"], string>;
  files: ModelInstructionEntry[];
}
export interface ModelInstructionFile extends ModelInstructionKey { version: string; content: string }
export interface ModelInstructionSaved extends ModelInstructionKey { version: string; saved: true }

export interface ModelServicesQueryInputMap {
  "models.doses.get": { sessionId: string };
  "models.instructions.list": { sessionId: string; selector?: string };
  "models.instructions.read": { sessionId: string } & ModelInstructionKey;
  "models.antigravity.readiness": { sessionId: string };
  "models.available.read": ModelAvailableReadInput;
  "models.available.release": ModelAvailableReleaseInput;
  "models.systemTemplates.list": { sessionId: string };
  "models.systemTemplates.inspect": { sessionId: string; selector: string };
  "models.systemTemplates.file.read": { sessionId: string; pattern: string };
  "models.auth.providers.read": { sessionId: string };
  "models.auth.deviceCode.read": { sessionId: string; providerId: string; attemptId: string };
}
export interface ModelServicesQueryResultMap {
  "models.doses.get": ModelDoseState;
  "models.instructions.list": ModelInstructionList;
  "models.instructions.read": ModelInstructionFile;
  "models.antigravity.readiness": ModelAntigravityReadiness;
  "models.available.read": ModelAvailablePage;
  "models.available.release": { released: boolean };
  "models.systemTemplates.list": ModelSystemTemplatesList;
  "models.systemTemplates.inspect": ModelSystemTemplateInspection;
  "models.systemTemplates.file.read": ModelSystemTemplateFile;
  "models.auth.providers.read": ModelAuthProvidersResult;
  "models.auth.deviceCode.read": ModelAuthDeviceCodeResult;
}
export interface ModelServicesCommandInputMap {
  /** A null recipe clears the session override, including a suspended recipe. */
  "models.doses.set": { sessionId: string; selector: string | null; recipe: string | null };
  /** A null version creates a new file without replacing an existing one. */
  "models.instructions.write": { sessionId: string; version: string | null; content: string } & ModelInstructionKey;
  "models.available.refresh": { sessionId: string; provisioning?: true };
  "models.systemTemplates.binding.set": { sessionId: string; version: string; pattern: string; previousPattern?: string; file: string | null };
  "models.systemTemplates.file.write": { sessionId: string; pattern: string; version: string; content: string };
  "models.auth.login": { sessionId: string; providerId: string; attemptId?: string };
  "models.auth.cancel": { sessionId: string; providerId: string; attemptId?: string };
  "models.auth.key.set": { sessionId: string; providerId: string; apiKey: string };
  "models.auth.key.remove": { sessionId: string; providerId: string; credentialId: number };
  "models.auth.unpause": { sessionId: string; providerId: string; scope: "global"; confirmed: true };
  "models.provider.roster.refresh": { sessionId: string; providerId: string };
  "models.accounts.resetPolicy.set": { sessionId: string; key: AccountResetPolicyKey; mode: AccountResetPolicy["mode"] };
}
export interface ModelServicesCommandResultMap {
  "models.doses.set": ModelDoseState;
  "models.instructions.write": ModelInstructionSaved;
  "models.available.refresh": ModelAvailableRefreshResult;
  "models.systemTemplates.binding.set": ModelSystemTemplatesList;
  "models.systemTemplates.file.write": ModelSystemTemplateWriteResult;
  "models.auth.login": ModelAuthLoginResult;
  "models.auth.cancel": { cancelled: boolean };
  "models.auth.key.set": ModelAuthProvidersResult;
  "models.auth.key.remove": ModelAuthProvidersResult;
  "models.auth.unpause": ModelAuthProvidersResult;
  "models.provider.roster.refresh": ModelProviderRoster;
  "models.accounts.resetPolicy.set": AccountResetPolicy;
}
export type ModelServicesOperation = {
  [K in keyof ModelServicesQueryInputMap]: { kind: K } & ModelServicesQueryInputMap[K]
}[keyof ModelServicesQueryInputMap] | {
  [K in keyof ModelServicesCommandInputMap]: { kind: K } & ModelServicesCommandInputMap[K]
}[keyof ModelServicesCommandInputMap];

export const MODEL_SERVICES_QUERY_KINDS = ["models.available.read", "models.available.release", "models.antigravity.readiness", "models.doses.get", "models.instructions.list", "models.instructions.read", "models.systemTemplates.list", "models.systemTemplates.inspect", "models.systemTemplates.file.read", "models.auth.providers.read", "models.auth.deviceCode.read"] as const satisfies readonly (keyof ModelServicesQueryInputMap)[];
export const MODEL_SERVICES_COMMAND_KINDS = ["models.available.refresh", "models.doses.set", "models.instructions.write", "models.systemTemplates.binding.set", "models.systemTemplates.file.write", "models.auth.login", "models.auth.cancel", "models.auth.key.set", "models.auth.key.remove", "models.auth.unpause", "models.provider.roster.refresh", "models.accounts.resetPolicy.set"] as const satisfies readonly (keyof ModelServicesCommandInputMap)[];
export function isModelServicesQueryKind(kind: string): kind is keyof ModelServicesQueryInputMap {
  return (MODEL_SERVICES_QUERY_KINDS as readonly string[]).includes(kind);
}
export function isModelServicesKind(kind: string): kind is ModelServicesOperation["kind"] {
  return isModelServicesQueryKind(kind) || (MODEL_SERVICES_COMMAND_KINDS as readonly string[]).includes(kind);
}
