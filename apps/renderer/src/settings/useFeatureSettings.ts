import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type ReactNode, type SetStateAction } from "react";
import type { CommandInput, StudioClient } from "@omp-studio/client-contract";
import type { FeatureSettingKey, FeatureSettingRow, FeatureSettingsResultMap, FeatureSettingValue } from "@omp-studio/studio-protocol";
import type { NativePreferencesContext } from "./nativeContext";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { readWorkbench } from "../workbenchRead";

export interface FeatureSettingsProps {
  client?: StudioClient | undefined;
  context?: NativePreferencesContext | undefined;
  visible: boolean;
}

const inFlightReads = new WeakMap<StudioClient, Map<string, Promise<{ settings: FeatureSettingRow[] }>>>();

function readFeatureSettingsOnce(
  client: StudioClient,
  sessionId: string,
  invoke: <K extends keyof FeatureSettingsResultMap>(kind: K, input: CommandInput<K>) => Promise<FeatureSettingsResultMap[K]>,
): Promise<{ settings: FeatureSettingRow[] }> {
  let bySession = inFlightReads.get(client);
  if (!bySession) {
    bySession = new Map();
    inFlightReads.set(client, bySession);
  }
  const existing = bySession.get(sessionId);
  if (existing) return existing;
  const pending = invoke("preferences.features.get", { sessionId }).finally(() => {
    if (bySession?.get(sessionId) === pending) bySession.delete(sessionId);
  });
  bySession.set(sessionId, pending);
  return pending;
}

interface FeatureSettingsSharedState {
  readonly client: StudioClient | undefined;
  readonly sessionId: string | undefined;
  readonly preview: boolean;
  readonly rows: FeatureSettingRow[];
  readonly setRows: Dispatch<SetStateAction<FeatureSettingRow[]>>;
  readonly loading: boolean;
  readonly loadError: string;
  readonly busy: boolean;
  readonly setBusy: Dispatch<SetStateAction<boolean>>;
  readonly ownerEpochRef: MutableRefObject<number>;
  readonly activeWriteRef: MutableRefObject<number>;
  readonly writeTokenRef: MutableRefObject<number>;
  readonly demoGlobalsRef: MutableRefObject<Partial<Record<FeatureSettingKey, FeatureSettingRow>>>;
  readonly refresh: () => Promise<void>;
  readonly invoke: <K extends keyof FeatureSettingsResultMap>(kind: K, input: CommandInput<K>) => Promise<FeatureSettingsResultMap[K]>;
}

const FeatureSettingsContext = createContext<FeatureSettingsSharedState | null>(null);

