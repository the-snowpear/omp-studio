import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { BrowserLink } from "../browser/browserLinks";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_EXTENSION_SCHEMES } from "../preview/runtimeViewsPreview";
import { waitReceipt } from "../hostError";
import { useI18n } from "../i18n";

interface LinkOwner { schemes: readonly string[]; activate?: ((url: string) => Promise<void>) | undefined }
const Context = createContext<LinkOwner>({ schemes: [] });

export function ExtensionLinksProvider({ client, actions, sessionId, sourceSessionId, agentId, enabled, children }: {
  client?: Pick<StudioClient, "query"> | null | undefined; actions?: Pick<StudioClient, "command" | "subscribe"> | null | undefined; sessionId?: string | undefined; sourceSessionId?: string | undefined;
  agentId?: string | undefined; enabled?: boolean | undefined; children: ReactNode;
}) {
  const { preview } = usePreviewMode();
  const target = useMemo(() => ({ sessionId: sessionId ?? "", ...(sourceSessionId ? { sourceSessionId } : {}), ...(agentId ? { agentId } : {}) }), [sessionId, sourceSessionId, agentId]);
  const [registration, setRegistration] = useState<{ client: typeof client; target: typeof target; schemes: readonly string[] }>();
  useEffect(() => {
    setRegistration(undefined);
    if (preview || enabled === false || !client || !sessionId) return;
    let alive = true;
    void client.query("extensions.links.list", target).then(result => { if (alive) setRegistration({ client, target, schemes: result.schemes }); }).catch(() => {});
    return () => { alive = false; };
  }, [client, target, preview, enabled, sessionId]);
  const value = useMemo<LinkOwner>(() => ({
    schemes: preview ? PREVIEW_EXTENSION_SCHEMES : enabled !== false && registration?.target === target && registration.client === client ? registration.schemes : [],
    activate: preview || (actions && enabled !== false && sessionId) ? async url => {
      if (preview || !actions || !sessionId || enabled === false) return;
      const command = await actions.command("extensions.links.activate", { ...target, url });
      const receipt = await waitReceipt<{ result: { handled: boolean } }>(actions, command.requestId, 30000);
      if (!receipt.result.handled) throw new Error();
    } : undefined,
  }), [preview, registration, client, actions, sessionId, target, enabled]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function ExtensionAwareLink({ href, safe, plain, children }: { href: string; safe: boolean; plain?: boolean; children: ReactNode }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const owner = useContext(Context), { preview, marks } = usePreviewMode();
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const schemes: readonly string[] = preview ? PREVIEW_EXTENSION_SCHEMES : owner.schemes;
  const colon = href.indexOf(":"), registered = colon > 0 && schemes.includes(href.slice(0, colon).toLowerCase());
  if (!registered) {
    if (safe) return <BrowserLink href={href}>{children}</BrowserLink>;
    if (plain) return <>{children}</>;
    return <span className="md-inactive-link" title={zh ? "当前没有可用的扩展" : "No extension available"}>{children}</span>;
  }
  return <><button type="button" className="md-extension-link" disabled={busy || (!preview && !owner.activate)} title={preview && marks ? (zh ? "演示扩展链接" : "Demo extension link") : undefined} onClick={() => {
    if (preview) return;
    setBusy(true); setError(null);
    void owner.activate?.(href).catch(cause => setError(cause instanceof Error ? cause.message : String(cause))).finally(() => setBusy(false));
  }}>{children}</button>{error !== null ? <span role="alert" className="tc-note">{error || (zh ? "此链接已不属于当前扩展" : "The extension no longer owns this link")}</span> : null}</>;
}
