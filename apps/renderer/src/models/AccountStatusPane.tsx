import { readWorkbench } from "../workbenchRead";
import { WorkspaceSection } from "../workspaces/Workspace";
import { AppSelect } from "../AppSelect";
import { AccountBudgetTable } from "./AccountBudgetTable";
import { Icon } from "../icons";
import "./accounts.css";
import { useEffect, useMemo, useRef, useState } from "react";
import type {
  ClientBootstrap,
  StudioClient,
} from "@omp-studio/client-contract";
import type {
  AccountQuotaWindow,
  AccountResetOutcome,
  AccountResetPolicy,
  AccountStatusEntry,
  AccountStatusResult,
  SessionOAuthAccountsReadModel,
  WorkbenchResultMap,
} from "@omp-studio/studio-protocol";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewAccountStatus, PREVIEW_SESSION_OAUTH } from "../preview/accountsPreview";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";

type ResetTarget = { accountId: string; provider: string; credentialId: number; creditId: string };

function sourceLabel(account: AccountStatusEntry, zh: boolean) {
  if (account.source === "ambient") return zh ? "环境身份" : "Ambient identity";
  const labels = {
    oauth: "OAuth", api_key: zh ? "已保存的 API 密钥" : "Stored API key",
    login: zh ? "登录时保存的密钥" : "Login API key", config: zh ? "配置文件" : "Provider config",
    runtime: zh ? "运行时覆盖" : "Runtime override", env: zh ? "环境变量" : "Environment",
  };
  const source = account.origin ? labels[account.origin] : account.source === "oauth" ? "OAuth" : zh ? "API 密钥" : "API key";
  return account.envVar ? `${source} · ${account.envVar}` : source;
}

function resetMessage(outcome: AccountResetOutcome, zh: boolean) {
  if (outcome.state === "redeemed") return zh ? "已使用一张重置券。" : "One saved reset was redeemed.";
  if (outcome.state === "unknown") return zh ? "无法确认是否已扣券。请核对服务商余额，不要重复提交。" : "Spending is unconfirmed. Check the provider balance and do not resubmit.";
  const reasons: Record<string, string> = {
    offer_changed: zh ? "账户或券已变化。" : "The account or offer changed.",
    fenced: zh ? "此账户近期已有兑换请求。" : "Another redemption was recently attempted on this account.",
    already_redeemed: zh ? "这张券已兑换。" : "This credit was already redeemed.",
    nothing_to_reset: zh ? "当前没有可重置的用量。" : "There is no usage to reset.",
    credit_list_failed: zh ? "无法核对当前券余额。" : "The current balance could not be verified.",
  };
  return (zh ? "兑换未完成。" : "Redemption was not completed. ") + (reasons[outcome.code] ?? outcome.code);
}

