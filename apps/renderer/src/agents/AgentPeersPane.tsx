import { useEffect, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { AgentPeersResult } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { previewHubPeers } from "../hubPreview";
import { usePreviewMode } from "../preview/PreviewContext";
import "./agentPolicies.css";

export function AgentPeersPane({ client, available, visible = true, sessionId, rosterKey }: {
  client?: StudioClient | undefined;
  available: boolean;
  visible?: boolean;
  sessionId?: string | undefined;
  rosterKey?: string | undefined;
}) {
  const { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [expanded, setExpanded] = useState(false);
  const [read, setRead] = useState<{ client: StudioClient; sessionId: string; result: AgentPeersResult | null }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (preview || !available || !visible || !expanded || !client || !sessionId) return;
    let alive = true;
    let running = false;
    setFailed(false);
    const load = () => {
      if (running || document.hidden) return;
      running = true;
      void client.query("agent.peers.list", { sessionId }).then(result => {
        if (alive) { setRead({ client, sessionId, result }); setFailed(false); }
      }).catch(() => {
        if (alive) { setRead({ client, sessionId, result: null }); setFailed(true); }
      }).finally(() => { running = false; });
    };
    load();
    const timer = window.setInterval(load, 4000);
    document.addEventListener("visibilitychange", load);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", load); };
  }, [preview, available, visible, expanded, client, sessionId, rosterKey]);
  const result = preview ? previewHubPeers(zh) : available && read && read.client === client && read.sessionId === sessionId ? read.result : null;
  return <details className="agent-peers" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>{t("agentControl.peers")}{preview && marks ? <span className="chip gray xs">{t("agentControl.demo")}</span> : null}</summary>
    {expanded ? result ? <>
      <p className="agent-peers-policy">{t(result.peerMessagingEnabled ? "agentControl.messagingOn" : "agentControl.messagingOff")}</p>
      <div className="agent-peers-groups">{(["tree", "external"] as const).map(scope => {
        const peers = result.peers.filter(peer => peer.scope === scope);
        const title = scope === "tree" ? (t("agentControl.tree")) : (t("agentControl.externalPeers"));
        return <section className="agent-peers-group" key={scope} aria-label={title}><h4>{title}</h4>
          {peers.length ? <ul>{peers.map(peer => <li key={peer.id}><strong>{peer.displayName}</strong><span>{peer.projectLabel}{peer.workspaceLabel ? ` · ${peer.workspaceLabel}` : ""}</span><code>{peer.id}</code></li>)}</ul>
            : <p className="muted">{t("agentControl.noPeers")}</p>}
        </section>;
      })}</div>
    </> : <p className="muted" role="status">{!available || failed || !sessionId ? (t("agentControl.peersUnavailable")) : (t("agentControl.loadingPeers"))}</p> : null}
  </details>;
}
