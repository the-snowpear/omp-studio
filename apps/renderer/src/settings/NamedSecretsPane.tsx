import { useEffect, useRef, useState } from "react";
import type { NamedSecretMeta } from "@omp-studio/studio-protocol";
import { useSecretsChannel, type SecretsChannel } from "../composer/useSecretsChannel";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewNamedSecrets } from "../preview/secretsPreview";
import { SettingSection } from "./SettingRow";
import { SessionSecretsList } from "./SessionSecretsList";
import "../composer/secrets.css";

export function NamedSecretsPane({ channel: explicit }: { channel?: SecretsChannel }) {
  const channel = useSecretsChannel(explicit);
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [entries, setEntries] = useState<readonly NamedSecretMeta[]>([]);
  const [optedIn, setOptedIn] = useState(false);
  const [vault, setVault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const name = useRef<HTMLInputElement>(null), value = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  useEffect(() => {
    generation.current++;
    setEntries(preview ? previewNamedSecrets() : []);
    setOptedIn(preview); setVault(preview); setFailed(false); setBusy(false);
    if (value.current) value.current.value = "";
    return () => { generation.current++; };
  }, [channel?.client, channel?.sessionId, preview]);

  const read = async (optIn = true) => {
    if (!channel) return;
    const current = generation.current;
    setBusy(true); setFailed(false);
    try {
      const result = await channel.client.query("secrets.listMeta", { sessionId: channel.sessionId, optIn });
      if (current !== generation.current) return;
      setEntries(result.entries); setOptedIn(result.optedIn); setVault(result.vaultAvailable);
    } catch { if (current === generation.current) setFailed(true); }
    finally { if (current === generation.current) setBusy(false); }
  };
  const create = async () => {
    const id = name.current?.value.trim() ?? "";
    const secretValue = value.current?.value ?? "";
    // Clear native input immediately; no controlled value, draft, or error owns it.
    if (value.current) value.current.value = "";
    if (!id) return;
    if (preview) {
      setEntries(rows => [...rows.filter(row => row.id !== id), { id, createdAt: Date.now(), updatedAt: Date.now() }]);
      if (name.current) name.current.value = "";
      return;
    }
    if (!channel || !secretValue || busy) return;
    const current = generation.current;
    setBusy(true); setFailed(false);
    try {
      const result = await channel.client.query("secrets.register", { sessionId: channel.sessionId, name: id, value: secretValue });
      if (current !== generation.current) return;
      if (!result.saved) { setFailed(true); return; }
      if (name.current) name.current.value = "";
      await read();
    } catch { if (current === generation.current) setFailed(true); }
    finally { if (current === generation.current) setBusy(false); }
  };
  const remove = async (id: string) => {
    if (preview) { setEntries(rows => rows.filter(row => row.id !== id)); return; }
    if (!channel || busy) return;
    const current = generation.current;
    setBusy(true); setFailed(false);
    try {
      await channel.client.query("secrets.remove", { sessionId: channel.sessionId, id });
      if (current === generation.current) await read();
    } catch { if (current === generation.current) setFailed(true); }
    finally { if (current === generation.current) setBusy(false); }
  };
  return <SettingSection title={zh ? "命名秘密管理" : "Named secrets"}
    desc={zh ? "只列出名称和时间。保险库访问按会话授权；模型只收到锁芯片引用。" : "Only names and timestamps are listed. Vault access is granted per session; the model receives lock-chip references."}>
    {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
    {!optedIn ? <button type="button" className="btn small outline" disabled={!channel || busy} onClick={() => void read()}>{zh ? "允许此会话访问保险库" : "Allow this session to access the vault"}</button> : <>
      <div className="named-secrets-list" aria-label={zh ? "秘密名称" : "Secret names"}>
        {entries.map(row => <div className="named-secret-row" key={row.id}>
          <Icon name="lock" extra="sm" /><code>@s:{row.id}</code>
          <time className="muted tiny" dateTime={new Date(row.updatedAt).toISOString()}>{new Date(row.updatedAt).toLocaleDateString(zh ? "zh-CN" : "en-US")}</time>
          <button type="button" className="icon-btn small" disabled={busy} aria-label={zh ? `删除秘密 ${row.id}` : `Remove secret ${row.id}`} onClick={() => void remove(row.id)}><Icon name="trash" extra="sm" /></button>
        </div>)}
        {!entries.length ? <p className="muted small">{zh ? "还没有命名秘密" : "No named secrets yet"}</p> : null}
      </div>
      <form className="named-secrets-create" onSubmit={event => { event.preventDefault(); void create(); }}>
        <input ref={name} className="input" aria-label={zh ? "秘密名称" : "Secret name"} placeholder={zh ? "名称" : "Name"} autoComplete="off" spellCheck={false} maxLength={64} disabled={busy || !vault} />
        <input ref={value} className="input" type="password" aria-label={zh ? "秘密值" : "Secret value"} placeholder={preview && marks ? (zh ? "演示不接收秘密值" : "No secret values in demo") : (zh ? "秘密值（不会回显）" : "Secret value (never returned)")}
          autoComplete="new-password" spellCheck={false} disabled={preview || busy || !vault} onCopy={event => event.preventDefault()} onCut={event => event.preventDefault()} />
        <button type="submit" className="btn small" disabled={busy || !vault}>{zh ? "新建" : "Create"}</button>
      </form>
      {!preview ? <button type="button" className="btn small outline" disabled={busy} onClick={() => void read(false)}>{zh ? "关闭本会话保险库访问" : "Close vault access for this session"}</button> : null}
    </>}
    {!channel && !preview ? <p className="muted small">{zh ? "连接会话后可用" : "Available after connecting a session"}</p> : optedIn && !vault ? <p className="muted small">{zh ? "系统钥匙串不可用，未写入明文；粘贴的秘密仅保留在会话内。" : "OS keychain unavailable. Nothing is stored as plaintext; pasted secrets stay session-only."}</p> : null}
    {failed ? <p role="alert" className="muted small">{zh ? "秘密操作未完成；不会显示或保留秘密值。" : "Secret operation did not complete; values are never displayed or retained."}</p> : null}
    <SessionSecretsList channel={channel} preview={preview} />
  </SettingSection>;
}
