import { createContext, useCallback, useContext, useMemo, useSyncExternalStore, type ReactNode } from "react";
import type { Association } from "./resolve";

type Rules = readonly Association[];
const EMPTY: Rules = [];
const cache = new Map<string, Rules>();
const listeners = new Map<string, Set<() => void>>();
const prefix = "omp.file-viewer.associations.v1.";

export function associationKey(installation: string | undefined, target: string | null, workspace: string | undefined, preview: boolean) {
  if (!workspace || !preview && !installation) return;
  return (preview ? "demo." : prefix) + JSON.stringify([preview ? null : installation, target, workspace]);
}

export function readAssociations(key: string | undefined): Rules {
  if (!key) return EMPTY;
  const current = cache.get(key);
  if (current) return current;
  let result = EMPTY;
  if (key.startsWith(prefix)) {
    try {
      const stored = JSON.parse(localStorage.getItem(key) ?? "[]") as Association[];
      result = stored.filter(item => item && (item.kind === "name" || item.kind === "suffix")
        && typeof item.match === "string" && typeof item.language === "string");
    } catch { /* This client can still set a temporary preference. */ }
  }
  cache.set(key, result);
  return result;
}

export function updateAssociation(key: string, match: Pick<Association, "kind" | "match">, language?: string) {
  const next = readAssociations(key).filter(item => item.kind !== match.kind || item.match !== match.match);
  if (language) next.push({ ...match, language });
  cache.set(key, next);
  let persisted = false;
  if (key.startsWith(prefix)) {
    try {
      if (next.length) localStorage.setItem(key, JSON.stringify(next));
      else localStorage.removeItem(key);
      persisted = true;
    } catch { /* Only this session has the new rule. */ }
  }
  for (const listener of listeners.get(key) ?? []) listener();
  return persisted;
}

export function useAssociations(key?: string) {
  const subscribe = useCallback((notify: () => void) => {
    if (!key) return () => {};
    const active = listeners.get(key) ?? new Set();
    listeners.set(key, active);
    active.add(notify);
    return () => {
      active.delete(notify);
      if (!active.size) listeners.delete(key);
    };
  }, [key]);
  return useSyncExternalStore(subscribe, () => readAssociations(key));
}

const Project = createContext<{ rules: Rules; insensitive: boolean }>({ rules: EMPTY, insensitive: false });
export const useProjectLanguages = () => useContext(Project);
export function ProjectLanguages({ scope, insensitive, children }: { scope: string | undefined; insensitive: boolean; children: ReactNode }) {
  const rules = useAssociations(scope);
  const value = useMemo(() => ({ rules, insensitive }), [rules, insensitive]);
  return <Project.Provider value={value}>{children}</Project.Provider>;
}