function useFeatureSettingsOwner({ client, target, enabled, preview }: {
  client: StudioClient | undefined;
  target: NativePreferencesContext | undefined;
  enabled: boolean;
  preview: boolean;
}): FeatureSettingsSharedState {
  const sessionId = target?.sessionId;
  const [rows, setRows] = useState<FeatureSettingRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(preview);
  const [loadError, setLoadError] = useState("");
  const ownerEpochRef = useRef(0);
  const readEpochRef = useRef(0);
  const activeWriteRef = useRef(0);
  const writeTokenRef = useRef(0);
  const loadedRef = useRef(false);
  const demoGlobalsRef = useRef<Partial<Record<FeatureSettingKey, FeatureSettingRow>>>({});
  const ownerRef = useRef({ client, sessionId, preview });

  const available = preview || !!(client && target?.available && sessionId
    && target.capabilities?.capabilities.some(row => row.id === "preferences.features.get" && row.grade !== "unavailable"));

  const invoke = useCallback(async <K extends keyof FeatureSettingsResultMap>(kind: K, input: CommandInput<K>): Promise<FeatureSettingsResultMap[K]> => {
    if (!client) throw Error("Runtime unavailable");
    if (kind === "preferences.features.get") {
      return await readWorkbench(client, kind, input as CommandInput<"preferences.features.get">, target?.capabilities) as FeatureSettingsResultMap[K];
    }
    const handle = await client.command(kind, input);
    return (await waitReceipt<{ result: FeatureSettingsResultMap[K] }>(client, handle.requestId)).result;
  }, [client, target?.capabilities]);

  useEffect(() => {
    const sameOwner = ownerRef.current.client === client
      && ownerRef.current.sessionId === sessionId
      && ownerRef.current.preview === preview;
    if (!sameOwner) {
      ownerRef.current = { client, sessionId, preview };
      ownerEpochRef.current += 1;
      readEpochRef.current += 1;
      activeWriteRef.current = 0;
      loadedRef.current = false;
      demoGlobalsRef.current = {};
      setBusy(false);
      setLoading(false);
      setLoadError("");
      setRows([]);
    }
    if (preview && enabled && !loadedRef.current) {
      let active = true;
      setLoading(true);
      void import("../preview/featureSettingsPreview").then(module => {
        if (!active) return;
        loadedRef.current = true;
        setRows(structuredClone(module.PREVIEW_FEATURE_SETTINGS));
        setLoading(false);
      });
      return () => { active = false; };
    }
    if (!preview && !available) {
      ownerEpochRef.current += 1;
      readEpochRef.current += 1;
      activeWriteRef.current = 0;
      loadedRef.current = false;
      setBusy(false);
      setLoading(false);
      setLoadError("");
      setRows(current => current.length === 0 ? current : []);
      return;
    }
    // Inactive surfaces retain their loaded rows without starting another read.
    if (preview || !enabled || !available || !client || !sessionId || loadedRef.current) return;
    const ownerEpoch = ownerEpochRef.current;
    const readEpoch = ++readEpochRef.current;
    setLoading(true);
    setLoadError("");
    void readFeatureSettingsOnce(client, sessionId, invoke)
      .then((result) => {
        if (ownerEpoch === ownerEpochRef.current && readEpoch === readEpochRef.current) {
          loadedRef.current = true;
          setRows(result.settings);
        }
      })
      .catch((cause) => {
        if (ownerEpoch === ownerEpochRef.current && readEpoch === readEpochRef.current) {
          setLoadError(hostErrorMessage(cause, "Cannot read settings"));
        }
      })
      .finally(() => {
        if (ownerEpoch === ownerEpochRef.current && readEpoch === readEpochRef.current) setLoading(false);
      });
    return () => {
      if (!loadedRef.current) {
        readEpochRef.current += 1;
        setLoading(false);
      }
    };
  }, [preview, available, enabled, client, sessionId, invoke]);

  useEffect(() => () => {
    ownerEpochRef.current += 1;
    readEpochRef.current += 1;
    activeWriteRef.current = 0;
  }, []);

  const refresh = useCallback(async () => {
    if (preview || !available || !sessionId) return;
    const ownerEpoch = ownerEpochRef.current;
    const readEpoch = ++readEpochRef.current;
    const result = await invoke("preferences.features.get", { sessionId });
    if (ownerEpoch === ownerEpochRef.current && readEpoch === readEpochRef.current) {
      loadedRef.current = true;
      setRows(result.settings);
    }
  }, [preview, available, sessionId, invoke]);

  return useMemo(() => ({
    client,
    sessionId,
    preview,
    rows,
    setRows,
    loading,
    loadError,
    busy,
    setBusy,
    ownerEpochRef,
    activeWriteRef,
    writeTokenRef,
    demoGlobalsRef,
    refresh,
    invoke,
  }), [client, sessionId, preview, rows, loading, loadError, busy, refresh, invoke]);
}

export function FeatureSettingsProvider({
  client,
  context,
  active,
  children,
}: {
  client?: StudioClient | undefined;
  context?: NativePreferencesContext | undefined;
  active: boolean;
  children: ReactNode;
}) {
  const { preview } = usePreviewMode();
  const value = useFeatureSettingsOwner({ client, target: context, enabled: active, preview });
  return createElement(FeatureSettingsContext.Provider, { value }, children);
}

