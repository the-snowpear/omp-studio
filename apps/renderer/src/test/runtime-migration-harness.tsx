import { LiveAudioPane } from "../media/LiveAudioPane";
import { M6MigrationHarness } from "./M6MigrationHarness";
import { ComposerMigrationHarness } from "./ComposerMigrationHarness";
import { TokenUsagePanel } from "../usage/TokenUsagePanel";
import { AccountStatusPane } from "../models/AccountStatusPane";
import { NativeModelAccessPane } from "../models/NativeModelAccessPane";
import { useModelAuth } from "../models/useModelAuth";
import { usePreviewMode } from "../preview/PreviewContext";
import { DisassemblerPane } from "../capabilities/DisassemblerPane";
import { PlanCard } from "../deck/PlanCard";
// Isolated QA entry; excluded from packaged inputs and never connects to a Host.
import { ResumeScopePane } from "../history/ResumeScopePane";
import { AdvisorConfigPane } from "../settings/AdvisorConfigPane";
import { LocalFilesPane } from "../capabilities/LocalFilesPane";
import { DictationDemo } from "../preview/DictationDemo";
import "../composer/dictation.css";
import { secretChip } from "../composer/richTextAdapter";
import { createContractFixtureApi } from "@omp-studio/testkit";
import { StudioClientImpl } from "@omp-studio/client";
import { ContextInspector } from "../contextViewer/ContextInspector";
import { DockPanel, DockProvider, useDock } from "../dock/DockContext";
import { DockFloatingLayer } from "../dock/DockRegions";
import { DockStore } from "../dock/store";
import { locatePanel } from "../dock/model";
import { WORKBENCH_PANELS } from "../panels/registry";
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ClientBootstrap, ClientEvent, StudioClient, SubscriptionScope } from "@omp-studio/client-contract";
import type { StudioSpeed } from "@omp-studio/studio-protocol";
import { contractFixtures } from "@omp-studio/testkit";
import { ScheduledPromptsBar } from "../composer/ScheduledPromptsBar";
import { ComposerModelPicker } from "../ComposerModelPicker";
import { ComposerSpeedControl } from "../composer/ComposerSpeedControl";
import { useI18n } from "../i18n";
import { scheduledPromptsPreview } from "../preview/runtimeQueuePreview";
import { getPreviewAccountStatus, PREVIEW_SESSION_OAUTH } from "../preview/accountsPreview";
import { PREVIEW_SAMPLING, PREVIEW_SPEED } from "../preview/sessionOptionsPreview";
import { createPreviewModelConfig } from "../preview/modelConfigFixtures";
import { resolveModelSelector } from "../models/modelSelector";
import { CapabilitiesPage } from "../CapabilitiesPage";
import { SkillsDrawer } from "../SkillsDrawer";
import { McpRuntimePane } from "../capabilities/McpRuntimePane";
import { getPreviewMcpRuntime } from "../preview/runtimeCatalogPreview";
import { getPreviewFormShort } from "../preview/formPreview";
import { useFormSession, type FormInteraction, type FormResponder } from "../deck/FormSession";
import { QueuedDeck, type QueuedDeckItem } from "../deck/QueuedDeck";
import { AgentPeersPane } from "../agents/AgentPeersPane";
import { useAgentViewFocus } from "../agents/useAgentViewFocus";
import { SubagentConversationPane } from "../conversation/SubagentConversationPane";
import { previewHubPeers } from "../hubPreview";
import { createPreviewDrawerItems, type SkillPreview } from "../skillsPreview";
import { WorkspaceContext, type WorkspaceContextValue } from "../conversationWorkspace/Context";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { FeatureSettingsPane } from "../settings/FeatureSettingsPane";
import { SessionBudgetPane } from "../models/SessionBudgetPane";
import { AskBody } from "../deck/AskCard";
import type { DeckAskAnswer } from "../deck/types";
import { submitAskValue } from "../deck/askContent";
import { ApprovalCard } from "../deck/ApprovalCard";
import { approvalFromInteraction } from "../deck/approvalContent";
import { SettingsPage } from "../SettingsPage";
import { BackgroundProvider } from "../background/BackgroundProvider";
import { setSettingsIntent } from "../pageIntents";
import { SourceBadge } from "../settings/SettingRow";
import { settingsRegistryGroup } from "../settings/registry/domainMapping";
import { changeSettingsRegistryPreview, createSettingsRegistryPreview } from "../settings/registry/settingsRegistryPreview";
import { PREVIEW_FEATURE_SETTINGS } from "../preview/featureSettingsPreview";
import { getPreviewTodoBackends } from "../preview/todoBackendPreview";
import { previewSecretAtoms } from "../preview/secretsPreview";
import { previewFile, previewFileBlob, previewOfficeState } from "../preview/filesPreview";
import { ChipComposer, type ChipComposerHandle } from "../composer/ChipComposer";
import { emptySnapshot, type ComposerSnapshot, type PromptImage } from "../composer/types";
import { snapshotFromDoc } from "../composer/serialize";
import { UserMessageBody } from "../conversation/UserMessageBody";
import { MarkdownText } from "../conversation/markdown";
import { Surface195Harness } from "./surface195Harness";
import { ToolBody } from "../conversation/ToolBody";
import type { ToolView } from "../conversation/conversationViewModel";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../styles/workbench.css";
import "../styles/pages.css";
import "../styles/tabs.css";
import "../App.css";
import "../models/sessionOptions.css";

