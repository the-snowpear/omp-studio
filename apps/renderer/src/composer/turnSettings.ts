import { useCallback, useLayoutEffect, useRef } from "react";
import type { TurnPreferences } from "@omp-studio/client-contract";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import { useTargetMemory } from "../workspaces/ExecutionTargets";

type Mode = TurnPreferences["mode"];
export const NEXT_MODE_KEY = "composer.nextMode";

function read(key: string): DraftSessionPreset {
  try { return JSON.parse(localStorage.getItem(key) ?? "{}"); } catch { return {}; }
}
function save(key: string, preset: DraftSessionPreset) {
  try {
    if (preset.model || preset.thinking) localStorage.setItem(key, JSON.stringify(preset));
    else localStorage.removeItem(key);
  } catch { /* Session memory still owns the current choice. */ }
}

export function useTurnSettings(target: string | null, sessionId: string | undefined,
  draftId: string, initial: DraftSessionPreset | undefined, active: string | undefined) {
  const key = (id: string) => "omp.composer.model." + JSON.stringify([target, id]);
  const owner = key(sessionId ?? draftId);
  const [manual, setManual] = useTargetMemory<DraftSessionPreset>(owner, () => {
    const stored = read(owner);
    return stored.model || stored.thinking ? stored : { ...(initial?.model && { model: initial.model }), ...(initial?.thinking && { thinking: initial.thinking }) };
  });
  // A first keystroke can give the initial draft a durable id before the Host binds it.
  useLayoutEffect(() => {
    if (manual.model || manual.thinking) save(owner, manual);
  }, [owner, manual]);
  const [intent, setIntent] = useTargetMemory<Mode>(NEXT_MODE_KEY, () => undefined);
  // Only a known legacy Runtime needs a catalog fallback. New or reconnecting
  // sessions resolve the effective role (including its effort) at turn time.
  const planFallback = useRef<DraftSessionPreset | undefined>(undefined);
  const receivePlan = useCallback((value: DraftSessionPreset | undefined) => { planFallback.current = value; }, []);
  function change(preset: DraftSessionPreset) {
    const { approvalMode: _, worktree: _worktree, ...model } = preset;
    save(owner, model);
    setManual(model);
  }
  function bind(id: string) {
    if (sessionId || id === draftId) return;
    const current = read(owner);
    if (current.model || current.thinking) {
      save(key(id), current);
      save(owner, {});
    }
  }
  function freeze(mode = intent): TurnPreferences {
    const automatic = !manual.model && (mode ?? active) === "plan" ? planFallback.current : undefined;
    const model = manual.model ?? automatic?.model;
    const thinking = manual.thinking ?? automatic?.thinking;
    return { ...(mode && { mode }), ...(model && { model: model.selector }),
      ...(thinking && { thinking }), manual: Boolean(manual.model) };
  }
  return { manual, change, intent, setIntent, freeze, bind, receivePlan, planSelected: (intent ?? active) === "plan" };
}
