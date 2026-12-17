import { useId, useState, type FormEvent } from "react";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { useGatewayMenu } from "./ModelGateway";
import { SshField, SshSegmented } from "./sshParts";
import type { RemoteConnectionProfile, RemoteNetworkMode } from "../../../desktop/src/remote/shared";

export interface SshConnectionDraftInput {
  readonly id?: string;
  readonly name: string;
  readonly host: string;
  readonly authMode: "agent" | "password";
  readonly networkMode: RemoteNetworkMode;
  readonly installRoot?: string;
  readonly localProxyUrl?: string;
  readonly user?: string;
  readonly port?: number;
}

export interface SshConnectionFormProps {
  readonly initial?: RemoteConnectionProfile | undefined;
  readonly busy?: boolean;
  readonly error?: string | undefined;
  readonly previewNote?: boolean;
  readonly submitLabel: string;
  readonly busyLabel?: string;
  readonly cancelLabel?: string;
  readonly onSubmit: (input: SshConnectionDraftInput) => void;
  readonly onCancel: () => void;
  readonly inline?: boolean;
}

export function SshConnectionForm({
  initial,
  busy = false,
  error,
  previewNote = false,
  submitLabel,
  busyLabel,
  cancelLabel,
  onSubmit,
  onCancel,
  inline = false,
}: SshConnectionFormProps) {
  const { resolvedLanguage, t } = useI18n();
  const gateway = useGatewayMenu();
  const zh = resolvedLanguage === "zh";
  const fieldId = useId();
  const [name, setName] = useState(initial?.name ?? "");
  const [host, setHost] = useState(initial?.host ?? "");
  const [user, setUser] = useState(initial?.user ?? "");
  const [authMode, setAuthMode] = useState<"agent" | "password">(initial?.authMode ?? "agent");
  const [port, setPort] = useState(initial?.port ? String(initial.port) : "");
  const [networkMode, setNetworkMode] = useState<RemoteNetworkMode>(initial?.networkMode ?? "remote-first");
  const [installRoot, setInstallRoot] = useState(initial?.installRoot ?? "");
  const [localProxyUrl, setLocalProxyUrl] = useState(initial?.localProxyUrl ?? "");
  const [advanced, setAdvanced] = useState(Boolean(
    initial && ((initial.networkMode ?? "remote-first") !== "remote-first" || initial.installRoot || initial.localProxyUrl),
  ));

  const networkLabels: Record<RemoteNetworkMode, string> = {
    "remote-first": zh ? "远端优先" : "Remote first",
    "remote-only": zh ? "仅远端" : "Remote only",
    "local-only": zh ? "仅本机" : "Via this computer",
  };
  const advancedSummary = [
    networkLabels[networkMode],
    installRoot.trim() ? (zh ? "自定义目录" : "Custom directory") : "",
    localProxyUrl.trim() ? (zh ? "上游代理" : "Upstream proxy") : "",
  ].filter(Boolean).join(" · ");

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmedHost = host.trim();
    if (!trimmedHost) return;
    onSubmit({
      ...(initial?.id ? { id: initial.id } : {}),
      name: name.trim() || trimmedHost,
      host: trimmedHost,
      authMode,
      networkMode,
      ...(installRoot.trim() ? { installRoot: installRoot.trim() } : {}),
      ...(localProxyUrl.trim() ? { localProxyUrl: localProxyUrl.trim() } : {}),
      ...(user.trim() ? { user: user.trim() } : {}),
      ...(port ? { port: Number(port) } : {}),
    });
  };

  return (
    <form className={inline ? "ssh-inline-form" : undefined} onSubmit={handleSubmit}>
      <div className={inline ? "ssh-inline-form-body" : "ssh-dialog-body"}>
        <div className="ssh-row is-host">
          <SshField label={zh ? "主机" : "Host"} htmlFor={`${fieldId}-host`}>
            <input
              id={`${fieldId}-host`}
              className="ssh-input is-mono"
              autoFocus
              data-autofocus
              required
              value={host}
              onChange={(event) => setHost(event.target.value)}
              placeholder={zh ? "user@host、IP 或配置别名" : "user@host, IP or config alias"}
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
            />
          </SshField>
          <SshField label={zh ? "端口" : "Port"} htmlFor={`${fieldId}-port`}>
            <input
              id={`${fieldId}-port`}
              className="ssh-input is-mono"
              type="number"
              min="1"
              max="65535"
              value={port}
              onChange={(event) => setPort(event.target.value)}
              placeholder="22"
              disabled={busy}
            />
          </SshField>
        </div>
        <div className="ssh-row">
          <SshField label={zh ? "用户名" : "Username"} optional={authMode === "agent" ? (zh ? "可选" : "Optional") : undefined} htmlFor={`${fieldId}-user`}>
            <input
              id={`${fieldId}-user`}
              className="ssh-input"
              value={user}
              onChange={(event) => setUser(event.target.value)}
              required={authMode === "password"}
              placeholder={authMode === "agent" ? (zh ? "沿用 SSH 配置" : "From SSH config") : "root"}
              autoComplete="username"
              autoCapitalize="off"
              spellCheck={false}
              disabled={busy}
            />
          </SshField>
          <SshField label={zh ? "名称" : "Name"} optional={zh ? "可选" : "Optional"} htmlFor={`${fieldId}-name`}>
            <input
              id={`${fieldId}-name`}
              className="ssh-input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={host.trim() || (zh ? "开发服务器" : "Dev server")}
              maxLength={80}
              disabled={busy}
            />
          </SshField>
        </div>
        <SshSegmented<"agent" | "password">
          label={zh ? "认证方式" : "Authentication"}
          value={authMode}
          disabled={busy}
          onChange={setAuthMode}
          options={[
            { value: "agent", label: zh ? "密钥 / Agent" : "Key / Agent", icon: "key" },
            { value: "password", label: zh ? "密码" : "Password", icon: "lock" },
          ]}
          hint={authMode === "agent"
            ? (zh ? "使用系统 SSH 配置、密钥与 ssh-agent" : "Uses your system SSH config, keys and ssh-agent")
            : (zh ? "连接时询问密码，不会保存" : "Asks for the password when connecting; never saved")}
        />
        <div className="ssh-gateway-setting">
          <Icon name="server" extra="sm" />
          <p>{t("modelGateway.separate")}</p>
          {initial && <button type="button" className="btn small outline" disabled={busy} onClick={() => gateway.open(initial)}>
            {t("modelGateway.title")}
          </button>}
        </div>
        <div className="ssh-advanced-group">
          <button
            type="button"
            className="ssh-disclosure"
            aria-expanded={advanced}
            aria-controls={`${fieldId}-advanced`}
            onClick={() => setAdvanced((value) => !value)}
          >
            <Icon name="chevron-r" extra="sm" />
            {zh ? "高级设置" : "Advanced"}
            <small>{advancedSummary}</small>
          </button>
          <div id={`${fieldId}-advanced`} className={advanced ? "ssh-advanced is-open" : "ssh-advanced"} inert={!advanced}>
            <div>
              <SshSegmented<RemoteNetworkMode>
                label={t("modelGateway.policy")}
                value={networkMode}
                disabled={busy}
                onChange={setNetworkMode}
                options={(["remote-first", "remote-only", "local-only"] as const).map((value) => ({ value, label: networkLabels[value] }))}
                hint={networkMode === "remote-first"
                  ? (zh ? "代理优先从远端访问公网，建连失败时可经本机转发。" : "Internet requests use the remote host first. If it cannot connect, the proxy can use this computer.")
                  : networkMode === "remote-only"
                    ? (zh ? "代理仅从远端访问公网。本机模型网关可单独启用。" : "The proxy uses the remote host for internet access. Local model gateways are independent.")
                    : (zh ? "代理经本机访问公网。私有地址仍由远端连接，回环模型另行授权。" : "The proxy uses this computer for internet access. Private addresses stay remote. Loopback models require separate approval.")}
              />
              <SshField label={zh ? "远端安装目录" : "Remote install directory"} optional={zh ? "留空自动选择" : "Auto if empty"} htmlFor={`${fieldId}-root`}>
                <input
                  id={`${fieldId}-root`}
                  className="ssh-input is-mono"
                  value={installRoot}
                  onChange={(event) => setInstallRoot(event.target.value)}
                  placeholder={zh ? "远端绝对路径" : "Remote absolute path"}
                  spellCheck={false}
                  disabled={busy}
                />
              </SshField>
              <SshField label={zh ? "本机上游代理" : "Local upstream proxy"} optional={zh ? "留空使用系统代理" : "System proxy if empty"} htmlFor={`${fieldId}-proxy`}>
                <input
                  id={`${fieldId}-proxy`}
                  className="ssh-input is-mono"
                  value={localProxyUrl}
                  onChange={(event) => setLocalProxyUrl(event.target.value)}
                  placeholder="http://127.0.0.1:7890"
                  spellCheck={false}
                  disabled={busy}
                />
              </SshField>
            </div>
          </div>
        </div>
        {previewNote ? (
          <p className="ssh-note">
            <Icon name="info" extra="sm" />
            {zh ? "演示模式只修改界面，不连接服务器。" : "Preview mode only changes the UI and connects nowhere."}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="ssh-alert">
            <Icon name="alert-c" extra="sm" />
            <span>{error}</span>
          </p>
        ) : null}
      </div>
      <footer className={inline ? "ssh-inline-form-foot" : "ssh-dialog-foot"}>
        <button type="button" className="btn outline" onClick={onCancel} disabled={busy}>
          {cancelLabel ?? (zh ? "取消" : "Cancel")}
        </button>
        <button type="submit" className="btn primary" disabled={busy || !host.trim()}>
          {busy ? <><span className="spinner" aria-hidden="true" />{busyLabel ?? (zh ? "连接中…" : "Connecting…")}</> : submitLabel}
        </button>
      </footer>
    </form>
  );
}
