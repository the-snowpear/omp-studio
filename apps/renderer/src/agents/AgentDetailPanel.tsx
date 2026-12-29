import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientBootstrap, SessionId, StudioClient } from "@omp-studio/client-contract";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import type { MentionCandidate } from "../composer/types";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { getPreviewDockAgents, previewAgentDisplay } from "../preview/agentDockPreview";
import { SubagentConversationPane } from "../conversation/SubagentConversationPane";
import { formatAgentCost, formatSubagentDuration, subagentDurationMs } from "../conversation/SubagentMetrics";
import type { SubagentHubTarget } from "../conversation/subagentMeta";
import type { SubagentConversationClient } from "../conversation/subagentConversationEngine";
import type { SubagentViewState } from "../conversation/subagentViewState";
import { AgentBtwPane } from "../btw/AgentBtwPane";
import { useWideLayout } from "../layout/useWideLayout";
import { agentModelLabel, agentModelTitle } from "./agentModelLabel";
import { agentStatusText } from "./agentPresentation";
import { AgentAvatar } from "./AgentAvatar";
import { AgentSwitcher } from "./AgentSwitcher";
import { deckTone } from "./deck/deckModel";
import { TaskStepsView } from "./TaskStepsView";
import { previewTaskStepsForAgent } from "../preview/taskStepsPreview";
import { AgentModelFold } from "../models/AgentModelDetails";
import { liveThinking, useAgentModelInspection } from "../models/useAgentModelInspection";
import { ThinkingTag } from "../composer/ThinkingTag";
import { AgentPolicyBadges } from "./AgentPolicyBadges";
import { AgentPeersPane } from "./AgentPeersPane";
import { agentFocusSupported, useAgentViewFocus } from "./useAgentViewFocus";
import { missingCap } from "./hub/capabilities";
import { SubagentRuntimeSections, SubagentSourceBadges } from "./SubagentRuntime195";

/** From this body width the details move out of their tab into a column beside the conversation. */
const AGENT_DETAIL_WIDE_MIN = 1080;

export function AgentDetailPanel({ target, ...props }: AgentDetailProps) {
  const { resolvedLanguage } = useI18n();
  if (target === null) return <div className="agent-detail-empty empty"><Icon name="bot" /><p>{resolvedLanguage === "zh" ? "选择一个子 Agent，查看任务和执行对话。" : "Select an agent to view its task and conversation."}</p></div>;
  return <AgentDetailContent key={`${props.scope}:${target.agentId}`} {...props} target={target} />;
}

type AgentDetailProps = {
  target: SubagentHubTarget | null;
  scope: string;
  viewState?: SubagentViewState;
  agents: readonly StudioAgentSnapshot[];
  visible: boolean;
  client: StudioClient;
  conversationClient: SubagentConversationClient | null;
  runtimeConnected: boolean;
  canSend: boolean;
  canBtw: boolean;
  parentSessionId?: SessionId;
  liveSessionId?: SessionId;
  pendingInteractionSessionId?: string;
  workspaceId?: string;
  loadMentions?: (trigger: "@" | "/" | "^", query: string) => Promise<readonly MentionCandidate[]>;
  onMain: () => void;
  onOpenHub: (agentId: string) => void;
  onRevealSource: (target: SubagentHubTarget) => Promise<boolean>;
  onActivate?: () => void;
  /** Opens (or focuses) another agent's tab; without it the tab row has no switcher. */
  onSwitchAgent?: (agentId: string) => void;
  contextAvailable?: boolean;
  /** A request (by serial) to show the BTW page, from the Agents deck. */
  btwIntent?: number;
};

