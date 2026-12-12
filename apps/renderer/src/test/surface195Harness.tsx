/**
 * `?surface=195` — dev acceptance page for the OMP v19.5.0 frontend.
 * Real components with the typed contract client. `?preview=1` reads fixtures,
 * `&marks=off` hides every demo mark, `&runtime=old` (or the in-page switch)
 * simulates a Runtime older than 19.5.0, `&lang=en` starts in English.
 */
import { useMemo, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import { Runtime195Provider, UpgradeNotice } from "../client/Runtime195Context";
import { resolveRuntimeCapabilities } from "../client/runtimeCapabilities";
import { useNow } from "../client/useNow";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { SessionCapabilitiesBar } from "../workbench/SessionCapabilitiesBar";
import { ConversationBackgroundJobStrip } from "../conversation/ConversationBackgroundJobStrip";
import { WorkTapeDetailsView } from "../conversation/WorkTapeDetailsView";
import { RequestStallDetails } from "../conversation/RequestStallDetails";
import { LocalHandoffDialog } from "../conversation/LocalHandoffDialog";
import { MoveSessionDialog } from "../conversation/MoveSessionDialog";
import { BranchMapDialog } from "../conversation/rewind/BranchMapDialog";
import { TanPanel } from "../tan/TanPanel";
import type { TanActions } from "../tan/TanCard";
import { RequestDebugPanel } from "../diagnostics/RequestDebugPanel";
import { PerfDiagnosticsPane } from "../diagnostics/PerfDiagnosticsPane";
import { ExtensionLayersPane } from "../capabilities/ExtensionLayersPane";
import { SubagentRuntimeSections, SubagentSourceBadges } from "../agents/SubagentRuntime195";
import { HistoryBranchList, HistoryBranchToggle, useBranchFold } from "../history/HistoryBranchFold";
import { ModelFrontierChart } from "../models/ModelFrontierChart";
import { createPreviewModelConfig } from "../preview/modelConfigFixtures";
import { getPreviewDockAgents } from "../preview/agentDockPreview";
import { PREVIEW_195_THREAD, previewBackgroundJobs, previewRequestStall, previewSessionCapabilities, previewTans, previewWorkTape } from "../preview/runtime195Preview";
import { getPreviewHistory } from "../preview/fixtures";
import "../agents/agents.css";
import "./surface195Harness.css";

const SESSION = "harness-195";
const NOOP_TAN: TanActions = { followUp: async () => undefined, abort: async () => undefined };

export function Surface195Harness({ client }: { client: StudioClient }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  // Preview answers every capability, so the older-Runtime simulation applies to real mode only.
  const [oldRequested, setOld] = useState(() => new URLSearchParams(location.search).get("runtime") === "old");
  const old = oldRequested && !preview;
  const [draft, setDraft] = useState("");
  const [event, setEvent] = useState("");
  const [dialog, setDialog] = useState<"branch" | "handoff" | "move" | null>(null);
  const now = useNow(true, 1000);
  const version = old ? "19.2.0" : "19.5.0";
  const capabilities = useMemo(() => resolveRuntimeCapabilities({ version, preview }), [version, preview]);
  const demo = preview;
  const agents = useMemo(() => demo ? getPreviewDockAgents(zh).filter(agent => agent.sharedContext || agent.source === "extension" || agent.retry) : [], [demo, zh]);
  const tan = demo ? Object.values(previewTans(now))[0] : undefined;
  const history = useMemo(() => demo ? getPreviewHistory(zh).find(row => (row.branches?.length ?? 0) > 1) : undefined, [demo, zh]);
  const fold = useBranchFold();
  const providers = useMemo(() => demo ? createPreviewModelConfig(zh).providers : [], [demo, zh]);
  const unsupported = !capabilities.runtime195;
  const blank = unsupported ? <UpgradeNotice compact /> : <p className="s195-blank muted small">{t("r195.harness.noSession")}</p>;
  const say = (text: string) => setEvent(text);

  return <Runtime195Provider value={capabilities}>
    <main className="s195 adaptive-workbench">
      <header className="s195-head">
        <div className="s195-title"><h1>{t("r195.harness.title")}</h1>{marks ? <p className="muted small">{t("r195.harness.intro")}</p> : null}</div>
        <div className="s195-modes">
          {/* `&marks=off` reads fixtures but presents the page as the product would, so the mode pill goes too. */}
          {marks ? <span className={`r195-pill ${preview ? "blue" : "green"}`}>{preview ? t("r195.harness.modePreview") : t("r195.harness.modeReal")}</span> : null}
          <span className="r195-pill gray">{t("r195.harness.runtimeVersion", { version })}</span>
          {!preview ? <label className="s195-switch"><input type="checkbox" checked={old} onChange={event => setOld(event.target.checked)} />{t("r195.harness.oldRuntime")}</label> : null}
        </div>
        <label className="s195-draft"><span className="small muted">{t("r195.harness.draft")}</span><input value={draft} onChange={event => setDraft(event.target.value)} /></label>
        {event ? <output className="small muted">{t("r195.harness.event", { text: event })}</output> : null}
      </header>

      <section className="s195-sec"><h2>{t("r195.harness.secCaps")}</h2>
        {demo ? <SessionCapabilitiesBar capabilities={previewSessionCapabilities(PREVIEW_195_THREAD)} onFocus={target => say(String(target))} />
          : <SessionCapabilitiesBar capabilities={undefined} browserFallback={{ pageCount: 1, agentActive: false, title: "docs" }} onFocus={target => say(String(target))} />}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secJobs")}</h2>
        {demo ? <>
          <ConversationBackgroundJobStrip jobs={previewBackgroundJobs(now)} now={now} canCancel onFocus={() => say("focus")} onInspect={id => say(id)} onCancel={job => say(job.jobId)} />
          <WorkTapeDetailsView tape={previewWorkTape()} defaultOpen />
        </> : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secStall")}</h2>
        {demo ? <RequestStallDetails stall={previewRequestStall(now)} now={now} demo marks={marks} canRetry onOpenDebug={() => say("debug")} onAbortAndRetry={async () => say("retry")} /> : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secTan")}</h2>
        {unsupported ? <UpgradeNotice /> : tan ? <TanPanel live={tan} now={now} actions={NOOP_TAN} demo marks={marks} /> : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secSub")}</h2>
        {agents.length ? agents.map(agent => <article key={agent.agentId} className="s195-agent">
          <div className="s195-agent-head"><strong>{agent.displayName ?? agent.agentId}</strong><SubagentSourceBadges agent={agent} /></div>
          <SubagentRuntimeSections agent={agent} />
        </article>) : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secBranch")}</h2>
        {unsupported ? <UpgradeNotice /> : <div className="s195-actions">
          <button type="button" className="btn small outline" onClick={() => setDialog("branch")}>{t("r195.harness.openBranchMap")}</button>
          <button type="button" className="btn small outline" onClick={() => setDialog("handoff")}>{t("r195.harness.openHandoff")}</button>
          <button type="button" className="btn small outline" onClick={() => setDialog("move")}>{t("r195.harness.openMove")}</button>
        </div>}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secHistory")}</h2>
        {history?.branches ? <div className="s195-history">
          <div className="s195-history-row"><span>{history.title}</span><HistoryBranchToggle count={history.branches.length} open={fold.open} controls={fold.id} onToggle={fold.toggle} /></div>
          {fold.open ? <HistoryBranchList id={fold.id} branches={history.branches} onOpen={branch => say(branch.branchId)} /> : null}
        </div> : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secFrontier")}</h2>
        {providers.length ? <ModelFrontierChart providers={providers} onPick={say} /> : blank}
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secDebug")}</h2>
        <RequestDebugPanel client={client} sessionId={SESSION} preview={demo} marks={marks} available={!unsupported} visible />
      </section>

      <section className="s195-sec"><h2>{t("r195.harness.secExt")}</h2><ExtensionLayersPane client={client} sessionId={SESSION} visible /></section>
      <section className="s195-sec"><h2>{t("r195.harness.secPerf")}</h2><PerfDiagnosticsPane client={client} sessionId={SESSION} visible framed={false} /></section>

      {dialog === "branch" ? <BranchMapDialog client={client} sessionId={SESSION} preview={demo} marks={marks} streaming={false} onClose={() => setDialog(null)} onRewound={() => say("rewound")} onOpenSession={say} /> : null}
      {dialog === "handoff" ? <LocalHandoffDialog client={client} sessionId={SESSION} preview={demo} marks={marks} onClose={() => setDialog(null)} onHandedOff={say} /> : null}
      {dialog === "move" ? <MoveSessionDialog client={client} sessionId={SESSION} currentCwd="/work/omp-web" preview={demo} marks={marks} onClose={() => setDialog(null)} onMoved={cwd => say(cwd)} /> : null}
    </main>
  </Runtime195Provider>;
}
