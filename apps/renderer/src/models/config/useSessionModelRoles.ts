import { useCallback, useEffect, useMemo } from "react";
import type { ModelConfigReadModel, ModelRoleStorage } from "@omp-studio/client-contract";
import type { ModelPresetRow, SessionModelRoleOperation, SessionModelRoleState } from "@omp-studio/studio-protocol";
import { useOwnerRef, useOwnerState } from "../../conversationWorkspace/SessionSurface";
import { hostErrorMessage, waitReceipt } from "../../hostError";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import { readWorkbench } from "../../workbenchRead";
import type { SessionOptionsProps } from "../SessionOptionsPane";
import { modelServiceAvailable } from "../useModelAuth";
import { projectSessionRoles, type SelectorModel } from "../modelSelector";
import { roleSelector } from "./drafts";

type Edits = SessionModelRoleState["overrides"];
type Mutation = Exclude<SessionModelRoleOperation, { kind: "session.modelRoles.get" }>;

/** Never put transcript assignments in models.get, its YAML editor, or the shared catalog. */
export function useSessionModelRoles(context: SessionOptionsProps, owner: object, config: ModelConfigReadModel | null, models: readonly SelectorModel[]) {
  const { client, sessionId, capabilities } = context;
  const { preview } = usePreviewMode();
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const supports = (kind: SessionModelRoleOperation["kind"]) => preview || modelServiceAvailable(context, kind);
  const readable = supports("session.modelRoles.get");
  const scope = useMemo(() => ({ owner, readable }), [owner, readable]);
  const epoch = useOwnerRef(scope, 0);
  const [state, setState] = useOwnerState<SessionModelRoleState>(scope);
  const [error, setError] = useOwnerState<unknown>(scope);
  const [demo, setDemo] = useOwnerState<{ preset?: ModelPresetRow; overrides: Edits }>(scope, { overrides: {} });
  const [saving, setSaving] = useOwnerState(scope, false);
  const refresh = useCallback(() => {
    if (preview || !readable || !sessionId) return;
    const request = ++epoch.current;
    setError(undefined);
    setState(undefined);
    void readWorkbench(client, "session.modelRoles.get", { sessionId }, capabilities).then(value => {
      if (request === epoch.current) setState(value);
    }, cause => { if (request === epoch.current) setError(cause); });
  }, [client, sessionId, capabilities, readable, preview, epoch, setError, setState]);
  useEffect(() => {
    refresh();
    return () => { epoch.current++; };
  }, [refresh]);

  const storage = state?.storage ?? config?.modelRoleStorage ?? "global";
  const overrides = preview ? demo.overrides : state?.overrides;
  const preset = preview ? demo.preset?.name : state?.preset;
  const sessionOnly = preview ? storage === "session" || !!preset || Object.keys(demo.overrides).length > 0
    : (state?.target ?? storage) === "session";
  const canSwitch = readable && supports("session.modelRoleStorage.set") && supports("session.modelRoles.set");
  const canRestore = supports("session.modelRoles.restore");
  const pinned = state && state.storageSource !== "default" && state.storageSource !== "global";
  const loading = !preview && readable && !state && !error;
  const unavailable = zh ? "请连接支持会话角色的 Runtime。" : "Connect a Runtime that supports session roles.";
  const blocked = !config || loading ? t("common.loading")
    : error ? hostErrorMessage(error, zh ? "无法读取会话角色" : "Could not load session roles")
    : sessionOnly && (!readable || !supports("session.modelRoles.set")) ? unavailable : undefined;
  const disabled = saving || !!blocked;

  const roles = useMemo(() => {
    const base = config?.roles ?? [];
    if (!sessionOnly || (!preview && !state)) return base;
    const selectors: Edits = preview
      ? { ...Object.fromEntries(base.map(row => [row.id, roleSelector(row)])), ...demo.preset?.roles, ...demo.overrides }
      : state!.roles;
    return projectSessionRoles(base, selectors, overrides ?? {}, models);
  }, [config, sessionOnly, preview, state, demo, overrides, models]);

  async function change(operation: Mutation) {
    if (disabled || !supports(operation.kind)) throw new Error(blocked ?? unavailable);
    const request = ++epoch.current;
    setSaving(true);
    try {
      const { kind, ...input } = operation;
      const handle = await client.command(kind, input);
      const { result } = await waitReceipt<{ result: SessionModelRoleState }>(client, handle.requestId);
      if (request === epoch.current) setState(result);
    } finally {
      setSaving(false);
    }
  }

  return {
    roles, storage, sessionOnly, preset, overrides, canSwitch, canRestore, blocked, disabled, unavailable, refresh,
    pinnedReason: pinned ? (zh ? "项目或启动设置指定了角色存储位置。" : "Project or launch settings control role storage.") : undefined,
    retry: !!error,
    async setStorage(storage: ModelRoleStorage) {
      await change({ kind: "session.modelRoleStorage.set", sessionId: sessionId!, storage });
    },
    async assign(roles: Edits) {
      if (preview) setDemo(old => ({ ...old, overrides: { ...old.overrides, ...roles } }));
      else await change({ kind: "session.modelRoles.set", sessionId: sessionId!, roles });
    },
    async restore(roleId: string) {
      if (preview) setDemo(old => {
        const { [roleId]: _removed, ...overrides } = old.overrides;
        return { ...old, overrides };
      });
      else await change({ kind: "session.modelRoles.restore", sessionId: sessionId!, roleId });
    },
    presetChanged(row?: ModelPresetRow) {
      if (preview) setDemo({ ...(row && { preset: row }), overrides: {} });
      else refresh();
    },
  };
}
