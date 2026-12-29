/**
 * Role-selector thinking levels (`modelRoles` suffix) and how they interact
 * with a model's catalog capability surface.
 *
 * `auto` is session-only and is never a `provider/model:auto` suffix.
 */

import { SESSION_THINKING_LEVELS } from "@omp-studio/studio-protocol";

export const ROLE_THINKING_LEVELS = SESSION_THINKING_LEVELS;
export type RoleThinkingLevel = (typeof ROLE_THINKING_LEVELS)[number];
export const MODEL_CONFIG_THINKING_EFFORTS = ROLE_THINKING_LEVELS.filter(level => level !== "off");
const STANDARD_LEVELS = ROLE_THINKING_LEVELS.filter(level => level !== "persistent");

export type ModelConfigThinkingEffort = (typeof MODEL_CONFIG_THINKING_EFFORTS)[number];

export const MODEL_THINKING_MODES = ["effort", "budget", "google-level", "anthropic-adaptive", "anthropic-budget-effort"] as const;
export interface ModelThinkingConfig {
  readonly unverified?: boolean;
  /** The effort ladder is known while OMP is still probing the wire format. */
  readonly dialectUnverified?: boolean;
  readonly mode: (typeof MODEL_THINKING_MODES)[number];
  readonly efforts: readonly ModelConfigThinkingEffort[];
  readonly defaultLevel?: ModelConfigThinkingEffort;
  readonly effortMap?: Readonly<Partial<Record<ModelConfigThinkingEffort, string>>>;
  readonly supportsDisplay?: boolean;
  readonly requiresEffort?: boolean;
}

/** Project a native/cache/YAML object onto the subset models.yml accepts. */
export function parseModelThinkingConfig(value: unknown): ModelThinkingConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (!MODEL_THINKING_MODES.includes(row.mode as ModelThinkingConfig["mode"])) return undefined;
  let efforts = parseModelThinkingEfforts(row.efforts ?? row.levels);
  if (!efforts.length && typeof row.minLevel === "string" && typeof row.maxLevel === "string") {
    const start = MODEL_CONFIG_THINKING_EFFORTS.indexOf(row.minLevel as ModelConfigThinkingEffort);
    const end = MODEL_CONFIG_THINKING_EFFORTS.indexOf(row.maxLevel as ModelConfigThinkingEffort);
    if (start >= 0 && end >= start) efforts = MODEL_CONFIG_THINKING_EFFORTS.slice(start, end + 1);
  }
  if (!efforts.length) return undefined;
  const effortMap = row.effortMap && typeof row.effortMap === "object"
    ? Object.fromEntries(Object.entries(row.effortMap).filter(([key, mapped]) => MODEL_CONFIG_THINKING_EFFORTS.includes(key as ModelConfigThinkingEffort) && typeof mapped === "string"))
    : undefined;
  return {
    mode: row.mode as ModelThinkingConfig["mode"], efforts,
    ...(row.unverified === true ? { unverified: true } : {}),
    ...(typeof row.dialectUnverified === "boolean" ? { dialectUnverified: row.dialectUnverified } : {}),
    ...(typeof row.defaultLevel === "string" && efforts.includes(row.defaultLevel as ModelConfigThinkingEffort) ? { defaultLevel: row.defaultLevel as ModelConfigThinkingEffort } : {}),
    ...(effortMap && Object.keys(effortMap).length ? { effortMap } : {}),
    ...(typeof row.supportsDisplay === "boolean" ? { supportsDisplay: row.supportsDisplay } : {}),
    ...(typeof row.requiresEffort === "boolean" ? { requiresEffort: row.requiresEffort } : {}),
  };
}

/** Shared by the YAML preview and Host writer. Undefined preserves; null clears. */
export function modelThinkingYamlNode(
  config: ModelThinkingConfig | null | undefined,
  legacyEfforts: readonly string[] | undefined,
  previous: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (config === null) return undefined;
  if (config !== undefined) {
    const out: Record<string, unknown> = { ...previous, ...config };
    for (const key of ["defaultLevel", "effortMap", "supportsDisplay", "requiresEffort"] as const) {
      if (config[key] === undefined) delete out[key];
    }
    for (const key of ["levels", "minLevel", "maxLevel", "unverified", "dialectUnverified"]) delete out[key];
    return out;
  }
  if (legacyEfforts === undefined) return previous;
  const efforts = parseModelThinkingEfforts(legacyEfforts);
  return efforts.length ? { ...previous, mode: previous?.mode ?? "effort", efforts } : undefined;
}

const ROLE_THINKING_SET = new Set<string>(ROLE_THINKING_LEVELS);
const MODEL_CONFIG_THINKING_SET = new Set<string>(MODEL_CONFIG_THINKING_EFFORTS);
const EFFORT_ORDER = MODEL_CONFIG_THINKING_EFFORTS;

function thinkingEffortList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && !Array.isArray(value) && Array.isArray((value as { efforts?: unknown }).efforts)) {
    return (value as { efforts: unknown[] }).efforts;
  }
  return [];
}

export interface RoleThinkingModel {
  readonly reasoning: boolean;
  readonly thinking?: ReadonlyArray<string>;
  readonly thinkingConfig?: (ModelThinkingConfig & { readonly suppressWhenOff?: boolean }) | null;
}

