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

function deviceSignInUrl(raw: string): string {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

/** Native login/credential discovery only while the corresponding model surface is visible. */
export function useModelAuth(context: ModelServiceContext, preview: boolean, visible: boolean, loginSurface?: string) {
  const { client, sessionId, available } = context;
  const { resolvedLanguage } = useI18n();
  const [providers, setProviders] = useState<ModelAuthProvider[]>();
  const [busyProvider, setBusyProvider] = useState<string>();
  const [loginStartedAt, setLoginStartedAt] = useState<number>();
  const [deviceCodeAttempt, setDeviceCodeAttempt] = useState<{ providerId: string; attemptId: string }>();
  const [deviceCode, setDeviceCode] = useState<ModelAuthDeviceCode>();
  const [readFailed, setReadFailed] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const pending = useRef<string | undefined>(undefined);
  const loginPending = useRef<{ target: { providerId: string; attemptId?: string }; cancelling: boolean } | undefined>(undefined);
  const finishPreview = useRef<((completed: boolean) => void) | undefined>(undefined);
  const supported = preview || modelServiceAvailable(context, "models.auth.providers.read");
  const canLogin = preview || modelServiceAvailable(context, "models.auth.login");
  const canReadDeviceCode = modelServiceAvailable(context, "models.auth.deviceCode.read");
  const canEdit = preview || modelServiceAvailable(context, "models.auth.key.set");
  const canUnpause = preview || modelServiceAvailable(context, "models.auth.unpause");
  const resetLogin = useCallback(() => {
    setLoginStartedAt(undefined);
    setDeviceCodeAttempt(undefined);
    setDeviceCode(undefined);
    setReadFailed(false);
  }, []);
  const leaveLogin = useCallback(() => {
    const login = loginPending.current;
    if (!login) return;
    generation.current++;
    pending.current = undefined;
    loginPending.current = undefined;
    finishPreview.current?.(false);
    finishPreview.current = undefined;
    if (!preview && !login.cancelling && client && sessionId) {
      void client.command("models.auth.cancel", { sessionId, ...login.target }).catch(() => {});
    }
  }, [client, preview, sessionId]);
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
    setBusyProvider(undefined);
    resetLogin();
    setError("");
    if (visible) void reload();
    return () => {
      generation.current++;
      leaveLogin();
      pending.current = undefined;
    };
  }, [client, preview, sessionId, visible, available, reload, canLogin, canEdit, leaveLogin, resetLogin]);

  // The provider editor and roster share this hook. Leaving either ends only its login.
  const previousSurface = useRef(loginSurface);
  useEffect(() => {
    if (previousSurface.current === loginSurface) return;
    previousSurface.current = loginSurface;
    if (!loginPending.current) return;
    leaveLogin();
    setBusyProvider(undefined);
    resetLogin();
    setError("");
  }, [loginSurface, leaveLogin, resetLogin]);

  useEffect(() => {
    if (!deviceCodeAttempt || !client || !sessionId) return;
    const { providerId, attemptId } = deviceCodeAttempt;
    const login = loginPending.current;
    if (!login || login.target.attemptId !== attemptId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let delay = 500;
    const isCurrent = () => active && loginPending.current === login && !login.cancelling;
    const read = async () => {
      if (!isCurrent()) return;
      try {
        const { deviceCode: info } = await client.query("models.auth.deviceCode.read", { sessionId, providerId, attemptId });
        if (!isCurrent()) return;
        failures = 0;
        if (info) {
          const url = deviceSignInUrl(info.url);
          setDeviceCode(current => current?.userCode === info.userCode && current.url === url && current.instructions === info.instructions
            ? current : { ...info, url });
        } else {
          setDeviceCode(undefined);
        }
      } catch {
        if (!isCurrent()) return;
        if (++failures >= 3) {
          setDeviceCode(undefined);
          setReadFailed(true);
          return;
        }
      }
      // Some providers never issue a code. Keep later reads inexpensive, especially over SSH.
      if (isCurrent()) {
        timer = setTimeout(read, delay);
        delay = Math.min(delay * 2, 5000);
      }
    };
    void read();
    return () => { active = false; clearTimeout(timer); };
  }, [client, sessionId, deviceCodeAttempt]);

  const retryDeviceCode = () => {
    setReadFailed(false);
    setDeviceCodeAttempt(attempt => attempt && { ...attempt });
  };
  const cancel = async () => {
    if (preview) {
      finishPreview.current?.(false);
      finishPreview.current = undefined;
      return;
    }
    const login = loginPending.current;
    if (!login || login.cancelling || !sessionId || !client) return;
    login.cancelling = true;
    setDeviceCode(undefined);
    setReadFailed(false);
    try {
      const handle = await client.command("models.auth.cancel", { sessionId, ...login.target });
      const { cancelled } = await waitReceipt<{ cancelled: boolean }>(client, handle.requestId);
      if (loginPending.current !== login) return;
      if (cancelled) {
        loginPending.current = undefined;
        resetLogin();
      } else {
        login.cancelling = false;
        retryDeviceCode();
      }
    } catch (cause) {
      if (loginPending.current === login) {
        login.cancelling = false;
        retryDeviceCode();
        setError(hostErrorMessage(cause, resolvedLanguage === "zh" ? "无法取消登录" : "Could not cancel sign-in"));
      }
    }
  };
  const login = async (providerId: string): Promise<boolean> => {
    if (!visible || !canLogin || pending.current) return false;
    pending.current = providerId;
    setReadFailed(false);
    setBusyProvider(providerId); setLoginStartedAt(Date.now()); setError("");
    const epoch = generation.current;
    try {
      const attemptId = !preview && canReadDeviceCode ? crypto.randomUUID() : undefined;
      const target = { providerId, ...(attemptId ? { attemptId } : {}) };
      loginPending.current = { target, cancelling: false };
      if (preview) {
        const { PREVIEW_DEVICE_CODES } = await import("../preview/modelServicesPreview");
        if (epoch !== generation.current) return false;
        const code = PREVIEW_DEVICE_CODES[providerId];
        if (code) {
          const completed = new Promise<boolean>(resolve => { finishPreview.current = resolve; });
          setDeviceCode(code);
          if (!await completed || epoch !== generation.current) return false;
        }
        setProviders(rows => rows?.map(row => row.id === providerId ? { ...row, authenticated: true } : row));
        return true;
      }
      if (!client) return false;
      const handle = await client.command("models.auth.login", { sessionId: sessionId!, ...target });
      if (epoch !== generation.current) return false;
      if (attemptId && loginPending.current) setDeviceCodeAttempt({ providerId, attemptId });
      const result = await waitReceipt<ModelAuthLoginResult>(client, handle.requestId, LOGIN_RECEIPT_MS);
      if (epoch !== generation.current) return false;
      loginPending.current = undefined;
      resetLogin();
      await reload();
      return !result.cancelled && result.authenticated;
    } catch (cause) { if (epoch === generation.current) setError(hostErrorMessage(cause, resolvedLanguage === "zh" ? "原生登录失败" : "Native login failed")); return false; }
    finally {
      if (epoch === generation.current) {
        pending.current = undefined; loginPending.current = undefined; finishPreview.current = undefined;
        setBusyProvider(undefined);
        resetLogin();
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
    deviceCode, readFailed, retryDeviceCode, completePreviewLogin: preview ? () => finishPreview.current?.(true) : undefined,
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
  deviceCode?: ModelAuthDeviceCode | undefined;
  readFailed?: boolean;
  retryDeviceCode?(): void;
  completePreviewLogin?: (() => void) | undefined;
  error: string;
  reload(): Promise<void>;
  login(providerId: string): Promise<boolean>;
  cancel(): Promise<void>;
  key(providerId: string, apiKey: string | undefined, credentialId?: number): Promise<boolean>;
  unpause?(providerId: string): Promise<boolean>;
};
