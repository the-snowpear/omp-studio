import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ModelAuthDeviceCode } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { NATIVE_LOGIN_WAIT_MS, type ModelAuthController } from "./useModelAuth";
import "./modelServices.css";

function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function DeviceCodeActions({ code, completePreview }: { code: ModelAuthDeviceCode; completePreview?: (() => void) | undefined }) {
  const { resolvedLanguage } = useI18n();
  const tr = (zh: string, en: string) => resolvedLanguage === "zh" ? zh : en;
  const [state, setState] = useState<"idle" | "copying" | "copied" | "copyFailed" | "openFailed">("idle");
  const link = useRef<HTMLAnchorElement>(null);
  const copy = async (open: boolean) => {
    setState("copying");
    try {
      if (!completePreview) await navigator.clipboard.writeText(code.userCode);
      setState("copied");
    } catch {
      setState("copyFailed");
      return;
    }
    // Closing the sign-in surface while the clipboard prompt is open detaches the link.
    if (!open || !link.current) return;
    try {
      if (globalThis.ompStudioChrome) await globalThis.ompStudioChrome.openUrl({ url: code.url });
      else link.current.click();
    } catch {
      setState("openFailed");
    }
  };
  const copyLabel = state === "copied" ? tr("已复制", "Copied") : tr("复制代码", "Copy code");
  return <>
    <span className="model-native-device-code">
      <code dir="ltr">{code.userCode}</code>
      <button type="button" className="icon-btn small" aria-label={copyLabel} data-tip={copyLabel}
        disabled={state === "copying"} onClick={() => void copy(false)}>
        <Icon name={state === "copied" ? "check" : "copy"} extra="sm" />
      </button>
    </span>
    {code.instructions && code.instructions !== `Enter code: ${code.userCode}` ? <small>{code.instructions}</small> : null}
    {state === "copyFailed" ? <small role="alert">{tr("复制失败，请选中上方代码手动复制。", "Couldn’t copy. Select the code above and copy it manually.")}</small> : null}
    {state === "openFailed" ? <small role="alert">{tr("代码已复制。请用下方链接打开登录页。", "Code copied. Use the link below to open the sign-in page.")}</small> : null}
    <span className="model-native-device-actions">
      {code.url ? <>
        <button type="button" className="btn small primary" disabled={state === "copying"} onClick={() => void copy(true)}>
          {tr("复制并打开登录页", "Copy and open sign-in page")}<Icon name="external" extra="sm" />
        </button>
        <a ref={link} href={code.url} target="_blank" rel="noopener noreferrer">{tr("仅打开登录页", "Open without copying")}</a>
      </> : completePreview ? <button type="button" className="btn small primary" onClick={completePreview}>
        {tr("完成登录", "Complete sign-in")}
      </button> : <small role="alert">{tr("登录链接不可用，请取消后重试。", "Sign-in link unavailable. Cancel and try again.")}</small>}
    </span>
  </>;
}

export function NativeModelSignInStatus({ auth, providerId }: { auth: ModelAuthController; providerId: string }) {
  const { resolvedLanguage } = useI18n();
  const tr = (zh: string, en: string) => resolvedLanguage === "zh" ? zh : en;
  const startedAt = auth.loginPending && auth.busyProvider === providerId ? auth.loginStartedAt : undefined;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return null;
  const left = NATIVE_LOGIN_WAIT_MS - (now - startedAt);
  const { deviceCode } = auth;
  return <div className="model-native-login">
    <span>
      <span className="model-native-login-heading">
        <b role="status">{auth.readFailed ? tr("无法读取设备码", "Couldn’t load device code")
          : deviceCode ? tr("设备码", "Device code") : tr("正在等待登录", "Waiting for sign-in")}</b>
        <small role="timer">{tr(`剩余 ${clock(left)}`, `${clock(left)} left`)}</small>
        <button type="button" className="btn small outline" onClick={() => void auth.cancel()}>{tr("取消登录", "Cancel sign-in")}</button>
      </span>
      {auth.readFailed ? <span className="model-native-device-actions">
        <small role="alert">{tr("请检查连接，然后重试。", "Check your connection and try again.")}</small>
        <button type="button" className="btn small outline" onClick={auth.retryDeviceCode}>{tr("重试", "Retry")}</button>
      </span> : deviceCode ? <DeviceCodeActions key={deviceCode.userCode + deviceCode.url} code={deviceCode} completePreview={auth.completePreviewLogin} />
        : <small>{tr("请完成登录提示。离开此页会取消登录。", "Follow the sign-in prompts. Leaving this page cancels sign-in.")}</small>}
    </span>
    <i className="model-native-login-bar" style={{ "--left": String(Math.max(0, Math.min(1, left / NATIVE_LOGIN_WAIT_MS))) } as CSSProperties} aria-hidden="true" />
  </div>;
}