/** Runtime-only suppression can still offer Off even if the wire format requires an effort. */
function requiresThinking(model: RoleThinkingModel): boolean {
  return model.thinkingConfig?.requiresEffort === true && !model.thinkingConfig.suppressWhenOff;
}

export interface RoleThinkingControl {
  readonly ids: ReadonlyArray<RoleThinkingLevel>;
  readonly disabled: boolean;
}

function asEffort(value: string): Exclude<RoleThinkingLevel, "off"> | undefined {
  return EFFORT_ORDER.includes(value as Exclude<RoleThinkingLevel, "off">)
    ? (value as Exclude<RoleThinkingLevel, "off">)
    : undefined;
}

function modelEfforts(model: RoleThinkingModel): ReadonlyArray<Exclude<RoleThinkingLevel, "off">> {
  const raw = model.thinkingConfig?.efforts ?? model.thinking ?? [];
  const allowed = new Set<Exclude<RoleThinkingLevel, "off">>();
  for (const item of raw) {
    const effort = asEffort(item);
    if (effort) allowed.add(effort);
  }
  return EFFORT_ORDER.filter((level) => allowed.has(level));
}

/**
 * Extract user-facing effort ids from an OMP catalog `thinking` field.
 * Catalog stores `{ efforts: string[] }`; a string array is accepted as a
 * fallback. Unknown ids are dropped.
 */
export function parseCacheThinkingEfforts(value: unknown): string[] {
  const allowed = new Set<string>();
  for (const item of thinkingEffortList(value)) {
    if (typeof item === "string" && ROLE_THINKING_SET.has(item) && item !== "off") allowed.add(item);
  }
  return EFFORT_ORDER.filter((level) => allowed.has(level));
}

/**
 * Parse `models.yml` `thinking` / `thinking.efforts` for the model editor.
 * Drops unknown ids (and ignores 'off' which is a role/session control level, not a model effort).
 */
export function parseModelThinkingEfforts(value: unknown): ModelConfigThinkingEffort[] {
  const allowed = new Set<ModelConfigThinkingEffort>();
  for (const item of thinkingEffortList(value)) {
    if (typeof item === "string" && MODEL_CONFIG_THINKING_SET.has(item)) {
      allowed.add(item as ModelConfigThinkingEffort);
    }
  }
  return MODEL_CONFIG_THINKING_EFFORTS.filter((level) => allowed.has(level));
}

/**
 * Options for the role thinking control:
 * - unknown model: full ladder, enabled
 * - `reasoning: false`: Off only, disabled
 * - reasoning but no controllable efforts: full ladder, enabled (write as-is)
 * - has efforts: Off + that ladder
 */
export function roleThinkingControl(model: RoleThinkingModel | undefined): RoleThinkingControl {
  if (!model) return { ids: STANDARD_LEVELS, disabled: false };
  if (!model.reasoning) return { ids: ["off"], disabled: true };
  const efforts = modelEfforts(model);
  if (efforts.length === 0) return { ids: STANDARD_LEVELS, disabled: false };
  return { ids: requiresThinking(model) ? efforts : ["off", ...efforts], disabled: false };
}

/**
 * Snap a requested role thinking suffix onto the model's legal ladder.
 * Off stays Off. Models without a controllable surface keep the request as-is.
 * Unsupported efforts select the nearest tier; ties select the higher tier.
 */
export function clampRoleThinking(
  thinking: string | undefined,
  model: RoleThinkingModel | undefined,
): string | undefined {
  const alias = thinking ? model?.thinkingConfig?.effortMap?.[thinking as ModelConfigThinkingEffort] : undefined;
  const current = alias && alias !== "persistent" && asEffort(alias) ? alias : thinking || undefined;
  if (!model) return current;
  if (!model.reasoning) return current === "off" ? "off" : undefined;
  const efforts = modelEfforts(model);
  // Persistent is explicit, never the nearest depth or the fallback for Off.
  if (thinking === "persistent") {
    if (efforts.includes("persistent")) return "persistent";
    const fallback = model.thinkingConfig?.defaultLevel;
    return fallback && efforts.includes(fallback) ? fallback : undefined;
  }
  const standard = efforts.filter(level => level !== "persistent");
  if (current === "off") return requiresThinking(model) ? efforts[0] : "off";
  if (efforts.length === 0) return current;
  if (!current) return undefined;
  if (efforts.includes(current as Exclude<RoleThinkingLevel, "off">)) return current;
  const requestedIndex = EFFORT_ORDER.indexOf(current as Exclude<RoleThinkingLevel, "off">);
  if (requestedIndex === -1) return standard[0];
  let clamped: string | undefined;
  let distance = Infinity;
  for (const effort of standard) {
    const nextDistance = Math.abs(EFFORT_ORDER.indexOf(effort) - requestedIndex);
    if (nextDistance <= distance) { clamped = effort; distance = nextDistance; }
  }
  return clamped ?? standard[0];
}

/** Only model selection adopts a default; merely reading a role never rewrites it. */
export function thinkingForRoleModel(thinking: string | undefined, model: RoleThinkingModel | undefined): string | undefined {
  return clampRoleThinking(thinking ?? model?.thinkingConfig?.defaultLevel, model);
}
