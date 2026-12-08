import { useEffect, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { AgentPeersResult } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { previewHubPeers } from "../hubPreview";
import { agentStatusText } from "./agentPresentation";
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
  const loading = available && !failed && !!sessionId;
  return <details className="agent-peers" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary>
      <span className="agent-peers-icon" aria-hidden="true"><Icon name="network" extra="sm" /></span>
      <span className="agent-peers-title">{t("agentControl.peers")}</span>
      {expanded && result ? <span className="agent-peers-count">{result.peers.length}</span> : null}
      {preview && marks ? <span className="chip gray xs">{t("agentControl.demo")}</span> : null}
    </summary>
    {expanded ? result ? <div className="agent-peers-body">
      <p className="agent-peers-policy" data-on={result.peerMessagingEnabled}><i aria-hidden="true" />{t(result.peerMessagingEnabled ? "agentControl.messagingOn" : "agentControl.messagingOff")}</p>
      <div className="agent-peers-groups">{(["tree", "external"] as const).map(scope => {
        const peers = result.peers.filter(peer => peer.scope === scope);
        const title = scope === "tree" ? (t("agentControl.tree")) : (t("agentControl.externalPeers"));
        return <section className="agent-peers-group" key={scope} data-scope={scope} aria-label={title}>
          <h4><Icon name={scope === "tree" ? "fork" : "globe"} extra="sm" /><span>{title}</span><span className="agent-peers-count">{peers.length}</span></h4>
          {peers.length ? <ul>{peers.map(peer => <li key={peer.id} className="agent-peer" data-tone={peerTone(peer.status)}>
            {/* An entry without agentId is a whole peer instance; the rest are agents. */}
            <span className="agent-peer-avatar" aria-hidden="true"><Icon name={peer.agentId ? "bot" : "network"} extra="sm" /></span>
            <span className="agent-peer-main">
              <strong>{peer.displayName}</strong>
              <span className="agent-peer-meta"><span>{peer.projectLabel}{peer.workspaceLabel ? ` · ${peer.workspaceLabel}` : ""}</span><code>{peer.id}</code></span>
            </span>
            <span className="agent-peer-state"><i aria-hidden="true" />{agentStatusText(peer.status, zh)}</span>
          </li>)}</ul>
            : <p className="agent-peers-empty">{t("agentControl.noPeers")}</p>}
        </section>;
      })}</div>
    </div> : <p className="agent-peers-status" role="status">{loading ? <span className="spinner" aria-hidden="true" /> : null}{loading ? (t("agentControl.loadingPeers")) : (t("agentControl.peersUnavailable"))}</p> : null}
  </details>;
}

/** Roster statuses are Runtime words; known ones pick a tone, anything else stays neutral. */
function peerTone(status: string): "run" | "wait" | "idle" | "rest" | "fail" {
  switch (status) {
    case "running": return "run";
    case "starting": case "reviving": case "waiting": return "wait";
    case "idle": return "idle";
    case "failed": case "error": return "fail";
    default: return "rest";
  }
}
