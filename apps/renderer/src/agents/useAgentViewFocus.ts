import { useEffect, useRef, type RefObject } from "react";
import type { StudioClient } from "@omp-studio/client-contract";

export function agentFocusSupported(manifest: { readonly capabilities: readonly { readonly id: string; readonly grade?: string }[] } | undefined): boolean {
  return manifest?.capabilities.some(capability => capability.id === "agent.view.focus" && capability.grade !== "unavailable") === true;
}

type FocusEntry = { root: HTMLElement; client: StudioClient; agentId: string | null };
const documents = new WeakMap<Document, { entries: Set<FocusEntry>; dispose: () => void }>();
const reported = new WeakMap<StudioClient, string | null>();
let active: FocusEntry | null = null;

function report(entry: FocusEntry, agentId: string | null) {
  if (reported.get(entry.client) === agentId) return;
  reported.set(entry.client, agentId);
  void entry.client.command("agent.view.focus", { agentId }).catch(() => {
    // An old Runtime must not interrupt navigation. A later real focus may retry.
    if (reported.get(entry.client) === agentId) reported.delete(entry.client);
  });
}

function activate(entry: FocusEntry | null) {
  if (active && active.client !== entry?.client) report(active, null);
  active = entry;
  if (entry) report(entry, entry.agentId);
}

/** Only actual pointer/keyboard focus owns the signal; merely mounting a visible pane does not. */
export function useAgentViewFocus(ref: RefObject<HTMLElement | null>, client: StudioClient | undefined, enabled: boolean, agentId: string | null) {
  const entryRef = useRef<FocusEntry | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  useEffect(() => {
    const root = ref.current;
    if (!enabled || !client || !root) return;
    const doc = root.ownerDocument;
    let state = documents.get(doc);
    if (!state) {
      const entries = new Set<FocusEntry>();
      const onFocus = (event: Event) => {
        const target = event.target as Node | null;
        let selected: FocusEntry | null = null;
        for (const candidate of entries) {
          if (target && candidate.root.contains(target) && !candidate.root.closest("[hidden], [inert]")) {
            if (!selected || selected.root.contains(candidate.root)) selected = candidate;
          }
        }
        activate(selected);
      };
      doc.addEventListener("focusin", onFocus, true);
      doc.addEventListener("pointerdown", onFocus, true);
      state = { entries, dispose: () => {
        doc.removeEventListener("focusin", onFocus, true);
        doc.removeEventListener("pointerdown", onFocus, true);
      } };
      documents.set(doc, state);
    }
    const entry = { root, client, agentId };
    entryRef.current = entry;
    state.entries.add(entry);
    if (root.contains(doc.activeElement)) activate(entry);
    return () => {
      state.entries.delete(entry);
      entryRef.current = null;
      if (active === entry) {
        if (enabledRef.current) activate(null);
        else { active = null; reported.delete(entry.client); }
      }
      if (state.entries.size === 0) { state.dispose(); documents.delete(doc); }
    };
  }, [ref, client, enabled]);
  useEffect(() => {
    const entry = entryRef.current;
    if (!entry) return;
    entry.agentId = agentId;
    if (active === entry) report(entry, agentId);
  }, [agentId]);
}