export function AccountStatusPane({
  client,
  standalone = false,
  visible = true,
  available = true,
  capabilities,
  sessionId,
}: {
  client: StudioClient;
  sessionId?: string | undefined;
  standalone?: boolean;
  visible?: boolean;
  available?: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}) {
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const locale = zh ? "zh-CN" : "en-US";
  const previewStatus = useMemo(() => preview ? getPreviewAccountStatus(zh) : undefined, [preview, zh]);
  const previewAccounts = useMemo(() => previewStatus ? new Map(previewStatus.accounts.map(account => [account.id, account])) : null, [previewStatus]);
  const supports = (id: string) => preview || available && capabilities?.capabilities.some(row => row.id === id && row.grade !== "unavailable") === true;
  const [open, setOpen] = useState(standalone);
  const [status, setStatus] = useState<AccountStatusResult>();
  const canRedeem = preview || !!sessionId && supports("accounts.status.details") && supports("accounts.reset.redeem");
  const [resetTarget, setResetTarget] = useState<ResetTarget>();
  const [redemption, setRedemption] = useState<{ target: ResetTarget; outcome: AccountResetOutcome }>();
  const spending = useRef<ResetTarget | null>(null);
  const [signOutWarning, setSignOutWarning] = useState<{ account: string; detail?: string; demo?: boolean }>();
  const [logoutTarget, setLogoutTarget] = useState<{
    id: string;
    label: string;
  }>();
  const logoutLock = useRef(false);
  const policyLock = useRef(false);
  const [policyTarget, setPolicyTarget] = useState<AccountResetPolicy>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ cause?: unknown; operation: "unsupported" | "load" | "logout" | "policy" }>();
  const generation = useRef(0);
  const [oauth, setOauth] = useState<SessionOAuthAccountsReadModel>();
  const [streaming, setStreaming] = useState<boolean>();
  const [provider, setProvider] = useState<string>();
  const [pinError, setPinError] = useState<unknown>();
  const [pinBusy, setPinBusy] = useState(false);
  const pinLock = useRef(false);
  const pinEpoch = useRef(0);
  const oauthSupported = preview || !!sessionId && supports("session.accounts.oauth.list");
  useEffect(() => {
    pinEpoch.current++;
    pinLock.current = false;
    setOauth(preview ? PREVIEW_SESSION_OAUTH : undefined);
    setStreaming(undefined); setProvider(undefined); setPinError(undefined); setPinBusy(false);
    return () => { pinEpoch.current++; };
  }, [client, sessionId, preview]);
  useEffect(() => {
    if (preview || !oauthSupported || !visible || !open) return;
    let active = true;
    const current = pinEpoch.current;
    void (async () => {
      const result = await readWorkbench(client, "session.accounts.oauth.list", { sessionId: sessionId! }, capabilities);
      if (active && current === pinEpoch.current) setOauth(result);
    })().catch(cause => { if (active && current === pinEpoch.current) setPinError(cause); });
    const unsubscribe = client.subscribe?.({ scope: "runtime" }, event => {
      if (event.kind !== "snapshot" || event.snapshot.sessionId !== sessionId) return;
      setStreaming(event.snapshot.isStreaming);
      setProvider(event.snapshot.model?.provider);
    });
    return () => { active = false; unsubscribe?.(); };
  }, [client, sessionId, preview, oauthSupported, visible, open, provider]);
  async function pinAccount(account: AccountStatusResult["accounts"][number], unpin: boolean) {
    const operation = unpin ? "session.accounts.unpin" : "session.accounts.pin";
    if (pinLock.current || busy || (streaming ?? oauth?.streaming) || !oauth || !supports(operation)) return;
    pinLock.current = true; setPinBusy(true); setPinError(undefined);
    const current = ++pinEpoch.current;
    try {
      let next: SessionOAuthAccountsReadModel;
      if (preview) next = { ...oauth, accounts: oauth.accounts.map(row => ({ ...row, selection: !unpin && row.credentialId === account.credentialId ? "pinned" : row.selection === "pinned" ? "available" : row.selection })) };
      else {
        const accepted = unpin
          ? await client.command("session.accounts.unpin", { sessionId: sessionId!, provider: account.provider })
          : await client.command("session.accounts.pin", { sessionId: sessionId!, provider: account.provider, credentialId: account.credentialId! });
        next = (await waitReceipt<{ result: SessionOAuthAccountsReadModel }>(client, accepted.requestId)).result;
      }
      if (current === pinEpoch.current) setOauth(next);
    } catch (cause) { if (current === pinEpoch.current) setPinError(cause); }
    finally { if (current === pinEpoch.current) { pinLock.current = false; setPinBusy(false); } }
  }
  useEffect(() => {
    setStatus(undefined);
    setSignOutWarning(undefined);
    setBusy(false);
    setError(undefined);
    setLogoutTarget(undefined);
    setPolicyTarget(undefined);
    setResetTarget(undefined);
    setRedemption(undefined);
    spending.current = null;
    logoutLock.current = false;
    policyLock.current = false;
  }, [client, preview, sessionId]);
  const load = async (refresh: boolean) => {
    setResetTarget(undefined);
    if (!supports("accounts.status")) {
      setError({ operation: "unsupported" });
      return;
    }
    const epoch = ++generation.current;
    setBusy(true);
    setError(undefined);
    try {
      if (preview) {
        setStatus(current => current ?? previewStatus);
        return;
      }
      const status = await readWorkbench(client, supports("accounts.status.details") ? "accounts.status.details" : "accounts.status",
        { refresh }, capabilities, 45000);
      if (epoch === generation.current) setStatus(status);
    } catch (cause) {
      if (epoch === generation.current) setError({ cause, operation: "load" });
    } finally {
      if (epoch === generation.current) setBusy(false);
    }
  };
  useEffect(() => {
    if (visible && open && !spending.current) void load(false);
    return () => {
      generation.current++;
    };
  }, [client, preview, open, visible, available, capabilities, sessionId]);
  useEffect(() => () => { spending.current = null; }, [client, preview, sessionId]);
  async function redeem(target: ResetTarget) {
    if (spending.current || busy || !canRedeem || resetTarget !== target) return;
    spending.current = target;
    setBusy(true);
    setResetTarget(undefined);
    setRedemption(undefined);
    let outcome: AccountResetOutcome;
    try {
      if (preview) {
        setStatus(current => current && { ...current, accounts: current.accounts.map(row => row.id !== target.accountId ? row : {
          ...row, resets: { ...row.resets, availableCount: (row.resets.availableCount ?? 1) - 1, redeemableCount: 0,
            credits: row.resets.credits.filter(credit => credit.creditId !== target.creditId) },
        }) });
        outcome = { state: "redeemed", code: "reset" };
      } else {
        const { provider, credentialId, creditId } = target;
        const handle = await client.command("accounts.reset.redeem", { sessionId: sessionId!, provider, credentialId, creditId, confirmed: true });
        outcome = (await waitReceipt<{ result: AccountResetOutcome }>(client, handle.requestId, 60000)).result;
      }
    } catch {
      // Losing the receipt is not evidence that the provider did not charge. Never resubmit.
      outcome = { state: "unknown", code: "reset_unconfirmed" };
    }
    if (spending.current !== target) return;
    spending.current = null;
    setRedemption({ target, outcome });
    if (preview) setBusy(false);
    else await load(true);
  }
  const canLogout = preview || !!sessionId && supports("accounts.logout");
  const logout = async () => {
    if (!logoutTarget || logoutLock.current || busy || !canLogout) return;
    logoutLock.current = true;
    setBusy(true);
    setError(undefined);
    setSignOutWarning(undefined);
    const epoch = generation.current;
    try {
      if (preview) {
        setSignOutWarning({ account: logoutTarget.label, demo: true });
        setStatus((current) =>
          current
            ? {
                ...current,
                accounts: current.accounts.filter(
                  (row) => row.id !== logoutTarget.id,
                ),
              }
            : current,
        );
      }
      else {
        const handle = await client.command("accounts.logout", {
          sessionId: sessionId!,
          accountId: logoutTarget.id,
        });
        const result = await waitReceipt<WorkbenchResultMap["accounts.logout"]>(client, handle.requestId);
        if (epoch === generation.current && result.signOutError) {
          setSignOutWarning({ account: logoutTarget.label, detail: result.signOutError });
        }
      }
      if (epoch === generation.current) {
        setLogoutTarget(undefined);
        logoutLock.current = false;
        if (!preview) await load(false);
      }
    } catch (cause) {
      if (epoch === generation.current) setError({ cause, operation: "logout" });
    } finally {
      if (epoch === generation.current) {
        logoutLock.current = false;
        setBusy(false);
      }
    }
  };
  const windowLabel = (window: AccountResetPolicy["window"]) => ({ "5h": zh ? "5 小时" : "5 Hour", weekly: zh ? "每周" : "Weekly", fable: "Fable" }[window]);
  const canSetPolicy = preview || !!sessionId && supports("models.accounts.resetPolicy.set");
  const savePolicy = async (policy: AccountResetPolicy, mode: AccountResetPolicy["mode"]) => {
    if (busy || policyLock.current || !canSetPolicy) return;
    policyLock.current = true;
    setBusy(true); setError(undefined);
    const epoch = generation.current;
    try {
      let next: AccountResetPolicy;
      if (preview) next = { ...policy, mode, source: "global" };
      else {
        const accepted = await client.command("models.accounts.resetPolicy.set", { sessionId: sessionId!, key: policy.key, mode });
        next = await waitReceipt<AccountResetPolicy>(client, accepted.requestId);
      }
      if (epoch === generation.current) {
        setStatus(current => current ? { ...current, accounts: current.accounts.map(account => ({ ...account, ...(account.resetPolicies ? { resetPolicies: account.resetPolicies.map(row => row.key === next.key ? next : row) } : {}) })) } : current);
        setPolicyTarget(undefined);
      }
    } catch (cause) {
      if (epoch === generation.current) setError({ cause, operation: "policy" });
    } finally {
      if (epoch === generation.current) { setBusy(false); policyLock.current = false; }
    }
  };
  const statusLabel = (status: AccountQuotaWindow["status"]) => ({
    ok: zh ? "额度正常" : "Available",
    warning: zh ? "接近额度上限" : "Near quota limit",
    exhausted: zh ? "额度已用尽" : "Quota exhausted",
    unknown: zh ? "状态未知" : "Unknown",
  })[status];
  const scopeLabel = (key: string) => ({
    provider: zh ? "服务商" : "Provider",
    accountId: zh ? "账户" : "Account",
    projectId: zh ? "项目" : "Project",
    orgId: zh ? "组织" : "Organization",
    modelId: zh ? "模型" : "Model",
    tier: zh ? "档位" : "Tier",
    windowId: zh ? "周期" : "Window",
    sharedGroup: zh ? "共享组" : "Shared group",
    shared: zh ? "共享" : "Shared",
  } as Record<string, string>)[key] ?? key;
  const quotas = (limits: AccountQuotaWindow[]) => {
    const windows = limits.filter(limit => limit.amount?.unit !== "usd");
    return <div className="account-quotas">
      {windows.length ? <div className="account-quota-grid">{windows.map(limit => {
        const used = limit.usedFraction;
        const tone = limit.status === "exhausted" || (used ?? 0) >= 0.95 ? "danger" : limit.status === "warning" || (used ?? 0) >= 0.8 ? "warn" : "";
        const copilot = limit.id.startsWith("copilot:");
        const amount = limit.amount;
        const creditMeter = amount?.unit === "credits";
        const unit = amount ? {
          credits: zh ? "积分" : "credits", requests: zh ? "次" : "requests", kwh: "kWh", tokens: "tokens",
          bytes: zh ? "字节" : "bytes", minutes: zh ? "分钟" : "min", percent: "%", usd: "USD", unknown: "",
        }[amount.unit] : "";
        const over = (used ?? 0) > 1 || (amount?.remaining ?? 0) < 0;
        const providerLabels: Record<string, string> = {
          "neuralwatt:daily-free": zh ? "每日免费电量" : "Daily free energy",
          "neuralwatt:subscription": zh ? "订阅电量" : "Subscription energy",
          "fireworks-nexus:5h": zh ? "5 小时滚动窗口" : "Rolling 5-hour window",
          "fireworks-nexus:monthly": zh ? "月度额度" : "Monthly allowance",
          "copilot:premium": creditMeter ? (zh ? "AI 积分" : "AI Credits") : (zh ? "高级请求" : "Premium Requests"),
          "copilot:chat": creditMeter ? (zh ? "聊天 AI 积分" : "Chat AI Credits") : (zh ? "聊天请求" : "Chat Requests"),
          "copilot:completions": creditMeter ? (zh ? "补全 AI 积分" : "Completion AI Credits") : (zh ? "补全请求" : "Completions"),
        };
        const formatAmount = (value: number) => new Intl.NumberFormat(locale, { maximumFractionDigits: 9 }).format(value);
        const label = limit.id === "kiro:credits" ? (zh ? "月度计划额度" : "Monthly plan")
          : limit.id.startsWith("kiro:bonus") ? (zh ? "赠送额度" : "Bonus credits")
          : limit.id.startsWith("kiro:add-on") ? (zh ? "已购额度" : "Purchased credits")
          : limit.id === "kiro:overage" ? (zh ? "超额用量" : "Overage") : providerLabels[limit.id] ?? (copilot && limit.model ? (zh ? "模型" : "Model") : limit.label);
        return <div key={limit.id} className={`account-quota is-${limit.status}`}>
          <div className="account-quota-head">
            <span className="account-quota-label">{label}{limit.model ? <span className="muted"> · {limit.model}</span> : null}</span>
            <span className={`account-quota-value mono${over ? " is-overdrawn" : ""}`}>{used !== undefined ? `${(used * 100).toFixed(1)}%` : limit.status === "exhausted" ? (zh ? "已耗尽" : "Exhausted") : (zh ? "未知" : "Unknown")}</span>
          </div>
          {used === undefined ? <span className={`meter${limit.status === "exhausted" ? " danger" : " is-unknown"}`} aria-hidden>{limit.status === "exhausted" ? <i style={{ width: "100%" }} /> : null}</span>
            : <span className={`meter${tone ? ` ${tone}` : ""}`} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(Math.min(1, used) * 100)} aria-valuetext={`${(used * 100).toFixed(1)}%`}><i style={{ width: `${Math.min(1, used) * 100}%` }} /></span>}
          <span className="account-quota-status">
            <span className={`account-quota-dot is-${limit.status}`} aria-hidden />
            {over ? limit.id === "neuralwatt:subscription" && limit.status === "warning"
              ? (zh ? "超出订阅电量，按超额用量计费" : "Over subscription allowance · overage billed")
              : (zh ? "超出额度" : "Over quota") : statusLabel(limit.status)}
            {limit.resetsAt === undefined ? "" : ` · ${limit.resetLabel ?? (zh ? "恢复时间" : "Recovers")} ${new Date(limit.resetsAt).toLocaleString(locale)}`}
          </span>
          {amount?.used !== undefined && amount.unit !== "percent" && <span className="small muted">
            {zh ? "已用" : "Used"} {formatAmount(amount.used)}{amount.limit === undefined ? "" : ` / ${formatAmount(amount.limit)}`} {unit}
          </span>}
          {amount?.remaining !== undefined && (amount.unit !== "percent" || amount.remaining < 0) &&
            <span className={`small ${amount.remaining < 0 ? "is-overdrawn" : "muted"}`}>{zh ? "剩余" : "Remaining"} {formatAmount(amount.remaining)} {unit}</span>}
          {limit.scope ? <details className="account-quota-scope">
            <summary>{zh ? "额度作用域" : "Quota scope"}{limit.scope.shared ? (zh ? " · 共享额度" : " · Shared quota") : ""}{limit.scope.tier ? " · " + limit.scope.tier : ""}</summary>
            <dl>{Object.entries(limit.scope).filter(([key]) => key !== "shared").map(([key, value]) => <div key={key}><dt>{scopeLabel(key)}</dt><dd>{String(value)}</dd></div>)}</dl>
          </details> : null}
          {limit.notes?.map((note, index) => <p key={index} className="small muted">{note}</p>)}
        </div>;
      })}</div> : null}
      <AccountBudgetTable limits={limits} />
      {!limits.length ? <p className="small muted">{zh ? "尚无可归属到此账户的额度数据" : "No quota data attributed to this account"}</p> : null}
    </div>;
  };
  const policyModes: { value: AccountResetPolicy["mode"]; zh: string; en: string }[] = [
    { value: "unset", zh: "使用前询问", en: "Ask before spending" },
    { value: "no", zh: "不自动使用", en: "Never automatically spend" },
    { value: "yes", zh: "允许自动使用", en: "Allow automatic spending" },
  ];
  const resetsSummary = (account: AccountStatusResult["accounts"][number]) => account.resets.state === "available"
    ? zh ? `${account.resets.availableCount?.toLocaleString(locale) ?? "未知"} 张 · 可用 ${account.resets.redeemableCount?.toLocaleString(locale) ?? "未知"}` : `${account.resets.availableCount?.toLocaleString(locale) ?? "Unknown"} saved · ${account.resets.redeemableCount?.toLocaleString(locale) ?? "Unknown"} usable`
    : account.resets.state === "unfetched" ? zh ? "尚未读取" : "Not fetched" : zh ? "不可读取或此服务商不支持" : "Unavailable or unsupported";
  const errorFallback = error ? {
    unsupported: zh ? "此 Runtime 尚不支持账户状态。" : "This Runtime does not support account status.",
    load: zh ? "账户状态不可用" : "Account status unavailable",
    logout: zh ? "账户退出失败，请刷新后检查。" : "Sign-out failed. Refresh to check account status.",
    policy: zh ? "窗口策略保存失败" : "Window policy could not be saved",
  }[error.operation] : "";
  return (
    <WorkspaceSection
      className="runtime-credentials account-status"
      standalone={standalone}
      onOpenChange={setOpen}
      title={
        <>
          {zh ? "账户、额度与重置券" : "Accounts, quotas and saved resets"}
          {preview && marks ? (zh ? " · 演示" : " · Demo") : ""}
        </>
      }
    >
      {open ? (
        <>
          <div className="account-status-bar">
            <p className="small muted">
              {zh
                ? "刷新只读取额度和券状态，不消费重置券。"
                : "Refresh only reads quotas and resets; it never redeems them."}
              <span className="account-status-time">
                {status?.refreshedAt
                  ? `${zh ? "上次读取" : "Last fetched"} · ${new Date(status.refreshedAt).toLocaleString(locale)}`
                  : zh ? "点击刷新读取服务商状态" : "Refresh to read provider status"}
              </span>
            </p>
            <button className="btn small outline" disabled={busy} onClick={() => void load(true)}>
              <Icon name="refresh" extra="sm" />{busy ? "…" : zh ? "刷新额度" : "Refresh quotas"}
            </button>
          </div>
          {status?.currentSource && <p className="small account-policy-line">
            <strong>{zh ? "当前凭据来源" : "Current credential source"}</strong> · {status.currentSource.provider} · {previewStatus?.currentSource?.description ?? status.currentSource.description}
          </p>}
          <p className="small muted">{t("sessionAccountPin.description")}{(streaming ?? oauth?.streaming) ? <>{" "}{t("sessionAccountPin.streaming")}</> : null}</p>
          {!oauthSupported ? <p className="small muted">{t("sessionAccountPin.unavailable")}</p> : null}
          {pinError !== undefined ? <p className="account-status-alert" role="alert">{hostErrorMessage(pinError, t("sessionAccountPin.failed"))}</p> : null}
          {error ? <p className="account-status-alert" role="alert">{hostErrorMessage(error.cause, errorFallback)}</p> : null}
          {signOutWarning ? <div className="account-status-alert is-dismissible" role="alert">
            <div className="account-status-alert-body">
              <strong>{zh ? "本机凭据已移除，供应商未确认撤销授权" : "Local credentials removed. Provider revocation was not confirmed."}</strong>
              <p>{signOutWarning.account}</p>
              <p>{signOutWarning.demo ? (zh ? "服务商暂时无法撤销授权，请前往账户安全设置检查。" : "The provider could not revoke access. Review the account security settings.") : signOutWarning.detail}</p>
            </div>
            <button type="button" className="btn small outline" onClick={() => setSignOutWarning(undefined)}>{zh ? "知道了" : "Dismiss"}</button>
          </div> : null}
          {redemption && <div className={`account-status-alert is-dismissible ${redemption.outcome.state === "redeemed" ? "is-success" : "is-warn"}`} role={redemption.outcome.state === "redeemed" ? "status" : "alert"}>
            <div className="account-status-alert-body">
              <strong>{redemption.target.provider} · #{redemption.target.credentialId} · {redemption.target.creditId.slice(-8)}</strong>{" "}
              {resetMessage(redemption.outcome, zh)}
              {redemption.outcome.cleared?.length ? ` ${zh ? "已重置" : "Cleared"}: ${redemption.outcome.cleared.join(", ")}` : null}
              {busy && !preview ? (zh ? " 正在只读核对余额…" : " Checking the balance (read-only)…") : null}
            </div>
            <button type="button" className="btn small ghost" onClick={() => setRedemption(undefined)}>{zh ? "知道了" : "Dismiss"}</button>
          </div>}
          {status?.usageUnavailable ? (
            <p className="account-status-alert is-warn" role="status">
              {zh
                ? "额度读取失败，以下配置身份不代表账户可用性。"
                : "Quota lookup failed. Configured identities do not establish account health."}
            </p>
          ) : null}
          <div className="account-cards">
          {status?.accounts.map((account) => {
            const localized = previewAccounts?.get(account.id);
            const accountLabel = localized?.label ?? account.label;
            const route = oauth?.provider === account.provider ? oauth.accounts.find(row => row.credentialId === account.credentialId) : undefined;
            const selection = route?.selection ?? account.selection;
            const unpin = selection === "pinned";
            const operation = unpin ? "session.accounts.unpin" : "session.accounts.pin";
            const policyState = account.policy ? {
              eligible: zh ? "可用" : "Eligible",
              "inside-reserve": zh ? "处于保留额度内" : "Inside reserve",
              exhausted: zh ? "额度已用尽" : "Exhausted",
              unknown: zh ? "状态未知" : "Unknown",
            }[account.policy.state] : "";
            const canPin = !!route && (!provider || provider === account.provider) && supports(operation);
            return <section className={`account-status-row account-card${account.active ? " is-active" : ""}`} key={account.id} aria-label={`${account.provider} · ${accountLabel}`}>
              <div className="account-status-toolbar account-card-head">
                <span className="account-avatar" aria-hidden>{account.provider.slice(0, 1).toUpperCase()}</span>
                <b>{account.provider}</b>
                <span>{accountLabel}</span>
                {account.organization ? <span className="small muted">{account.organization}</span> : null}
                <span className="chip gray xs" data-tip={zh ? "凭据来源" : "Credential source"}>{sourceLabel(account, zh)}</span>
                {account.active ? <span className="chip blue xs">{zh ? "当前会话" : "Current session"}</span> : null}
                {account.subscriptionPlan && <span className="chip xs purple account-plan"><Icon name="diamond" extra="xs" />{account.subscriptionPlan}</span>}
                {account.activeCredential && <span className="chip xs green account-live" data-tip={zh ? "当前会话的请求由这个凭据发出" : "This session's requests use this credential"}><span className="dot green" aria-hidden />{zh ? "正在使用" : "In use"}</span>}
                {account.credentialId !== undefined && <span className="chip xs outline account-credential mono">#{account.credentialId}</span>}
                {selection === "pinned" || selection === "affinity" ? <span className={`chip xs ${selection === "pinned" ? "purple" : "gray"}`}>{selection === "pinned" ? (t("sessionAccountPin.explicit")) : (t("sessionAccountPin.affinity"))}</span> : null}
                {account.source === "oauth" && account.credentialId !== undefined ? <button type="button" className="btn small outline" disabled={busy || pinBusy || (streaming ?? oauth?.streaming) === true || !canPin} data-tip={(streaming ?? oauth?.streaming) ? (t("sessionAccountPin.disabledStreaming")) : !canPin ? (t("sessionAccountPin.disabledProvider")) : (t("sessionAccountPin.tip"))} onClick={() => void pinAccount(account, unpin)}>{unpin ? (t("sessionAccountPin.unpin")) : (t("sessionAccountPin.pin"))}</button> : null}
                {account.source === "oauth" ? (
                  <button className="btn small ghost danger account-signout" disabled={busy || !canLogout} onClick={() => setLogoutTarget({ id: account.id, label: accountLabel })}>
                    {zh ? "退出登录" : "Sign out"}
                  </button>
                ) : null}
              </div>
              {account.fastEligibility ? <p className="account-policy-line account-fast-line small muted" data-tip={account.fastEligibility.model}><span>{zh ? "加速资格" : "Fast eligibility"}</span><span className={`chip xs ${account.fastEligibility.state === "eligible" ? "green" : account.fastEligibility.state === "unavailable" ? "amber" : "gray"}`}>{account.fastEligibility.state === "eligible" ? (zh ? "原生目录确认支持" : "Supported by native discovery") : account.fastEligibility.state === "unavailable" ? (zh ? "当前凭据不支持" : "Unavailable for this credential") : (zh ? "尚未报告" : "Not reported")}</span></p> : null}
              {account.policy ? <p className="account-policy-line small muted">
                {zh ? "优先级" : "Priority"} {account.policy.priority.toLocaleString(locale)} · {zh ? "保留" : "Reserve"} {account.policy.reservePct.toLocaleString(locale)}% ({account.policy.reserveSource === "global" ? (zh ? "全局" : "global") : (zh ? "账户覆盖" : "override")}) · {policyState}
                {account.policy.remainingPct === undefined ? "" : zh ? ` · 剩余 ${account.policy.remainingPct.toLocaleString(locale)}%` : ` · ${account.policy.remainingPct.toLocaleString(locale)}% left`}
              </p> : null}
              {account.equivalentListPriceUsd !== undefined ? <p className="muted small">{zh ? "等效目录价格" : "Equivalent list price"} · USD {account.equivalentListPriceUsd.toFixed(2)}</p> : null}
              {account.googleSearchGrounding ? <span className="chip xs">Google Search · {zh ? "搜索接地" : "Grounding"}</span> : null}
              {account.reportedAt !== undefined && <p className="account-policy-line small muted">
                {zh ? "额度报告时间" : "Quota reported"} · {new Date(account.reportedAt).toLocaleString(locale)}
                {status.refreshedAt && account.reportedAt < status.refreshedAt - 30_000 ? (zh ? " · 保留的上次报告，非实时余额" : " · Retained report, not a live balance") : null}
              </p>}
              {(localized?.notes ?? account.notes)?.map((note, index) => <p className="small muted account-quota-note" key={index}>{note}</p>)}
              {quotas(localized?.limits ?? account.limits)}
              {account.resetPolicies?.length || account.source === "oauth" ? <div className="account-resets-block">
                <div className="account-resets-head">
                  <h4>{zh ? "重置券" : "Saved resets"}</h4>
                  {account.source === "oauth" ? <span className={`chip xs ${account.resets.state === "available" ? "purple" : "gray"}`}>{resetsSummary(account)}</span> : null}
                </div>
                {account.resetPolicies?.length ? <div className="account-window-policies">
                  {account.resetPolicies.map(policy => <div className="account-reset-window" key={policy.key}>
                    <span className="account-reset-label"><b>{windowLabel(policy.window)}</b><span className="tiny muted" data-tip={policy.key}>{zh ? "自动使用" : "Auto-spend"} · {policy.source}</span></span>
                    <AppSelect className="select" aria-label={`${account.provider} ${windowLabel(policy.window)} ${zh ? "重置策略" : "reset policy"}`} value={policy.mode} disabled={busy || !canSetPolicy} onChange={event => {
                      const mode = event.target.value as AccountResetPolicy["mode"];
                      if (mode === "yes") setPolicyTarget(policy); else void savePolicy(policy, mode);
                    }}>
                      {policyModes.map(mode => <option key={mode.value} value={mode.value}>{zh ? mode.zh : mode.en}</option>)}
                    </AppSelect>
                  </div>)}
                </div> : null}
                {account.resets.retryAt && <p className="account-status-alert is-warn" role="status">
                  {zh ? "服务商限制读取，已保留上次余额。可再次刷新时间" : "Provider rate limit. The last balance was retained. Refresh after"} · {new Date(account.resets.retryAt).toLocaleString(locale)}
                </p>}
                {account.resets.pending && <p className="account-status-alert is-warn" role="status">{zh ? "余额变化尚未核实，已暂停再次兑换。刷新只会读取状态。" : "Balance change not verified. Further spending is paused. Refresh only reads status."}</p>}
                {account.resets.reason && <p className="small muted account-quota-note">{zh ? "服务商说明" : "Provider reason"} · {account.resets.reason}</p>}
                {account.resets.cooldownUntil && <p className="small muted account-quota-note">{zh ? "冷却至" : "Cooldown until"} · {new Date(account.resets.cooldownUntil).toLocaleString(locale)}</p>}
                {account.resets.credits.length > 0 && !canRedeem && <p className="small muted account-quota-note">{zh ? "当前连接不支持指定重置券兑换，仅可查看。" : "This connection does not support exact redemption. Saved resets are read-only."}</p>}
                {account.resets.credits.length ? <ul className="account-credits">{account.resets.credits.map((credit, index) => {
                  const title = (localized?.resets.credits[index]?.title ?? credit.title) || (zh ? "重置券" : "Saved reset");
                  const id = credit.creditId;
                  const eligible = canRedeem && account.source === "oauth" && !!id && account.credentialId !== undefined &&
                    credit.redeemable === true && !account.resets.pending && !account.resets.retryAt && !status.refreshing;
                  const confirming = eligible && resetTarget?.creditId === id && resetTarget.accountId === account.id &&
                    resetTarget.provider === account.provider && resetTarget.credentialId === account.credentialId;
                  const details = [credit.requiresLimit ? (zh ? "需额度耗尽" : "Requires an exhausted quota") : "",
                    credit.clears.length ? `${zh ? "覆盖" : "Covers"}: ${credit.clears.join(", ")}` : "",
                    credit.blocking?.length ? `${zh ? "阻塞" : "Blocked by"}: ${credit.blocking.join(", ")}` : "",
                    credit.expiresAt ? `${zh ? "到期" : "Expires"} ${Number.isFinite(Date.parse(credit.expiresAt)) ? new Date(credit.expiresAt).toLocaleString(locale) : credit.expiresAt}` : "",
                  ].filter(Boolean).join(" · ");
                  return <li key={index}>
                    <span className="account-credit-title">{title}{credit.remainingCount !== undefined && <span className="mono"> × {credit.remainingCount.toLocaleString(locale)}</span>}</span>
                    {id && <span className="mono muted">#{id.slice(-8)}</span>}
                    <span className={`chip xs ${credit.redeemable ?? credit.usable ? "green" : "gray"}`}>{credit.redeemable ?? credit.usable ? (zh ? "可用" : "Usable") : credit.status ?? (zh ? "暂不可用" : "Not usable")}</span>
                    {credit.next && <span className="chip xs purple">{zh ? "服务商指定" : "Provider selected"}</span>}
                    <span className="tiny muted">{details}</span>
                    {canRedeem && !confirming && <button type="button" className="btn small outline account-credit-action" disabled={busy || !eligible || pinBusy}
                      onClick={() => setResetTarget({ accountId: account.id, provider: account.provider, credentialId: account.credentialId!, creditId: id! })}>
                      {zh ? "使用此券" : "Use this reset"}
                    </button>}
                    {confirming && <div className="account-credit-confirm" role="dialog" aria-label={zh ? "确认使用重置券" : "Confirm saved reset"} onKeyDown={event => { if (event.key === "Escape") setResetTarget(undefined); }}>
                      <strong>{account.provider} · {accountLabel} {account.organization} · {zh ? "凭据" : "Credential"} #{account.credentialId}</strong>
                      <p>{title} · #{id.slice(-8)} · {credit.clears.length ? credit.clears.join(", ") : (zh ? "服务商未报告覆盖窗口" : "Coverage not reported")}</p>
                      <p>{zh ? "立即消耗此账户的一张指定重置券，无法撤销。不会更改自动使用策略。" : "Spend one of these resets on this account now. This cannot be undone and does not change auto-spend policy."}</p>
                      <div className="account-credit-actions">
                        <button type="button" className="btn small outline" autoFocus onClick={() => setResetTarget(undefined)}>{zh ? "取消" : "Cancel"}</button>
                        <button type="button" className="btn small danger" disabled={busy} onClick={() => void redeem(resetTarget)}>{zh ? "确认消耗一张" : "Spend one reset"}</button>
                      </div>
                    </div>}
                  </li>;
                })}</ul> : null}
                {account.resetPolicies?.length ? <details className="account-policy-help">
                  <summary><Icon name="info" extra="sm" />{zh ? "自动使用规则" : "How auto-spend is decided"}</summary>
                  <p>{zh ? "原生按真正阻塞或将到期券的 governing window 判断，同一服务商的账户共享该策略。未知 Codex 窗口须同时遵循 5 小时和每周授权；Fable 单独授权，旧单项 autoRedeem 不授予 Fable。" : "Native policy follows the governing window of the block or expiring credit and applies across accounts on the same provider. An unknown Codex window needs both 5h and weekly consent. Fable has separate consent; legacy autoRedeem does not grant it."}</p>
                  {!canSetPolicy ? <p>{zh ? "此 Runtime 未提供窗口策略写入能力。" : "This Runtime cannot update saved-reset window policies."}</p> : null}
                </details> : null}
              </div> : null}
            </section>;
          })}
          {status?.unassigned.map((report, index) => (
            <section className="account-status-row account-card is-unassigned" key={index}>
              <div className="account-status-toolbar account-card-head">
                <span className="account-avatar" aria-hidden>?</span>
                <b>{report.provider}</b>
                <span className="small muted">{zh ? "未归属到账户的额度报告" : "Quota report without an account match"}</span>
                {report.subscriptionPlan && <span className="chip xs purple">{report.subscriptionPlan}</span>}
                <span className="small muted">{new Date(report.reportedAt).toLocaleString(locale)}</span>
              </div>
              {report.notes?.map((note, i) => <p key={i} className="small muted account-quota-note">{note}</p>)}
              {quotas(report.limits)}
            </section>
          ))}
          </div>
          {status && !status.accounts.length && !status.unassigned.length ? (
            <p className="small muted">
              {zh ? "没有账户状态记录" : "No account status records"}
            </p>
          ) : null}
          {policyTarget ? <div className="session-options-confirm" role="dialog" aria-label={zh ? "确认自动使用重置券" : "Confirm automatic reset spending"}>
            <strong>{windowLabel(policyTarget.window)} · {policyTarget.key}</strong>
            <p>{zh ? "允许原生在此窗口符合资格时自动消耗重置券。这是该服务商的全局窗口策略，不代表立即兑换，也不会授权其他窗口。" : "Allow native automatic spending when this window is eligible. This is a provider-wide policy, not an immediate redemption or consent for another window."}</p>
            <button className="btn danger" disabled={busy} onClick={() => void savePolicy(policyTarget, "yes")}>{zh ? "允许此窗口" : "Allow this window"}</button>
            <button className="btn outline" disabled={busy} onClick={() => setPolicyTarget(undefined)}>{zh ? "取消" : "Cancel"}</button>
          </div> : null}
          {logoutTarget ? (
            <div
              className="session-options-confirm"
              role="dialog"
              aria-label={zh ? "确认退出账户" : "Confirm account sign-out"}
            >
              <strong>{logoutTarget.label}</strong>
              <p>
                {zh
                  ? "移除此账户的原生登录凭据，会影响使用同一凭据的其他 OMP 会话。其他账户和 API 密钥保留。"
                  : "Remove the native login credential for this account. Other OMP sessions using it are affected; other accounts and API keys remain."}
              </p>
              <button
                className="btn danger"
                disabled={busy}
                onClick={() => void logout()}
              >
                {zh ? "确认退出" : "Sign out"}
              </button>
              <button
                className="btn outline"
                disabled={busy}
                onClick={() => setLogoutTarget(undefined)}
              >
                {zh ? "取消" : "Cancel"}
              </button>
            </div>
          ) : null}
          {status?.truncated ? (
            <p className="small muted">
              {zh
                ? "记录过多，仅显示有界摘要。"
                : "This bounded summary omits additional records."}
            </p>
          ) : null}
        </>
      ) : null}
    </WorkspaceSection>
  );
}
