/** JSON-compatible native setting values; null represents an unset optional value. */
export type SettingsRegistryValue = string | number | boolean | null | SettingsRegistryValue[] | { [key: string]: SettingsRegistryValue };
export type SettingsRegistrySource = "env" | "runtime" | "overlay" | "project" | "global" | "default";
export type SettingsRegistryScope = "session" | "global";
export type SettingsRegistryScopePolicy = "session_or_global" | "global_only" | "read_only";
export interface SettingsRegistryOption {
  value: string;
  label: string;
  description?: string;
  condition?: string;
}
export interface TextToolModelState {
  key: string;
  nativeOnly: boolean;
  enabled: boolean;
  override: boolean | null;
  configured: boolean;
  madeNativeCall: boolean;
}
export interface TextToolModelAction {
  model: string;
  action: "on" | "off" | "reset" | "status";
}
export interface SettingsDefaultReview {
  current: SettingsRegistryValue;
  next: SettingsRegistryValue;
}
export interface SettingsRegistryItem {
  /** Absent on older runtimes; null means no model is selected. */
  textToolModel?: TextToolModelState | null;
  /** Only active, unacknowledged native changes are offered for review. */
  defaultChange?: SettingsDefaultReview & { about: string; before: string; now: string; why: string };
  id: string;
  type: "boolean" | "enum" | "number" | "string" | "array" | "record" | "json";
  tab: string;
  group?: string;
  label: string;
  description: string;
  warning?: string;
  defaultValue: SettingsRegistryValue;
  values?: string[];
  options?: SettingsRegistryOption[];
  secret?: boolean;
  credential?: boolean;
  editor?: "json";
  ordered?: boolean;
  effectiveValue: SettingsRegistryValue;
  configuredValue: SettingsRegistryValue;
  source: SettingsRegistrySource;
  scopePolicy: SettingsRegistryScopePolicy;
  restartRequired?: boolean;
  /** Authored layers, never the merged/path-resolved effective rule list. Secrets omit these. */
  editableLayers?: { global: SettingsRegistryValue; session: SettingsRegistryValue };
  /** Credential presence only; secret values are always null in read and write responses. */
  configured?: boolean;
}
export type SettingsRegistryOperation =
  | { kind: "settings.registry.read"; sessionId: string; tab?: string }
  | { kind: "settings.value.set"; sessionId: string; id: string; value: SettingsRegistryValue; scope: SettingsRegistryScope; review?: SettingsDefaultReview }
  | { kind: "settings.override.clear"; sessionId: string; id: string; scope?: SettingsRegistryScope; review?: SettingsDefaultReview };
export interface SettingsRegistryResultMap {
  "settings.registry.read": { items: SettingsRegistryItem[]; version: string };
  "settings.value.set": SettingsRegistryItem;
  "settings.override.clear": SettingsRegistryItem;
}
export const SETTINGS_REGISTRY_KINDS = ["settings.registry.read", "settings.value.set", "settings.override.clear"] as const;
export const SETTINGS_REGISTRY_READ_KINDS = ["settings.registry.read"] as const;
export function isSettingsRegistryKind(value: string): value is SettingsRegistryOperation["kind"] {
  return (SETTINGS_REGISTRY_KINDS as readonly string[]).includes(value);
}