const client = new StudioClientImpl(createContractFixtureApi() as never);
const sources = ["default", "user", "project", "env", "overlay", "runtime"] as const;

/** Shared draft exercises identity on every migration surface, including live locale changes. */
function MigrationDraft() {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const editor = useRef<ChipComposerHandle>(null);
  const [draft, setDraft] = useState<ComposerSnapshot>(emptySnapshot);
  const [image] = useState<PromptImage>(() => {
    const canvas = document.createElement("canvas"); canvas.width = 480; canvas.height = 240;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#172c43"; ctx.fillRect(0, 0, 480, 240);
    ctx.fillStyle = "#72cbb4"; ctx.beginPath(); ctx.arc(240, 110, 64, 0, Math.PI * 2); ctx.fill();
    return { type: "image", mimeType: "image/png", data: canvas.toDataURL("image/png").split(",")[1]! };
  });
  const secrets = useMemo(() => ({ sessionId: "migration-draft", client: { query: async () => ({
    detected: true, richText: [{ type: "secret", ...previewSecretAtoms[1] }], atoms: [previewSecretAtoms[1]],
  }) } }) as unknown as NonNullable<Parameters<typeof ChipComposer>[0]["secrets"]>, []);
  useEffect(() => {
    editor.current!.setSnapshot(snapshotFromDoc({ nodes: [
      { type: "text", value: "Keep M7 draft " },
      { type: "chip", chip: secretChip(previewSecretAtoms[1]!, "migration-draft", zh) },
      { type: "text", value: " " },
      { type: "chip", chip: { id: "migration-image", kind: "image", label: "图1", image } },
    ] }));
  }, [image]);
  return <section data-acceptance-draft style={{ maxWidth: 1080, margin: "24px auto", padding: 24 }}>
    <h2>{zh ? "富文本草稿与秘密" : "Rich text draft and secrets"}</h2>
    {preview && marks ? <p className="small muted">{zh ? "演示数据" : "Demo data"}</p> : null}
    <ChipComposer ref={editor} secrets={secrets} ariaLabel={zh ? "验收草稿" : "Acceptance draft"} onChange={setDraft} />
    <details><summary>{zh ? "草稿身份" : "Draft identity"}</summary><pre data-draft-identity style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{JSON.stringify(draft)}</pre></details>
  </section>;
}

