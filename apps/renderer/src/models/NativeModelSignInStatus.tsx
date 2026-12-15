import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n";
import { NATIVE_LOGIN_WAIT_MS, type ModelAuthController } from "./useModelAuth";
import "./modelServices.css";

function clock(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function NativeModelSignInStatus({ auth, providerId }: { auth: ModelAuthController; providerId: string }) {
  const { resolvedLanguage } = useI18n();
  const tr = (zh: string, en: string) => resolvedLanguage === "zh" ? zh : en;
  const startedAt = auth.loginPending && auth.busyProvider === providerId ? auth.loginStartedAt : undefined;
  const [now, setNow] = useState(() => Date.now());
  // The countdown mirrors the Runtime wait. The login receipt decides the outcome.
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return null;
  const left = NATIVE_LOGIN_WAIT_MS - (now - startedAt);
  const { deviceCode } = auth;
  return <div className="model-native-login" role="status">
    <span className="spinner" aria-hidden="true" />
    <span>
      <b>{tr("等待在浏览器中完成登录", "Waiting for sign-in in your browser")}</b>
      <small>{tr(`Runtime 最多等待 10 分钟，剩余 ${clock(left)}。关闭本页或取消会同时结束后台登录。`, `${clock(left)} left out of 10 minutes. Closing this page or cancelling ends the background sign-in too.`)}</small>
      {deviceCode ? <>
        <span className="model-native-device-code">
          <span>{tr("设备代码", "Device code")} <code>{deviceCode.info.userCode}</code></span>
          <button type="button" className="btn small outline" onClick={() => void auth.copyDeviceCode?.()}>
            {deviceCode.copied ? tr("已复制", "Copied") : tr("复制代码", "Copy code")}
          </button>
          {deviceCode.info.url ? <a className="btn small outline" href={deviceCode.info.url} target="_blank" rel="noopener noreferrer">
            {tr("打开登录页面", "Open sign-in page")}
          </a> : auth.completePreviewLogin ? <button type="button" className="btn small outline" onClick={auth.completePreviewLogin}>
            {tr("完成登录", "Complete sign-in")}
          </button> : null}
        </span>
        {deviceCode.info.instructions && deviceCode.info.instructions !== `Enter code: ${deviceCode.info.userCode}`
          ? <small>{deviceCode.info.instructions}</small> : null}
      </> : null}
    </span>
    <i className="model-native-login-bar" style={{ "--left": String(Math.max(0, Math.min(1, left / NATIVE_LOGIN_WAIT_MS))) } as CSSProperties} aria-hidden="true" />
    <button type="button" className="btn small outline" onClick={() => void auth.cancel()}>{tr("取消登录", "Cancel sign-in")}</button>
  </div>;
}
