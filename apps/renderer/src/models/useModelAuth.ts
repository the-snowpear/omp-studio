import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import type { ModelAuthDeviceCode, ModelAuthProvider, ModelAuthProvidersResult, ModelAuthLoginResult } from "@omp-studio/studio-protocol";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useI18n } from "../i18n";

export interface ModelServiceContext {
  client: StudioClient | null;
  sessionId?: string | undefined;
  available?: boolean | undefined;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}
export function modelServiceAvailable(context: ModelServiceContext, name: string): boolean {
  return !!context.sessionId && context.available === true && context.capabilities?.capabilities.some(row => row.id === name && row.grade !== "unavailable") === true;
}

/** The native sign-in waits at most 600 s; the receipt gets a little longer so the Runtime reports the timeout. */
export const NATIVE_LOGIN_WAIT_MS = 600_000;
const LOGIN_RECEIPT_MS = NATIVE_LOGIN_WAIT_MS + 15_000;
const DEVICE_CODE_POLL_MS = 500;

async function copyCode(code: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(code);
    return true;
  } catch {
    return false;
  }
}

function deviceSignInUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

type DeviceCodeView = { info: ModelAuthDeviceCode; copied: boolean };

/** Native login/credential discovery only while the corresponding model surface is visible. */
export function useModelAuth(context: ModelServiceContext, preview: boolean, visible: boolean) {
  const { client, sessionId, available } = context;
  const { resolvedLanguage } = useI18n();
  const [providers, setProviders] = useState<ModelAuthProvider[]>();
  const [busyProvider, setBusyProvider] = useState<string>();
  const [loginStartedAt, setLoginStartedAt] = useState<number>();
  const [deviceCodeAttempt, setDeviceCodeAttempt] = useState<{ providerId: string; attemptId: string }>();
  const [deviceCode, setDeviceCode] = useState<DeviceCodeView>();
  const [error, setError] = useState("");
  const generation = useRef(0);
  const pending = useRef<string | undefined>(undefined);
  const loginPending = useRef<{ providerId: string; suppressAutoOpen: boolean } | undefined>(undefined);
  const finishPreview = useRef<((completed: boolean) => void) | undefined>(undefined);
  const supported = preview || modelServiceAvailable(context, "models.auth.providers.read");
  const canLogin = preview || modelServiceAvailable(context, "models.auth.login");
  const canReadDeviceCode = modelServiceAvailable(context, "models.auth.deviceCode.read");
  const canEdit = preview || modelServiceAvailable(context, "models.auth.key.set");
  const canUnpause = preview || modelServiceAvailable(context, "models.auth.unpause");
  const reload = useCallback(async () => {
    if (!visible || !supported || preview || !sessionId || !client) return;
    const epoch = generation.current;
    try {
      const result = await client.query("models.auth.providers.read", { sessionId });
      if (epoch === generation.current) { setProviders(result.providers); setError(""); }
    } catch (cause) { if (epoch === generation.current) { setProviders(undefined); setError(hostErrorMessage(cause, "Native credential status unavailable")); } }
  }, [client, sessionId, visible, supported, preview]);
  useEffect(() => {
    generation.current++;
    setProviders(undefined);
    const current = generation.current;
    if (preview && visible) void import("../preview/modelServicesPreview").then(({ PREVIEW_MODEL_AUTH }) => {
      if (current === generation.current) setProviders(PREVIEW_MODEL_AUTH.map(row => ({ ...row, credentials: [...row.credentials] })));
    });
    setBusyProvider(undefined); setLoginStartedAt(undefined); setDeviceCodeAttempt(undefined); setDeviceCode(undefined); setError("");
    if (visible) void reload();
    return () => {
      generation.current++;
      const providerId = loginPending.current?.providerId;
      pending.current = undefined;
      loginPending.current = undefined;
      finishPreview.current?.(false);
      finishPreview.current = undefined;
      if (!preview && providerId && sessionId && client) void client.command("models.auth.cancel", { sessionId, providerId }).catch(() => {});
    };
  }, [client, preview, sessionId, visible, available, reload, canLogin, canEdit]);

  useEffect(() => {
    if (!deviceCodeAttempt || !client || !sessionId) return;
    const { providerId, attemptId } = deviceCodeAttempt;
    const login = loginPending.current;
    if (!login || login.providerId !== providerId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last: ModelAuthDeviceCode | undefined;
    const isCurrent = () => active && loginPending.current === login;
    const copyAndOpen = async (view: ModelAuthDeviceCode) => {
      const copied = await copyCode(view.userCode);
      if (!isCurrent() || last !== view) return;
      if (copied) setDeviceCode(current => current?.info === view ? { ...current, copied } : current);
      if (login.suppressAutoOpen || !view.url) return;
      const openUrl = globalThis.ompStudioChrome?.openUrl;
      if (openUrl) await openUrl({ url: view.url });
      else window.open(view.url, "_blank", "noopener,noreferrer");
    };
    const read = async () => {
      try {
        const { deviceCode: info } = await client.query("models.auth.deviceCode.read", { sessionId, providerId, attemptId });
        if (!isCurrent()) return;
        if (!info) {
          if (last) setDeviceCode(undefined);
          last = undefined;
          return;
        }
        const url = deviceSignInUrl(info.url);
        if (last?.userCode === info.userCode && last.url === url) return;
        const view = { ...info, url };
        last = view;
        setDeviceCode({ info: view, copied: false });
        if (!login.suppressAutoOpen) void copyAndOpen(view).catch(() => undefined);
      } catch {
        // A temporary read failure leaves the login receipt and cancel action available.
      } finally {
        if (isCurrent()) timer = setTimeout(() => { void read(); }, DEVICE_CODE_POLL_MS);
      }
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [client, sessionId, deviceCodeAttempt]);

  const copyDeviceCode = async () => {
    if (!deviceCode) return;
    const { info } = deviceCode;
    const copied = preview || await copyCode(info.userCode);
    setDeviceCode(current => current?.info === info ? { ...current, copied } : current);
  };
  const cancel = async () => {
    if (preview) {
      finishPreview.current?.(false);
      finishPreview.current = undefined;
      return;
    }
    const login = loginPending.current;
    if (!login || !sessionId || !client) return;
    login.suppressAutoOpen = true;
    try {
      const handle = await client.command("models.auth.cancel", { sessionId, providerId: login.providerId });
      const { cancelled } = await waitReceipt<{ cancelled: boolean }>(client, handle.requestId);
      if (cancelled && loginPending.current === login) {
        loginPending.current = undefined;
        setLoginStartedAt(undefined);
        setDeviceCodeAttempt(undefined);
        setDeviceCode(undefined);
      }
    } catch (cause) {
      if (loginPending.current === login) {
        setError(hostErrorMessage(cause, resolvedLanguage === "zh" ? "无法取消登录" : "Could not cancel sign-in"));
      }
    }
  };
  const login = async (providerId: string): Promise<boolean> => {
    if (!visible || !canLogin || pending.current) return false;
    pending.current = providerId;
    loginPending.current = { providerId, suppressAutoOpen: false };
    setBusyProvider(providerId); setLoginStartedAt(Date.now()); setError("");
    const epoch = generation.current;
    try {
      if (preview) {
        if (providerId === "kiro") {
          const completed = new Promise<boolean>(resolve => { finishPreview.current = resolve; });
          const { PREVIEW_KIRO_DEVICE_CODE } = await import("../preview/modelServicesPreview");
          if (epoch === generation.current && finishPreview.current) {
            setDeviceCode({ info: PREVIEW_KIRO_DEVICE_CODE, copied: false });
          }
          if (!await completed || epoch !== generation.current) return false;
        }
        setProviders(rows => rows?.map(row => row.id === providerId ? { ...row, authenticated: true } : row));
        return true;
      }
      if (!client) return false;
      const attemptId = canReadDeviceCode ? crypto.randomUUID() : undefined;
      const handle = await client.command("models.auth.login", { sessionId: sessionId!, providerId, ...(attemptId ? { attemptId } : {}) });
      if (attemptId && epoch === generation.current && loginPending.current) setDeviceCodeAttempt({ providerId, attemptId });
      const result = await waitReceipt<ModelAuthLoginResult>(client, handle.requestId, LOGIN_RECEIPT_MS);
      if (epoch !== generation.current) return false;
      loginPending.current = undefined;
      setDeviceCodeAttempt(undefined);
      setDeviceCode(undefined);
      await reload();
      return !result.cancelled && result.authenticated;
    } catch (cause) { if (epoch === generation.current) setError(hostErrorMessage(cause, "Native login failed")); return false; }
    finally {
      if (epoch === generation.current) {
        pending.current = undefined; loginPending.current = undefined; finishPreview.current = undefined;
        setBusyProvider(undefined); setLoginStartedAt(undefined); setDeviceCodeAttempt(undefined); setDeviceCode(undefined);
      }
    }
  };
  /** Only an explicit operator action accepts the pause warning; reads and logins never do. */
  const unpause = async (providerId: string): Promise<boolean> => {
    if (!visible || !canUnpause || pending.current) return false;
    pending.current = providerId; setBusyProvider(providerId); setError("");
    const epoch = generation.current;
    try {
      if (preview) {
        setProviders(rows => rows?.map(row => {
          if (row.id !== providerId) return row;
          const { paused: _paused, pauseReason: _reason, ...rest } = row;
          return rest;
        }));
        return true;
      }
      if (!client) return false;
      const handle = await client.command("models.auth.unpause", { sessionId: sessionId!, providerId, scope: "global", confirmed: true });
      const result = await waitReceipt<ModelAuthProvidersResult>(client, handle.requestId);
      if (epoch === generation.current) setProviders(result.providers);
      return epoch === generation.current;
    } catch (cause) { if (epoch === generation.current) setError(hostErrorMessage(cause, "Could not resume the provider")); return false; }
    finally { if (epoch === generation.current) { pending.current = undefined; setBusyProvider(undefined); } }
  };
  const key = async (providerId: string, apiKey: string | undefined, credentialId?: number): Promise<boolean> => {
    if (!visible || !canEdit || pending.current) return false;
    pending.current = providerId; setBusyProvider(providerId); setError("");
    const epoch = generation.current;
    try {
      if (preview) {
        setProviders(rows => rows?.map(row => {
          if (row.id !== providerId) return row;
          const credentials = apiKey === undefined ? row.credentials.filter(credential => credential.id !== credentialId) : [...row.credentials, { id: -Date.now(), label: "API key", type: "api_key" as const }];
          return { ...row, authenticated: credentials.length > 0, credentials };
        }));
        return true;
      }
      if (!client) return false;
      const handle = apiKey === undefined
        ? await client.command("models.auth.key.remove", { sessionId: sessionId!, providerId, credentialId: credentialId! })
        : await client.command("models.auth.key.set", { sessionId: sessionId!, providerId, apiKey });
      const result = await waitReceipt<ModelAuthProvidersResult>(client, handle.requestId);
      if (epoch === generation.current) setProviders(result.providers);
      return epoch === generation.current;
    } catch (cause) { if (epoch === generation.current) setError(hostErrorMessage(cause, "Credential update failed")); return false; }
    finally { if (epoch === generation.current) { pending.current = undefined; setBusyProvider(undefined); } }
  };
  return {
    providers, supported, canLogin, canEdit, canUnpause, busyProvider, loginPending: loginStartedAt !== undefined, loginStartedAt,
    deviceCode, copyDeviceCode, completePreviewLogin: preview ? () => finishPreview.current?.(true) : undefined,
    error, reload, login, cancel, key, unpause,
  };
}
export type ModelAuthController = {
  providers: ModelAuthProvider[] | undefined;
  supported: boolean;
  canLogin: boolean;
  canEdit: boolean;
  canUnpause?: boolean;
  busyProvider: string | undefined;
  loginPending?: boolean;
  loginStartedAt?: number | undefined;
  deviceCode?: DeviceCodeView | undefined;
  copyDeviceCode?(): Promise<void>;
  completePreviewLogin?: (() => void) | undefined;
  error: string;
  reload(): Promise<void>;
  login(providerId: string): Promise<boolean>;
  cancel(): Promise<void>;
  key(providerId: string, apiKey: string | undefined, credentialId?: number): Promise<boolean>;
  unpause?(providerId: string): Promise<boolean>;
};