function M3M4Harness() {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const language = useRef(zh); language.current = zh;
  const [filesReady, setFilesReady] = useState(false);
  const harness = useMemo(() => {
    setSettingsIntent("files");
    let registry = createSettingsRegistryPreview();
    let index = 0;
    registry = registry.map(item => {
      if (settingsRegistryGroup(item) !== "files") return item;
      const source = sources[index++ % sources.length]!;
      return { ...item, source: source === "user" ? "global" : source };
    });
    let base = structuredClone(registry);
    const commands: Record<string, unknown> = {};
    const api = {
      query: async (name: keyof typeof contractFixtures.queryResponses) => {
        const fixture = contractFixtures.queryResponses[name];
        if (!fixture?.ok) throw new Error(`Unsupported acceptance query: ${name}`);
        return fixture.result;
      },
      command: async (name: string, input: Record<string, any>) => {
        let result: unknown;
        if (name === "settings.registry.read") result = { items: registry };
        else if (name === "settings.value.set" || name === "settings.override.clear") {
          const next = changeSettingsRegistryPreview(registry, base, input.id, input.scope,
            name === "settings.value.set" ? input.value : undefined);
          registry = next.items; base = next.base;
          result = registry.find(item => item.id === input.id);
        } else if (name === "preferences.features.get") result = { settings: PREVIEW_FEATURE_SETTINGS };
        else if (name === "todo.backends.get") result = getPreviewTodoBackends(language.current);
        else throw new Error(`Unsupported acceptance operation: ${name}`);
        const requestId = String(Object.keys(commands).length);
        commands[requestId] = { status: "completed", result: { result } };
        return { requestId };
      },
      getState: () => ({ commands }),
      subscribe: () => () => {},
    } as unknown as StudioClient;
    return api;
  }, []);
  const capabilities = useMemo(() => ({ capabilities: ["settings.registry.read", "settings.value.set", "settings.override.clear", "preferences.features.get", "todo.backends.get"]
    .map(id => ({ id, grade: "stable" })) }) as ClientBootstrap["capabilityManifest"], []);
  useEffect(() => {
    // Controlled file leases use the same local fixture bytes as preview; no disk or Host access.
    const previous = window.ompStudioChrome;
    const urls = new Map<string, string>();
    window.ompStudioChrome = { files: {
      open: async () => {
        const blob = await previewFileBlob(previewFile("migration.png", "m3m4"));
        const url = URL.createObjectURL(blob!); urls.set(url, url);
        return { id: url, url };
      },
      release: async (id: string) => { URL.revokeObjectURL(id); urls.delete(id); },
      officeState: async () => previewOfficeState(),
      onOfficeState: () => () => {},
    } } as unknown as typeof window.ompStudioChrome;
    setFilesReady(true);
    return () => { for (const url of urls.values()) URL.revokeObjectURL(url); window.ompStudioChrome = previous; };
  }, []);
  const tools = useMemo<ToolView[]>(() => ["bash", "eval"].map(toolName => ({
    toolCallId: `m4-${toolName}`, parentToolCallId: "m4-parent", toolName, status: "failed", result: {
      type: "toolResult", toolCallId: `m4-${toolName}`, isError: true, data: { changes: [
        { tool: "write", mode: "execute", exitCode: 0, args: { path: `src/${toolName}.ts`, content: "landed content" }, inner: { resolvedPath: `src/${toolName}.ts` } },
        { tool: "edit", mode: "execute", exitCode: 0, args: { path: "src/gone.ts", op: "delete" }, inner: { path: "src/gone.ts", op: "delete", diff: "", diffOmitted: true } },
      ] },
    },
  })), []);
  return <main style={{ maxWidth: 1200, margin: "24px auto", padding: 24, display: "grid", gap: 24 }}>
    <header><h1>{zh ? "M3 / M4 设置与富文本验收" : "M3 / M4 settings and rich text checks"}</h1>
      {preview && marks ? <p className="small muted">{zh ? "演示数据" : "Demo data"}</p> : null}
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>{sources.map(source => <SourceBadge key={source} source={source} />)}</div>
    </header>
    <section className="page" style={{ height: 740, minWidth: 0 }}><div className="page-body">
      <SettingsPage client={harness} nativeContext={{ sessionId: "m3m4-controlled", available: true, capabilities }} onSetApprovalMode={() => {}} />
    </div></section>
    <section data-acceptance-atoms><h2>{zh ? "对话图片引用" : "Conversation image references"}</h2>
      {filesReady ? <MarkdownText preset="main-conversation" text="Review $$IMG1$$ before continuing." sessionId="m3m4-controlled" atomReferences={{ "$$IMG1$$": { token: "$$IMG1$$", sessionId: "m3m4-controlled", atom: { type: "image", n: 1, ref: 1, link: "/migration.png", dims: { w: 960, h: 600 } } } }} /> : null}
      <UserMessageBody text="User reference $$IMG1$$" richText={["User reference ", { type: "image", n: 1, ref: 1 }]} sessionId="m3m4-controlled" />
    </section>
    {tools.map(tool => <section key={tool.toolCallId}><h2>{tool.toolName} · ToolCommandDispatch</h2><ToolBody tool={tool} /></section>)}
  </main>;
}

