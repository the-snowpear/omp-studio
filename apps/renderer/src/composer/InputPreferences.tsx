import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { InputPreferences, StudioRuntimeSettingsSnapshot } from "@omp-studio/studio-protocol";

export const DEFAULT_INPUT_PREFERENCES: InputPreferences = {
  "paste.largeMenuThreshold": 100,
  "paste.autoFileThreshold": 2000,
  "tools.approvalKeys": "default",
  "input.confirmClear": "off",
  "input.confirmExit": "off",
  "input.confirmInterrupt": false,
  "input.continueShortcuts": [".", "c"],
};

// Until the scoped read arrives, don't create files on the strength of a default
// or of a previous connection. Legacy Hosts can omit the automatic cutoff.
const PENDING_INPUT_PREFERENCES = { ...DEFAULT_INPUT_PREFERENCES, "paste.autoFileThreshold": 0 };

export const InputPreferencesContext = createContext<InputPreferences>(DEFAULT_INPUT_PREFERENCES);
export const useInputPreferences = () => useContext(InputPreferencesContext);

export function useWorkspaceInputPreferences(
  client: StudioClient,
  settings: StudioRuntimeSettingsSnapshot | undefined,
  visible: boolean,
  preview: boolean,
  scopeKey?: string,
) {
  const [configured, setConfigured] = useState<{ client: StudioClient; scopeKey: string | undefined; values: InputPreferences }>();
  const generation = useRef(0);
  useEffect(() => {
    if (!visible || preview) {
      setConfigured(undefined);
      return;
    }
    const read = () => {
      const requestEpoch = ++generation.current;
      void client.query("composer.preferences.get", { configuredOnly: true }).then(values => {
        if (generation.current === requestEpoch) setConfigured({ client, scopeKey, values });
      }).catch(() => {
        if (generation.current === requestEpoch) setConfigured(undefined);
      });
    };
    read();
    window.addEventListener("omp-input-preferences-changed", read);
    return () => {
      generation.current++;
      window.removeEventListener("omp-input-preferences-changed", read);
    };
  }, [client, visible, preview, scopeKey]);

  if (preview) return DEFAULT_INPUT_PREFERENCES;
  const result = { ...(configured?.client === client && configured.scopeKey === scopeKey ? configured.values : PENDING_INPUT_PREFERENCES) };
  for (const key of Object.keys(DEFAULT_INPUT_PREFERENCES) as (keyof InputPreferences)[]) {
    if (settings?.[key] !== undefined) Object.assign(result, { [key]: settings[key] });
  }
  return result;
}
