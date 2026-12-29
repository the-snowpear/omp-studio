import { SESSION_THINKING_SELECTORS, type ModelConfigReadModel, type ModelRoleRecord, type SessionThinkingSelector } from "@omp-studio/client-contract";
import type { SessionModelRoleState, StudioSpeed } from "@omp-studio/studio-protocol";
import type { ModelPickerCandidate } from "./modelPresentation";

/** Share only configured selectors and their role display metadata, never credentials or a verified roster. */
export function configuredPickerCatalog(data: ModelConfigReadModel) {
  const unverified = data.availability?.status === "unverified";
  const roleTargets = new Set(data.roles.map(role => role.primary));
  const runnerKinds = new Map(data.availableModels.flatMap(model => model.kind && model.kind !== "chat" ? [[model.selector, model.kind] as const] : []));
  const providers = data.providers.flatMap(({ id: provider, name, local, enabled, models }) => {
    // Keep names and kinds for configured roles, but don't offer registry-only rows as a model list.
    const configured = models.flatMap(model => {
      const listed = unverified || model.source === "custom";
      if (!listed && !roleTargets.has(model.selector)) return [];
      const kind = runnerKinds.get(model.selector) ?? model.kind;
      return [{ provider, id: model.id, selector: model.selector, name: model.name, listed,
        ...(kind && { kind }), image: false, tools: false, reasoning: false }];
    });
    return configured.length ? [{ id: provider, name, local, enabled, models: configured }] : [];
  });
  const roles: readonly ModelRoleRecord[] = data.roles.map(({ issue: _runtimeIssue, ...role }) => role);
  return { configuredOnly: true, providers, roles, availableModels: [], availability: { status: "unverified", source: "none" } } as const;
}
export type DraftPickerCatalog = ReturnType<typeof configuredPickerCatalog>;
export type PickerCatalog = ModelConfigReadModel | DraftPickerCatalog;

/** Both the picker and mentions can use configured models until Runtime verifies the roster. */
export function pickableModels(data: PickerCatalog | null, allowConfigured: boolean): readonly ModelPickerCandidate[] {
  if (!data) return [];
  if (!allowConfigured || data.availability?.status !== "unverified") return data.availableModels;
  return data.providers.filter(provider => provider.enabled).flatMap(provider =>
    provider.models.map(model => ({ ...model, provider: provider.id })));
}

export type SelectorModel = { selector: string; id: string };

/** Mirrors native literal-ID-first precedence; never strips suffixes before catalog lookup. */
export function resolveModelSelector<T extends SelectorModel>(selector: string, models: readonly T[]): { model: T; thinking?: SessionThinkingSelector; speed?: StudioSpeed } | undefined {
  const wanted = selector.trim();
  if (!wanted) return undefined;
  const find = (value: string) => {
    const key = value.toLowerCase();
    return models.find(row => row.selector.toLowerCase() === key || row.id.toLowerCase() === key);
  };
  const literal = find(wanted);
  if (literal) return { model: literal };
  let base = wanted;
  let speed: StudioSpeed | undefined;
  const speedValue = (value: string) => value === "std" ? "normal" : value === "fast" || value === "ultrafast" || value === "slow" ? value : undefined;
  const thinkingValue = (value: string) => SESSION_THINKING_SELECTORS.includes(value as SessionThinkingSelector) ? value as SessionThinkingSelector : undefined;
  const last = base.lastIndexOf(":");
  if (last > 0) {
    const tail = base.slice(last + 1);
    speed = speedValue(tail);
    if (speed) base = base.slice(0, last);
    else {
      const previous = base.lastIndexOf(":", last - 1);
      const inner = previous > 0 && thinkingValue(tail) ? speedValue(base.slice(previous + 1, last)) : undefined;
      if (inner) { speed = inner; base = `${base.slice(0, previous)}:${tail}`; }
    }
  }
  const exactBase = speed ? find(base) : undefined;
  if (exactBase) return { model: exactBase, ...(speed ? { speed } : {}) };
  const colon = base.lastIndexOf(":");
  const thinking = colon > 0 ? thinkingValue(base.slice(colon + 1)) : undefined;
  const model = thinking ? find(base.slice(0, colon)) : undefined;
  return model ? { model, ...(thinking ? { thinking } : {}), ...(speed ? { speed } : {}) } : undefined;
}

/** A configured literal ID still matters while discovery is incomplete. */
export function roleModels(config: ModelConfigReadModel, runtime: readonly SelectorModel[] = []): readonly SelectorModel[] {
  return [...config.availableModels, ...runtime, ...config.providers.flatMap(provider => provider.models)];
}

export function parseRoleSelector(selector: string, models: readonly SelectorModel[]): { primary: string; thinking?: string } {
  const resolved = resolveModelSelector(selector, models);
  // Role records have no speed field. Keep the original selector for a lossless edit/save.
  if (resolved?.speed) return { primary: selector };
  if (resolved) return { primary: resolved.model.selector, ...(resolved.thinking && { thinking: resolved.thinking }) };
  // Preserve effort on aliases and models not yet in the catalog.
  const colon = selector.lastIndexOf(":");
  const suffix = selector.slice(colon + 1);
  return colon > 0 && (suffix === "inherit" || SESSION_THINKING_SELECTORS.includes(suffix as SessionThinkingSelector))
    ? { primary: selector.slice(0, colon), thinking: suffix } : { primary: selector };
}

export function applyRoleSelector(role: ModelRoleRecord, selector: string, models: readonly SelectorModel[]): ModelRoleRecord {
  const { issue: _ignored, thinking: _thinking, ...rest } = role;
  return { ...rest, ...parseRoleSelector(selector, models) };
}

/** Runtime roles are the effective set, not a patch over YAML. A masked role stays empty. */
export function projectSessionRoles(base: readonly ModelRoleRecord[], selectors: SessionModelRoleState["overrides"],
  overrides: SessionModelRoleState["overrides"], models: readonly SelectorModel[]): ModelRoleRecord[] {
  const byId = new Map(base.map(row => [row.id, row]));
  for (const id of [...Object.keys(selectors), ...Object.keys(overrides)]) {
    if (!byId.has(id)) byId.set(id, { id, name: id, alias: `@${id}`, desc: "", builtin: false, primary: "", scope: "session" });
  }
  return [...byId.values()].map(row => {
    const next = applyRoleSelector(row, selectors[row.id] ?? "", models);
    if (next.primary === row.primary && next.thinking === row.thinking && !Object.hasOwn(overrides, row.id)) return row;
    return { ...next, scope: "session" };
  });
}
