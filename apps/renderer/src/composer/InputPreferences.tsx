import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { InputPreferences, StudioRuntimeSettingsSnapshot } from "@omp-studio/studio-protocol";

export const DEFAULT_INPUT_PREFERENCES: InputPreferences = {
  "paste.largeMenuThreshold": 100,
  "tools.approvalKeys": "default",
  "input.confirmClear": "off",
  "input.confirmExit": "off",
  "input.confirmInterrupt": false,
  "input.continueShortcuts": [".", "c"],
};

export const InputPreferencesContext = createContext<InputPreferences>(DEFAULT_INPUT_PREFERENCES);
export const useInputPreferences = () => useContext(InputPreferencesContext);

export function useWorkspaceInputPreferences(
  client: StudioClient,
  settings: StudioRuntimeSettingsSnapshot | undefined,
  visible: boolean,
  preview: boolean,
  scopeKey?: string,
) {
  const [configured, setConfigured] = useState({ scopeKey, values: DEFAULT_INPUT_PREFERENCES });
  const generation = useRef(0);
  useEffect(() => {
    const epoch = ++generation.current;
    if (!visible || preview) {
      if (preview) setConfigured({ scopeKey, values: DEFAULT_INPUT_PREFERENCES });
      return () => { generation.current++; };
    }
    let active = true;
    const read = () => {
      const requestEpoch = ++generation.current;
      void client.query("composer.preferences.get", {}).then(result => {
        if (active && generation.current === requestEpoch) setConfigured({ scopeKey, values: result });
      }).catch(() => {
        if (active && generation.current === requestEpoch) setConfigured({ scopeKey, values: DEFAULT_INPUT_PREFERENCES });
      });
    };
    read();
    window.addEventListener("omp-input-preferences-changed", read);
    return () => {
      active = false;
      if (generation.current === epoch) generation.current++;
      window.removeEventListener("omp-input-preferences-changed", read);
    };
  }, [client, visible, preview, scopeKey]);

  if (preview) return DEFAULT_INPUT_PREFERENCES;
  const result = { ...(configured.scopeKey === scopeKey ? configured.values : DEFAULT_INPUT_PREFERENCES) };
  for (const key of Object.keys(result) as (keyof InputPreferences)[]) {
    if (settings?.[key] !== undefined) Object.assign(result, { [key]: settings[key] });
  }
  return result;
}
