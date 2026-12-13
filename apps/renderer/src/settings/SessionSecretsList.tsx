import { useCallback, useEffect, useState } from "react";
import type { SessionSecretMeta } from "@omp-studio/studio-protocol";
import { secretsCommandClient, type SecretsChannel } from "../composer/useSecretsChannel";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { UpgradeNotice, useRuntime195 } from "../client/Runtime195Context";

const PREVIEW_SESSION_SECRETS: readonly SessionSecretMeta[] = [{ ref: "s1", n: 1 }, { ref: "s2", n: 2 }, { ref: "s4", n: 4 }];

/**
 * Numbered secrets held by the active session (`secrets.session.list`). Only the
 * `#n` reference is shown; removal is `secrets.session.remove`, the same thing
 * `/secrets rm #n` sends.
 */
export function SessionSecretsList({ channel, preview }: { channel: SecretsChannel | undefined; preview: boolean }) {
  const { t } = useI18n();
  const runtime = useRuntime195();
  const supported = preview || runtime.has("secrets.session.list");
  const [items, setItems] = useState<readonly SessionSecretMeta[]>(preview ? PREVIEW_SESSION_SECRETS : []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (preview) { setItems(PREVIEW_SESSION_SECRETS); return; }
    if (!channel) return;
    setBusy(true); setError("");
    try { setItems((await channel.client.query("secrets.session.list", { sessionId: channel.sessionId })).items); }
    catch (cause) { setError(hostErrorMessage(cause, t("r195.secrets.loadFailed"))); }
    finally { setBusy(false); }
  }, [channel, preview, t]);
  useEffect(() => { if (supported) void load(); }, [supported, load]);

  const remove = async (item: SessionSecretMeta) => {
    if (preview) { setItems(rows => rows.filter(row => row.ref !== item.ref)); return; }
    const commands = secretsCommandClient(channel);
    if (!channel || !commands) return;
    setBusy(true); setError("");
    try {
      const handle = await commands.command("secrets.session.remove", { sessionId: channel.sessionId, ref: item.ref });
      await waitReceipt(commands, handle.requestId, 10_000);
      setItems(rows => rows.filter(row => row.ref !== item.ref));
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.secrets.removeFailed"))); }
    finally { setBusy(false); }
  };

  return <div className="session-secrets">
    <div className="session-secrets-head">
      <span className="r195-section-title">{t("r195.secrets.sessionTitle")}</span>
      {supported ? <button type="button" className="icon-btn small" disabled={busy || (!channel && !preview)} aria-label={t("r195.secrets.refresh")} data-tip={t("r195.secrets.refresh")} onClick={() => void load()}><Icon name="refresh" extra="sm" /></button> : null}
    </div>
    {!supported ? <UpgradeNotice compact /> : <>
      <p className="muted small">{t("r195.secrets.sessionHint")}</p>
      {items.length ? <div className="named-secrets-list" aria-label={t("r195.secrets.sessionTitle")}>
        {items.map(item => <div className="named-secret-row" key={item.ref}>
          <Icon name="lock" extra="sm" /><code>#{item.n}</code>
          <span className="muted tiny mono">/secrets rm #{item.n}</span>
          <button type="button" className="icon-btn small" disabled={busy || !runtime.has("secrets.session.remove")} aria-label={t("r195.secrets.remove", { n: item.n })} data-tip={t("r195.secrets.remove", { n: item.n })} onClick={() => void remove(item)}><Icon name="trash" extra="sm" /></button>
        </div>)}
      </div> : <p className="muted small">{!channel && !preview ? t("r195.secrets.needSession") : t("r195.secrets.sessionEmpty")}</p>}
      {error ? <p className="r195-error" role="alert">{error}</p> : null}
    </>}
  </div>;
}