function AccountHarness() {
  const { preview } = usePreviewMode();
  const [selected, setSelected] = useState("kiro");
  const context = {client, available: false};
  const auth = useModelAuth(context, preview, true);
  return <NativeModelAccessPane context={context} auth={auth} visible selected={selected} onSelect={setSelected} />;
}

function M5Elicitation({ interaction, form, onRespond }: {
  interaction: FormInteraction;
  form: ReturnType<typeof getPreviewFormShort>;
  onRespond: FormResponder;
}) {
  const { resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const readForm = useCallback(async () => form, [form]);
  const session = useFormSession(interaction, readForm);
  // Both fixture languages use the same field IDs and choice values.
  if (session.form && session.getMeta().phase !== "closed") session.form = form;
  const { interactionId, title, summary } = interaction;
  const items = useMemo<readonly QueuedDeckItem[]>(() => [{ kind: "form", id: interactionId, title, summary, session }], [interactionId, title, summary, session]);
  return <QueuedDeck items={items} demo={preview && marks}
    regionLabel={resolvedLanguage === "zh" ? "MCP 请求表单" : "MCP request form"}
    onFormRespond={(_item, decision, value) => onRespond(decision, value)} />;
}

function M5Harness() {
  const { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const language = useRef(zh); language.current = zh;
  const [snapshot, setSnapshot] = useState({ ...contractFixtures.bootstrap.snapshot!, sessionId: "m5-controlled" as never, model: { selector: PREVIEW_SPEED.model!, provider: "anthropic", id: "claude-opus-4.1", speed: "normal" as typeof PREVIEW_SPEED.selected } });
  const runtimeSnapshot = useRef(snapshot);
  const [previewSpeed, setPreviewSpeed] = useState<StudioSpeed>("normal");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [elicitation, setElicitation] = useState<"pending" | "accept" | "decline" | "cancel" | null>(null);
  const [elicitationId, setElicitationId] = useState(0);
  const [sourceLabel, setSourceLabel] = useState("");
  const [lastChildCommand, setLastChildCommand] = useState("");
  const [focusedAgent, setFocusedAgent] = useState<string | null>(null);
  const agentPanel = useRef<HTMLElement>(null);
  const child = useMemo(() => ({ agentId: "deps", displayName: "Dependencies", kind: "sub", status: "idle", generation: 1 }), []);
  const workspace = useMemo(() => ({
    store: { openFromDirectory: (_ref: unknown, title: string) => setSourceLabel(title) },
    slots: {}, snapLayer: null, titleRow: null,
  }) as unknown as WorkspaceContextValue, []);
  const harness = useMemo(() => {
    let schedules = scheduledPromptsPreview(false);
    let sampling = PREVIEW_SAMPLING;
    let accounts = PREVIEW_SESSION_OAUTH;
    let speed = PREVIEW_SPEED;
    let mcp = getPreviewMcpRuntime(false);
    let managed = createPreviewDrawerItems(false).filter((skill): skill is SkillPreview => skill.kind === "skill" && skill.learned === true);
    const receipts: Record<string, unknown> = {};
    const listeners = new Set<(event: ClientEvent) => void>();
    const snapshotEvent = contractFixtures.events.find(event => event.kind === "snapshot")!;
    const publishModel = (model: typeof snapshot.model) => {
      const selected = model.speed;
      speed = { ...speed, model: model.selector, selected, fastActive: selected === "fast" || selected === "ultrafast", slowEnabled: selected === "slow" };
      const next = { ...runtimeSnapshot.current, model };
      runtimeSnapshot.current = next;
      setSnapshot(next);
      for (const listener of listeners) listener({ ...snapshotEvent, snapshot: next });
    };
    const client = {
      query: async (name: string, input: Record<string, any>) => {
        if (name === "agent.peers.list") return previewHubPeers(false);
        if (name === "conversation.open") {
          const fixture = contractFixtures.queryResponses["conversation.open"];
          if (!fixture.ok) throw new Error(fixture.error.message);
          const conversationSessionId = "m5-controlled-child";
          return { ...fixture.result, target: { ...input.target, conversationSessionId }, page: { ...fixture.result.page, items: [], sessionId: conversationSessionId } };
        }
        if (name === "skills.get") {
          const skills = managed.map(skill => ({
            name: skill.name, desc: skill.desc, scope: skill.scope, sourceKind: "managed", sourceLabel: skill.src,
            enabled: true, hide: false, provenance: skill.provenance,
          }));
          return { skills, managedSkills: skills, plugins: [], warnings: [], generatedAt: new Date().toISOString() };
        }
        if (name === "mcp.get") return { servers: [], warnings: [], generatedAt: new Date().toISOString() };
        if (name === "commands.getManifest") {
          const fixture = contractFixtures.queryResponses["commands.getManifest"];
          return fixture.ok ? fixture.result : undefined;
        }
        return createPreviewModelConfig(false);
      },
      command: async (name: string, input: Record<string, any>) => {
        let result: unknown;
        if (name.startsWith("session.schedule.")) {
          if (name.endsWith("cancelAll")) schedules = { ...schedules, prompts: [] };
          if (name.endsWith("cancel")) schedules = { ...schedules, prompts: schedules.prompts.filter(row => row.id !== input.id) };
          if (name.endsWith("add")) schedules = { ...schedules, prompts: [...schedules.prompts, { id: Math.max(0, ...schedules.prompts.map(row => row.id)) + 1, text: input.text, dueAt: Date.now() + 60_000, createdAt: Date.now() }] };
          result = schedules;
        } else if (name.startsWith("session.sampling.")) {
          const key = input.parameter as "temperature" | "topP" | "topK";
          if (name.endsWith("set")) sampling = { ...sampling, [key]: { ...sampling[key], authored: input.value, effective: input.value ?? sampling[key].inherited } };
          result = sampling;
        } else if (name.startsWith("session.accounts.")) {
          if (!name.endsWith("list")) accounts = { ...accounts, accounts: accounts.accounts.map(row => ({ ...row, selection: name.endsWith("pin") && !name.endsWith("unpin") && row.credentialId === input.credentialId ? "pinned" : "available" })) };
          result = accounts;
        } else if (name === "session.model.set") {
          const choice = resolveModelSelector(input.selector, createPreviewModelConfig(false).availableModels);
          if (choice) {
            const tier = choice.speed ?? (choice.model.selector === speed.model ? speed.selected : "normal");
            publishModel({ selector: choice.model.selector, provider: choice.model.provider, id: choice.model.id, speed: tier });
          }
        } else if (name.startsWith("session.speed.")) {
          if (name.endsWith("set")) publishModel({ ...runtimeSnapshot.current.model, speed: input.speed });
          result = speed;
        } else if (name === "mcp.runtime.status") result = mcp;
        else if (name === "mcp.runtime.mount" || name === "mcp.runtime.unmount") {
          const servers = mcp.servers.filter(row => row.name !== input.name);
          if (name === "mcp.runtime.mount") {
            servers.push({ name: input.name, scope: "dynamic", state: "ready", availability: "connected", transport: input.config.type, tools: 0 });
          }
          mcp = { ...mcp, servers, total: servers.length };
        } else if (name === "mcp.runtime.restart") {
          mcp = { ...mcp, servers: mcp.servers.map(row => row.name === input.name
            ? { ...row, availability: "connected", state: "ready" } : row) };
        } else if (name === "skills.managed.delete") {
          managed = managed.filter(skill => skill.name !== input.name);
          result = { name: input.name, deleted: true };
        } else if (name === "skills.managed.list") {
          result = { skills: managed.map(skill => ({ name: skill.name, description: skill.desc, providerId: "omp-managed", provenance: skill.provenance })) };
        } else if (name === "session.skills.list") {
          result = { skills: managed.map(skill => ({ id: skill.name, name: skill.name, description: skill.desc, scope: skill.scope, source: skill.src, conflict: false })) };
        } else if (name === "agent.command.invoke") {
          setLastChildCommand(`${input.agentId} · /${input.command} ${input.args ?? ""}`);
          result = { ok: true, command: input.command, snapshot: child };
        } else if (name === "agent.view.focus") setFocusedAgent(input.agentId);
        else result = getPreviewAccountStatus(language.current);
        const requestId = String(Object.keys(receipts).length);
        receipts[requestId] = { status: "completed", result: { result } };
        return { requestId };
      },
      getState: () => ({ commands: receipts }),
      subscribe: ({ scope }: SubscriptionScope, listener: (event: ClientEvent) => void) => {
        if (scope === "all" || scope === "runtime") listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    } as unknown as StudioClient;
    return client;
  }, [child]);
  const capabilities = useMemo(() => ({ capabilities: [
    "session.schedule.list", "session.schedule.add", "session.schedule.cancel", "session.schedule.cancelAll",
    "session.accounts.oauth.list", "session.accounts.pin", "session.accounts.unpin", "accounts.status",
    "skills.managed.list", "skills.managed.delete", "mcp.runtime.status", "agent.command.invoke", "agent.view.focus",
  ].map(id => ({ id, grade: "stable" })) }) as ClientBootstrap["capabilityManifest"], []);
  useAgentViewFocus(agentPanel, harness, !preview, child.agentId);
  const form = useMemo(() => ({ ...getPreviewFormShort(zh), declinable: true }), [zh]);
  const interaction: FormInteraction | null = elicitation === "pending" ? {
    kind: "form", interactionId: `m5-elicitation-${elicitationId}` as never, sessionId: snapshot.sessionId,
    leaseGeneration: 1, title: zh ? "MCP 请求信息" : "MCP information request", summary: zh ? "检查输入和响应" : "Review the input and respond",
    timeoutMs: 12_000, declinable: true, fieldCount: form.fields.length, sectionCount: form.sections.length,
  } : null;

  return <WorkspaceContext.Provider value={workspace}><main style={{ maxWidth: 1000, margin: "24px auto", padding: 24, display: "grid", gap: 24 }}>
    <h1>{zh ? "M5 会话与能力验收" : "M5 session and capabilities checks"}</h1>
    {preview && marks ? <p className="small muted">{zh ? "演示数据" : "Demo data"}</p> : null}
    <ScheduledPromptsBar client={harness} sessionId={snapshot.sessionId} capabilities={capabilities} available pending={0} running={false} />
    <section className="card" style={{ position: "relative", padding: 16, minHeight: 80 }}>
      <ComposerModelPicker busy={false} preview={preview} previewSpeed={previewSpeed} onPreviewSpeedChange={setPreviewSpeed}
        client={harness} snapshot={snapshot} can={() => true} onRun={async (name, input) => { await harness.command(name, input); return true; }} />
      <ComposerSpeedControl client={harness} sessionId={snapshot.sessionId} modelSelector={snapshot.model.selector}
        previewSelected={previewSpeed} onPreviewChange={setPreviewSpeed} available />
    </section>
    <AccountStatusPane client={harness} sessionId={snapshot.sessionId} capabilities={capabilities} standalone />
    <McpRuntimePane client={harness} sessionId={snapshot.sessionId} available dynamicAvailable />
    <section className="harness-elicitation">
      <button className="btn small outline" onClick={() => { setElicitationId(id => id + 1); setElicitation("pending"); }}>
        {zh ? "发起 MCP 表单" : "Start MCP elicitation"}
      </button>
      {interaction ? <M5Elicitation key={elicitationId} interaction={interaction} form={form}
        onRespond={async (decision, value) => {
          setElicitation(decision === "submit" ? "accept" : value && typeof value === "object" && "action" in value && value.action === "decline" ? "decline" : "cancel");
          return true;
        }} /> : null}
      {elicitation && elicitation !== "pending" ? <output aria-label={zh ? "表单结果" : "Elicitation result"}>{elicitation}</output> : null}
    </section>
    <CapabilitiesPage client={harness} sessionId={snapshot.sessionId} capabilities={capabilities} runtimeAvailable />
    <button className="btn small outline" onClick={() => setDrawerOpen(true)}>{zh ? "打开技能抽屉" : "Open skills drawer"}</button>
    <SkillsDrawer open={drawerOpen} client={harness} runtimeSessionId={snapshot.sessionId} managedSkillsAvailable onClose={() => setDrawerOpen(false)} />
    {sourceLabel ? <output aria-label={zh ? "来源会话" : "Source session"}>{sourceLabel}</output> : null}
    <section ref={agentPanel} aria-label={zh ? "子代理对话" : "Subagent conversation"}>
      <h2>{child.displayName}</h2>
      <SubagentConversationPane client={harness} sendClient={harness} preview={preview} previewComposer
        target={child} agents={[child]} runtimeConnected canSend parentSessionId={snapshot.sessionId} liveSessionId={snapshot.sessionId} />
      <AgentPeersPane client={harness} available sessionId={snapshot.sessionId} />
      {lastChildCommand ? <output aria-label={zh ? "子代理命令" : "Subagent command"}>{lastChildCommand}</output> : null}
      {focusedAgent ? <output aria-label={zh ? "当前焦点" : "Focused agent"}>{focusedAgent}</output> : null}
    </section>
  </main></WorkspaceContext.Provider>;
}

function Surface() {
  const { store, layout } = useDock();
  const [answer, setAnswer] = useState<DeckAskAnswer>({ picked: ["保留", "压缩"], custom: "", note: "只压缩旧日志", noteOption: "压缩" });
  const [result, setResult] = useState("");
  const view = approvalFromInteraction({ kind: "approval", interactionId: "qa", sessionId: "qa", leaseGeneration: 1, title: "受限目录操作", approvalType: "read", detail: { source: "restriction", path: "private/credentials", reason: "每次都需批准" } } as never);
  if (new URLSearchParams(location.search).get("surface") === "195") return <Surface195Harness client={client} />;
  if (new URLSearchParams(location.search).get("surface") === "m5") return <M5Harness />;
  if (new URLSearchParams(location.search).get("surface") === "m6") return <M6MigrationHarness />;
  if (new URLSearchParams(location.search).get("surface") === "composer") return <ComposerMigrationHarness />;
  if (new URLSearchParams(location.search).get("surface") === "m3m4") return <M3M4Harness />;
  if (new URLSearchParams(location.search).get("surface") === "accounts") return <main><AccountHarness /><AccountStatusPane standalone client={client} available={false} /><LiveAudioPane client={client} available={false} /><TokenUsagePanel telemetry={null} view={undefined} onOpenCounter={() => {}} onClose={() => {}} /></main>;
  if (new URLSearchParams(location.search).get("surface") === "19") return <main style={{ padding: 24, display: "grid", gap: 24 }}>
    <DisassemblerPane client={client} available={false} /><PlanCard title="PLAN.md" body={"## Scope\n\nInspect the binary header."} onAction={() => {}} />
  </main>;
  return <main className="adaptive-workbench" style={{ padding: 24, minHeight: "100vh", display: "grid", gap: 24 }}>
    <h1>OMP 18.13.2 · 隔离迁移验收</h1><p>以下控件使用正式组件与预览 fixture；不连接 Host、不写真实配置、不调用模型。</p>
    <button className="btn outline" onClick={() => store.dispatch({ type: "open", panel: "context-viewer" })}>打开上下文查看器</button><DockPanel id="context-viewer">{visibility => <ContextInspector client={client} sessionId="demo-context" opened={!!locatePanel(layout, "context-viewer")} width={visibility.width} height={visibility.height} />}</DockPanel><DockFloatingLayer />
    <ResumeScopePane client={client} />
    <AdvisorConfigPane client={client} visible />
    <LocalFilesPane client={client} available={false} />
    <DictationDemo />
    <SessionBudgetPane available={false} />
    <FeatureSettingsPane group="permissions" visible />
    <FeatureSettingsPane group="interaction" visible />
    <FeatureSettingsPane group="context" visible />
    <FeatureSettingsPane group="voice" visible />
    <section className="deck"><h2>多选备注归属</h2><AskBody question={{ id: "q", question: "本次处理哪些内容？", multi: true, acceptImages: false, options: [{ label: "保留" }, { label: "压缩" }] }} answer={answer} onPick={label => setAnswer(current => ({ ...current, picked: current.picked.includes(label) ? current.picked.filter(value => value !== label) : [...current.picked, label] }))} onCustom={custom => setAnswer(current => ({ ...current, custom }))} onPatch={patch => setAnswer(current => ({ ...current, ...patch }))} onSubmit={() => setResult(JSON.stringify(submitAskValue([{ id: "q", question: "Q", options: [], multiple: true }], { q: answer })))} /><button className="btn" onClick={() => setResult(JSON.stringify(submitAskValue([{ id: "q", question: "Q", options: [], multiple: true }], { q: answer })))}>显示提交内容</button><pre aria-label="提交结果">{result}</pre></section>
    <ApprovalCard view={view} demo onAllow={() => setResult("本次批准")} onAlways={() => setResult("不应出现")} onDeny={() => setResult("已拒绝")} />
  </main>;
}
const mounted = createRoot(document.getElementById("root")!);
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
function Harness() {
  const [language, setLanguage] = useState<"zh" | "en">(() => new URLSearchParams(location.search).get("lang") === "en" ? "en" : "zh");
  const [dock] = useState(() => new DockStore(null));
  const preview = new URLSearchParams(location.search).get("preview") === "1";
  return <I18nProvider forcedLanguage={language}>
    <button type="button" className="btn small outline harness-language" onClick={() => setLanguage(old => old === "zh" ? "en" : "zh")}>
      {language === "zh" ? "English" : "中文"}
    </button>
    <PreviewModeProvider switchEnabled={preview}>
      <BackgroundProvider preview={preview} theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><DockProvider definitions={WORKBENCH_PANELS} store={dock}>
        {["m3m4", "m5", "m6", "195"].includes(new URLSearchParams(location.search).get("surface") ?? "") ? <MigrationDraft /> : null}
        <Surface />
      </DockProvider></BackgroundProvider>
    </PreviewModeProvider>
  </I18nProvider>;
}
mounted.render(<Harness />);
import.meta.hot?.dispose(() => mounted.unmount());