function AgentDetailContent({ target, agents, visible, client, conversationClient, canSend, canBtw, runtimeConnected,
  parentSessionId, liveSessionId, pendingInteractionSessionId, workspaceId, loadMentions, viewState, onMain, onOpenHub, onRevealSource, onActivate, onSwitchAgent, contextAvailable = true, btwIntent,
}: Omit<AgentDetailProps, "target"> & { target: SubagentHubTarget }) {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [modelCapabilities, setModelCapabilities] = useState<ClientBootstrap["capabilityManifest"]>();
  useEffect(() => {
    if (preview || !visible || !runtimeConnected) return;
    let alive = true;
    void client.bootstrap().then(value => { if (alive) setModelCapabilities(value.capabilityManifest); }).catch(() => {});
    return () => { alive = false; };
  }, [client, preview, visible, runtimeConnected]);
  const [tab, setTab] = useState<"chat" | "details" | "btw">(viewState?.contentTab ?? "chat");
  const [btwVisited, setBtwVisited] = useState(viewState?.btwVisited ?? false);
  const [sourceMissing, setSourceMissing] = useState(false);
  const [rootRef, wide] = useWideLayout<HTMLElement>(AGENT_DETAIL_WIDE_MIN);
  // Wide: the details column is always beside the conversation, so its tab goes away.
  const shown = wide && tab === "details" ? "chat" : tab;
  const agent = agents.find(row => row.agentId === target.agentId);
  const parent = agents.find(row => row.agentId === agent?.parentAgentId);
  const demo = preview ? previewAgentDisplay(target.agentId, zh) : undefined;
  const historical = !preview && parentSessionId !== liveSessionId;
  const inactive = !preview && (historical || !runtimeConnected);
  const peersAvailable = !inactive && contextAvailable && modelCapabilities?.capabilities.some(
    capability => capability.id === "agent.peers.list" && capability.grade !== "unavailable",
  ) === true;
  const focusRef = useRef<HTMLElement | null>(null);
  const setRoot = useCallback((node: HTMLElement | null) => { rootRef(node); focusRef.current = node; }, [rootRef]);
  useAgentViewFocus(focusRef, client, !preview && visible && !inactive && contextAvailable && agentFocusSupported(modelCapabilities),
    agent?.kind === "advisor" || agent?.kind === "main" || agent?.peer ? null : target.agentId);
  const policies = preview ? getPreviewDockAgents(zh).find(row => row.agentId === target.agentId) : agent;
  const duration = agent ? subagentDurationMs(agent) : undefined;
  const name = agent?.displayName ?? target.displayName ?? target.agentId;
  const model = (agent ? agent.resolvedModel : target.resolvedModel)?.trim() || undefined;
  const modelSource = contextAvailable && !inactive ? agent : undefined;
  // The header and the details fold show one reading, so a switch made in the fold is in the header at once.
  const inspection = useAgentModelInspection({
    client, sessionId: parentSessionId, agentId: target.agentId, available: runtimeConnected && !historical,
    capabilities: modelCapabilities, running: agent?.status === "running", model, previewSaved: agent?.hasLiveSession === false,
  }, visible);
  const [modelsOpen, setModelsOpen] = useState(false);
  const modelFold = <AgentModelFold inspection={inspection} open={modelsOpen} onOpen={setModelsOpen} />;
  const thinking = liveThinking(inspection);
  const task = agent?.assignment ?? target.task;
  const taskSteps = preview ? previewTaskStepsForAgent(target.agentId, zh) : agent?.taskSteps;
  const status = agent ? demo?.status ?? agentStatusText(agent.status, zh) : undefined;
  const modelLabel = model ? agentModelLabel(modelSource, zh) : zh ? "模型" : "Model";
  const metrics = [
    [zh ? "Agent" : "Agent", target.agentId],
    [zh ? "父 Agent" : "Parent agent", parent?.displayName ?? agent?.parentAgentId],
    [zh ? "任务" : "Task", task],
    [modelLabel, model ?? (agent ? (zh ? "模型未知" : "Unknown model") : undefined)],
    [zh ? "运行时间" : "Duration", demo?.duration ?? (duration === undefined ? undefined : formatSubagentDuration(duration))],
    ["Tokens", demo?.tokens ?? agent?.usage?.tokens.toLocaleString()],
    [zh ? "费用" : "Cost", demo?.cost ?? (agent?.usage === undefined ? target.cost : formatAgentCost(agent.usage.cost))],
    [zh ? "产出" : "Output", agent?.outputPath],
    [zh ? "补丁" : "Patch", agent?.patchPath],
    [zh ? "分支" : "Branch", agent?.branchName],
  ];
  const metric = (index: number) => metrics[index]![1];
  const present = (rows: readonly (readonly [string, string | undefined])[]) => rows.filter((row): row is readonly [string, string] => row[1] !== undefined && row[1] !== "");
  const runRows = present([
    [zh ? "状态" : "Status", status],
    [modelLabel, metric(3)],
    [zh ? "模型角色" : "Role", agent?.modelRole],
    [zh ? "父 Agent" : "Parent", metric(1)],
    [zh ? "请求" : "Requests", agent?.usage?.requests.toLocaleString()],
    [zh ? "工具调用" : "Tool calls", agent?.usage?.tools.toLocaleString()],
    ["ID", target.agentId],
  ]);
  const outputRows = present([[zh ? "产出" : "Output", metric(7)], [zh ? "补丁" : "Patch", metric(8)], [zh ? "分支" : "Branch", metric(9)]]);
  const chooseTab = (next: typeof tab) => {
    setTab(next);
    if (viewState) viewState.contentTab = next;
    if (next === "btw") { setBtwVisited(true); if (viewState) viewState.btwVisited = true; }
  };
  const chooseTabRef = useRef(chooseTab);
  chooseTabRef.current = chooseTab;
  useEffect(() => {
    if (btwIntent === undefined || !(preview || canBtw) || viewState?.btwIntentSeen === btwIntent) return;
    if (viewState) viewState.btwIntentSeen = btwIntent;
    chooseTabRef.current("btw");
  }, [btwIntent, preview, canBtw, viewState]);
  // The conversation keeps one stable position in the tree in both layouts, so a
  // resize across the threshold never remounts it (no lost scroll or subscription).
  return <section className={`agent-detail${wide ? " is-wide" : ""}`} ref={setRoot} data-live={visible && (preview || runtimeConnected && !historical) || undefined} aria-label={zh ? `子 Agent ${target.agentId}` : `Agent ${target.agentId}`} onPointerDownCapture={onActivate} onFocusCapture={onActivate}>
    <header className="agent-detail-head">
      <div className="agent-detail-identity">
        <AgentAvatar agentId={target.agentId} name={name} tone={inactive || !agent ? "stopped" : deckTone(agent.status, demo?.tone)} size={24} className="agent-detail-avatar" />
        <div className="agent-detail-breadcrumb"><button type="button" onClick={onMain} disabled={!contextAvailable} title={!contextAvailable ? (zh ? "请先返回所属会话" : "Return to the parent session first") : undefined}>{zh ? "主 Agent" : "Main agent"}</button>
          {parent && parent.kind !== "main" ? <><Icon name="chevron-r" extra="sm" /><span title={parent.displayName}>{parent.displayName}</span></> : null}
          <Icon name="chevron-r" extra="sm" />
        </div>
        <h2 title={name}>{name}</h2>
        <span className="agent-detail-engine">
          <span className="agent-detail-model" title={agentModelTitle(modelSource, model, zh)}>{model ?? (zh ? "模型未知" : "Unknown model")}</span>
          {thinking ? <ThinkingTag {...thinking} /> : null}
        </span>
        {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
        {agent ? <span className={`agent-status is-${inactive ? "inactive" : demo?.tone ?? agent.status}`} title={status}><span>{status}</span></span> : null}
        <SubagentSourceBadges agent={agent} />
      </div>
      <AgentPolicyBadges agent={policies} />
      {!contextAvailable ? <div className="agent-detail-notice small muted" role="status">{zh ? "所属会话未激活 · 只读" : "Parent session inactive · read only"}</div> : null}
      {historical ? <div className="agent-detail-notice small muted">{zh ? "历史对话 · 只读" : "History · read only"}</div> : null}
      {sourceMissing ? <p className="agent-detail-notice small muted" role="status">{zh ? "来源不在已加载的主对话中，请加载更早消息后再定位。" : "Load earlier messages in the main conversation to locate the source."}</p> : null}
    </header>
    <div className="agent-detail-nav">
      <div className="agent-detail-tabs" role="tablist" aria-label={zh ? "子 Agent 内容" : "Agent content"}>
        {([['chat', zh ? '对话' : 'Conversation'], ...(wide ? [] : [['details', zh ? '详情' : 'Details']] as const), ...(preview || canBtw ? [['btw', 'BTW']] : [])] as const).map(([id, label]) =>
          <button type="button" key={id} role="tab" aria-selected={shown === id} onClick={() => chooseTab(id as typeof tab)}>{label}</button>)}
      </div>
      {onSwitchAgent ? <AgentSwitcher agents={agents} currentId={target.agentId} preview={preview} zh={zh} inactive={inactive}
        onSwitch={onSwitchAgent} onMain={onMain} mainAvailable={contextAvailable} /> : null}
      <div className="agent-detail-actions">
        {target.toolCallId && contextAvailable ? <button type="button" className="btn small ghost" aria-label={zh ? "定位委派" : "Show delegation"} title={zh ? "定位委派" : "Show delegation"} onClick={() => { void onRevealSource(target).then(found => setSourceMissing(!found)); }}><Icon name="undo" extra="sm" /><span>{zh ? "定位委派" : "Show delegation"}</span></button> : null}
        <button type="button" className="btn small ghost" aria-label="Agent Hub" title={zh ? "前往 Agent Hub" : "Open Agent Hub"} onClick={() => onOpenHub(target.agentId)}><Icon name="external" extra="sm" /><span>Agent Hub</span></button>
      </div>
    </div>
    <div className="agent-detail-conversation" hidden={shown !== "chat"}>
      <SubagentConversationPane target={target} preview={preview} previewComposer visible={visible && shown === "chat"}
        client={preview ? null : conversationClient} sendClient={preview ? null : client} agents={agents}
        canSend={canSend && !historical} runtimeConnected={runtimeConnected}
        nativeMentionsAvailable={!missingCap(modelCapabilities, "richText.submit")}
        mentionCatalogAvailable={!missingCap(modelCapabilities, "composer.mentions.read")}
        {...(parentSessionId === undefined ? {} : { parentSessionId })} {...(liveSessionId === undefined ? {} : { liveSessionId })}
        {...(viewState === undefined ? {} : { viewState })} {...(workspaceId === undefined ? {} : { workspaceId })}
        {...(loadMentions === undefined ? {} : { loadMentions })} {...(pendingInteractionSessionId === undefined ? {} : { pendingInteractionSessionId })} />
    </div>
    {shown === "details" ? <div className="agent-detail-metadata"><AgentPeersPane client={client} available={peersAvailable} visible={visible} sessionId={parentSessionId} />{modelFold}{taskSteps ? <TaskStepsView state={taskSteps} zh={zh} /> : null}<SubagentRuntimeSections agent={agent} /><dl>{metrics.filter(([, value]) => value !== undefined && value !== "").map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></div> : null}
    {btwVisited ? <div className="agent-detail-btw" hidden={shown !== "btw"}><AgentBtwPane client={preview ? undefined : client} sessionId={parentSessionId} agentId={target.agentId} {...(viewState ? { viewState: viewState.btw } : {})}
      available={visible && shown === "btw" && canBtw && runtimeConnected && !historical && agent?.hasLiveSession === true} /></div> : null}
    {wide ? <aside className="agent-detail-aside" aria-label={zh ? "子 Agent 详情" : "Agent details"}>{modelFold}
      <AgentPeersPane client={client} available={peersAvailable} visible={visible} sessionId={parentSessionId} />
      <div className="agent-detail-stats">
        {([[zh ? "运行时间" : "Duration", metric(4)], ["Tokens", metric(5)], [zh ? "费用" : "Cost", metric(6)]] as const).map(([label, stat]) =>
          <div key={label} className="agent-detail-stat"><span>{label}</span><strong>{stat || "—"}</strong></div>)}
      </div>
      {taskSteps ? <TaskStepsView state={taskSteps} zh={zh} /> : null}
      {task ? <section className="agent-detail-section"><h3>{zh ? "任务" : "Task"}</h3><p className="agent-detail-assignment">{task}</p></section> : null}
      <SubagentRuntimeSections agent={agent} />
      {runRows.length ? <section className="agent-detail-section"><h3>{zh ? "运行" : "Run"}</h3>
        <dl className="agent-detail-props">{runRows.map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      </section> : null}
      {outputRows.length ? <section className="agent-detail-section"><h3>{zh ? "产出" : "Outputs"}</h3>
        <dl className="agent-detail-props is-paths">{outputRows.map(([label, text]) => <div key={label}><dt>{label}</dt><dd title={text}>{text}</dd></div>)}</dl>
      </section> : null}
    </aside> : null}
  </section>;
}