export function useFeatureSettings({ client, context, visible }: FeatureSettingsProps) {
  const { preview } = usePreviewMode();
  const shared = useContext(FeatureSettingsContext);
  const useShared = shared !== null
    && shared.client === client
    && shared.sessionId === context?.sessionId
    && shared.preview === preview;
  const local = useFeatureSettingsOwner({ client, target: context, enabled: !useShared && visible, preview });
  const { rows, setRows, busy, setBusy, loading, loadError, ownerEpochRef, activeWriteRef, writeTokenRef, demoGlobalsRef, invoke, refresh } = useShared ? shared : local;
  const [writeError, setWriteError] = useState("");
  const [notice, setNotice] = useState("");
  const supports = (kind: string) => preview || context?.capabilities?.capabilities.some(row => row.id === kind && row.grade !== "unavailable") === true;
  const enabled = preview || !!(client && context?.available && context.sessionId && supports("preferences.features.get"));
  const error = writeError || loadError;

  useEffect(() => {
    setWriteError("");
    setNotice("");
  }, [client, context?.sessionId, context?.available, preview, visible]);

  async function save(key: FeatureSettingKey, value: FeatureSettingValue, scope: "session" | "global") {
    if (activeWriteRef.current !== 0 || !enabled || !supports("preferences.features.set")) return;
    const ownerEpoch = ownerEpochRef.current;
    const token = ++writeTokenRef.current;
    activeWriteRef.current = token;
    setBusy(true);
    setWriteError("");
    setNotice("");
    try {
      const previous = rows.find(row => row.key === key);
      let result: FeatureSettingRow;
      if (preview) {
        const keepSessionOverride = scope === "global" && previous?.source === "runtime";
        result = {
          key,
          value: keepSessionOverride ? previous.value : value,
          source: scope === "session" ? "runtime" : keepSessionOverride ? "runtime" : "global",
          ...(previous?.editableValues ? { editableValues: { ...previous.editableValues, [scope]: value } } : {}),
        };
        if (scope === "global") {
          demoGlobalsRef.current[key] = {
            key,
            value,
            source: "global",
            ...(previous?.editableValues ? { editableValues: { ...previous.editableValues, global: value } } : {}),
          };
        }
      } else {
        result = await invoke("preferences.features.set", { sessionId: context!.sessionId!, key, value, scope });
      }
      if (ownerEpoch === ownerEpochRef.current) {
        setRows(current => current.map(row => row.key === key ? result : row));
        setNotice("saved");
      }
    } catch (cause) {
      if (ownerEpoch === ownerEpochRef.current) setWriteError(hostErrorMessage(cause, "Cannot save settings"));
    } finally {
      if (activeWriteRef.current === token) {
        activeWriteRef.current = 0;
        setBusy(false);
      }
    }
  }

  async function clear(key: FeatureSettingKey) {
    if (activeWriteRef.current !== 0 || !enabled || !supports("preferences.features.clearOverride")) return;
    const ownerEpoch = ownerEpochRef.current;
    const token = ++writeTokenRef.current;
    activeWriteRef.current = token;
    setBusy(true);
    setWriteError("");
    try {
      let result: FeatureSettingRow;
      if (preview) {
        const previous = rows.find(row => row.key === key);
        const base = demoGlobalsRef.current[key] ?? (await import("../preview/featureSettingsPreview")).PREVIEW_INHERITED_FEATURE_SETTINGS.find(row => row.key === key);
        const fallback = base ? structuredClone(base) : { key, value: null, source: "global" as const };
        result = {
          ...fallback,
          ...(previous?.editableValues ? { editableValues: { ...previous.editableValues, session: null } } : {}),
        };
      } else {
        result = await invoke("preferences.features.clearOverride", { sessionId: context!.sessionId!, key });
      }
      if (ownerEpoch === ownerEpochRef.current) setRows(current => current.map(row => row.key === key ? result : row));
    } catch (cause) {
      if (ownerEpoch === ownerEpochRef.current) setWriteError(hostErrorMessage(cause, "Cannot clear override"));
    } finally {
      if (activeWriteRef.current === token) {
        activeWriteRef.current = 0;
        setBusy(false);
      }
    }
  }

  return { rows, enabled, preview, supports, busy, loading, error, notice, save, clear, invoke, refresh };
}
