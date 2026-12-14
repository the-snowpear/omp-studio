import { useEffect, useMemo, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { SessionBranchComparison, SessionBranchGraph, SessionRewindExecuteInput, SessionRewindPreview } from "@omp-studio/studio-protocol";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { hostErrorMessage, waitReceipt } from "../../hostError";
import { R195Dialog } from "../../client/R195Dialog";
import { DemoMark, UpgradeNotice, useRuntime195 } from "../../client/Runtime195Context";
import { usePreviewPath } from "../../preview/usePreviewHistory";
import { previewBranchComparison, previewBranchGraph, previewSidebarGraph } from "../../preview/runtime195Preview";
import { branchRows, forkPoints, granularitiesFor, rewindTarget } from "./branchModel";
import { BranchTree } from "./BranchTree";
import { BranchCompare } from "./BranchCompare";
import { RewindOptionsPanel, type RewindChoices } from "./RewindOptionsPanel";
import "./branchMap.css";

type Mode = "detail" | "compare" | "rewind";

/**
 * `/tree` and Alt+B: the session's branch map. The Branches tree sits on the
 * left (a drawer on narrow windows); the right side shows the chosen node,
 * compares the branches out of a fork, or sets up a fine-grained rewind.
 */
export function BranchMapDialog({ client, sessionId, preview, marks, streaming, initialTargetId, initialMode, onExecute, onClose, onRewound, onOpenSession }: {
  client: StudioClient;
  sessionId: string | undefined;
  preview: boolean;
  marks: boolean;
  streaming: boolean;
  initialTargetId?: string | undefined;
  initialMode?: "compare" | "rewind" | undefined;
  onExecute?: (input: SessionRewindExecuteInput) => Promise<void>;
  onClose: () => void;
  onRewound: () => void;
  onOpenSession?: (sessionId: string) => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const runtime = useRuntime195();
  const supported = preview || runtime.has("session.tree.graph");
  const rewindSupported = preview || runtime.has("session.rewind.fineGrained");
  const [snapshot, setGraph] = useState<SessionBranchGraph>();
  const [startedAt] = useState(Date.now);
  const { leaf } = usePreviewPath(preview && !!initialMode, zh);
  const graph = useMemo(() => !preview ? snapshot : initialMode
    ? previewSidebarGraph(zh, leaf ?? undefined) : previewBranchGraph(startedAt, zh), [preview, initialMode, startedAt, zh, snapshot, leaf]);
  const [error, setError] = useState("");
  const [selectedId, setSelectedId] = useState<string>();
  const [mode, setMode] = useState<Mode>("detail");
  const [treeOpen, setTreeOpen] = useState(false);
  const [remoteComparison, setComparison] = useState<SessionBranchComparison>();
  const forkPointId = mode === "compare" ? selectedId : undefined;
  const comparison = useMemo(() => preview && forkPointId
    ? previewBranchComparison(forkPointId, startedAt, zh)
    : remoteComparison, [preview, forkPointId, startedAt, zh, remoteComparison]);
  const [comparing, setComparing] = useState(false);
  const [rewindPreview, setRewindPreview] = useState<SessionRewindPreview>();
  const [previewing, setPreviewing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState<RewindChoices>({ granularity: "turn", stopInFlight: true, summarizeBranch: false, summaryInstructions: "", reopenAsk: true, restoreFiles: true });

  useEffect(() => {
    if (!supported) return;
    setComparison(undefined); setMode("detail"); setGraph(undefined);
    let alive = true;
    setError("");
    const focus = (result: SessionBranchGraph) => {
      const target = result.nodes.find(node => node.id === initialTargetId || node.messageId === initialTargetId);
      if (initialMode && !target) {
        setSelectedId(undefined);
        setError(t("sidebar.pathUnavailable"));
        return;
      }
      if (initialMode === "compare" && target) {
        const byId = new Map(result.nodes.map(node => [node.id, node]));
        let point = target;
        const seen = new Set<string>();
        while (point.parentId && !seen.has(point.id)) {
          seen.add(point.id);
          const parent = byId.get(point.parentId);
          if (!parent) break;
          point = parent;
          if (point.branchCount > 1) break;
        }
        setSelectedId(point.branchCount > 1 ? point.id : "root");
        setMode("compare");
        return;
      }
      setSelectedId(target?.id ?? result.activeLeafId ?? result.nodes.at(-1)?.id);
      if (initialMode === "rewind" && target && !target.ownerSessionId && target.id !== result.activeLeafId && rewindSupported && result.supportsFineGrainedRewind) {
        setChoices(current => ({ ...current, granularity: granularitiesFor(target, true)[0] ?? "message" }));
        setMode("rewind");
      }
    };
    if (preview) {
      if (graph) focus(graph);
      return;
    }
    if (!sessionId) return;
    void client.query("session.tree.graph", { sessionId }).then(value => {
      if (!alive) return;
      const result = value as SessionBranchGraph;
      setGraph(result);
      focus(result);
    }, cause => { if (alive) setError(hostErrorMessage(cause, t("r195.branch.loadFailed"))); });
    return () => { alive = false; };
    // Localized fixture labels change independently of the current selection.
  }, [client, preview, sessionId, supported, initialTargetId, initialMode]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = useMemo(() => graph ? branchRows(graph) : [], [graph]);
  const forks = useMemo(() => graph ? forkPoints(graph) : [], [graph]);
  const node = graph?.nodes.find(item => item.id === selectedId);
  const openSessionId = node?.ownerSessionId ?? node?.forkedSessionIds?.[0];
  const granularities = useMemo(() => node && graph ? granularitiesFor(node, graph.supportsFineGrainedRewind) : [], [node, graph]);
  const isLeaf = node !== undefined && node.id === graph?.activeLeafId;

  const select = (id: string) => { setSelectedId(id); setMode("detail"); setTreeOpen(false); setComparison(undefined); setRewindPreview(undefined); };
  const activate = (id = selectedId) => {
    const target = graph?.nodes.find(item => item.id === id);
    if (target?.ownerSessionId) {
      if (!preview) onOpenSession?.(target.ownerSessionId);
      return;
    }
    if (!rewindSupported || !target || !graph?.supportsFineGrainedRewind || target.id === graph.activeLeafId) return;
    setSelectedId(target.id);
    setChoices(current => ({ ...current, granularity: granularitiesFor(target, graph.supportsFineGrainedRewind)[0] ?? "turn" }));
    setMode("rewind"); setTreeOpen(false);
  };
  const compare = (id = selectedId) => {
    if (!id) return;
    setSelectedId(id); setMode("compare"); setTreeOpen(false); setError("");
  };

  useEffect(() => {
    if (preview || !forkPointId || !sessionId) return;
    let alive = true;
    setComparing(true);
    setComparison(undefined);
    void client.query("session.tree.compare", { sessionId, forkPointId }).then(value => {
      if (alive) setComparison(value as SessionBranchComparison);
    }, cause => {
      if (alive) setError(hostErrorMessage(cause, t("r195.branch.compareFailed")));
    }).finally(() => { if (alive) setComparing(false); });
    return () => { alive = false; };
  }, [client, preview, sessionId, forkPointId]);

  // Rewind impact follows the options; a short debounce keeps typing in the summary note cheap.
  useEffect(() => {
    if (mode !== "rewind" || !node || !graph) return;
    let alive = true;
    setError(""); setRewindPreview(undefined);
    setPreviewing(true);
    const options = {
      ...rewindTarget(node, choices.granularity),
      ...(streaming ? { stopInFlight: choices.stopInFlight } : {}),
      summarizeBranch: choices.summarizeBranch,
      ...(choices.summarizeBranch && choices.summaryInstructions.trim() ? { summaryInstructions: choices.summaryInstructions.trim() } : {}),
      ...(node.hasAskForm ? { reopenAsk: choices.reopenAsk } : {}),
    };
    const timer = window.setTimeout(() => {
      const load = preview
        ? Promise.resolve(fakeRewindPreview(graph, node.id, options))
        : client.query("session.rewind.preview", { sessionId: sessionId!, ...options }) as Promise<SessionRewindPreview>;
      void load.then(value => { if (alive) { setRewindPreview(value); setPreviewing(false); } },
        cause => { if (alive) { setPreviewing(false); setError(hostErrorMessage(cause, t("r195.branch.previewFailed"))); } });
    }, preview ? 220 : 260);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [mode, node, graph, choices.granularity, choices.stopInFlight, choices.summarizeBranch, choices.summaryInstructions, choices.reopenAsk, preview, client, sessionId, streaming]); // eslint-disable-line react-hooks/exhaustive-deps

  const execute = async () => {
    if (!rewindSupported || !node || !rewindPreview || busy || previewing) return;
    setBusy(true); setError("");
    try {
      if (!preview) {
        const clean = rewindPreview.files.filter(file => file.status === "clean").map(file => file.path);
        const restore = choices.restoreFiles && clean.length > 0;
        const operation: SessionRewindExecuteInput = {
          ...rewindTarget(node, choices.granularity),
          ...(streaming ? { stopInFlight: choices.stopInFlight } : {}),
          summarizeBranch: choices.summarizeBranch,
          ...(choices.summarizeBranch && choices.summaryInstructions.trim() ? { summaryInstructions: choices.summaryInstructions.trim() } : {}),
          ...(node.hasAskForm ? { reopenAsk: choices.reopenAsk } : {}),
          restoreFiles: restore, ...(restore ? { selectedPaths: clean } : {}), previewToken: rewindPreview.previewToken,
        };
        if (onExecute) await onExecute(operation);
        else {
          const handle = await client.command("session.rewind.execute", operation);
          await waitReceipt(client, handle.requestId, 30_000);
        }
      }
      onRewound();
      onClose();
    } catch (cause) { setError(hostErrorMessage(cause, t("r195.branch.rewindFailed"))); }
    finally { setBusy(false); }
  };

  const footer = mode === "rewind" ? <>
    <button type="button" className="btn ghost" onClick={() => setMode("detail")} disabled={busy}>{t("common.cancel")}</button>
    <button type="button" className="btn primary" onClick={() => void execute()} disabled={busy || previewing || !rewindPreview}>
      {busy ? t("r195.branch.rewinding") : t("r195.branch.rewindConfirm")}
    </button>
  </> : <button type="button" className="btn ghost" onClick={onClose}>{t("common.close")}</button>;

  return <R195Dialog wide kicker={t("r195.branch.kicker")} title={t("r195.branch.title")} className="bm-dialog" onClose={onClose} busy={busy} footer={footer}>
    {!supported ? <UpgradeNotice /> : <div className={`bm-layout${treeOpen ? " tree-open" : ""}`}>
      <div className="bm-toolbar">
        <button type="button" className="btn small ghost bm-drawer-toggle" aria-expanded={treeOpen} onClick={() => setTreeOpen(value => !value)}>
          <Icon name="branch" extra="sm" />{t("r195.branch.tree")}
        </button>
        {forks.length ? <div className="bm-forks" role="group" aria-label={t("r195.branch.forks")}>
          <span className="muted small">{t("r195.branch.forks")}</span>
          {forks.map(fork => <button key={fork.id} type="button" className={`bm-fork-chip${fork.id === selectedId ? " active" : ""}`} onClick={() => compare(fork.id)}>
            <Icon name="fork" extra="xs" /><span>{fork.toolName ?? fork.label}</span><span className="muted">{fork.branchCount}</span>
          </button>)}
        </div> : null}
        <DemoMark marks={preview && marks} />
        {graph?.emptyBranchesFiltered ? <span className="muted small bm-filtered">{t("r195.branch.filtered", { count: graph.emptyBranchesFiltered })}</span> : null}
      </div>
      <aside className="bm-side">
        {graph ? <BranchTree rows={rows} selectedId={selectedId} onSelect={select} onActivate={activate} />
          : !error ? <div className="bm-tree-skeleton" aria-busy="true">{Array.from({ length: 7 }, (_, index) => <span key={index} />)}</div> : null}
        <p className="bm-keys muted small">{!node?.ownerSessionId ? t("r195.branch.keys")
          : !preview && onOpenSession ? t("r195.branch.ownerKeys") : t("r195.branch.forkedSession")}</p>
      </aside>
      <section className="bm-main" aria-live="polite">
        {error ? <p className="r195-error" role="alert">{error}</p> : null}
        {mode === "compare" ? (!preview && comparing ? <div className="bm-tree-skeleton" aria-busy="true"><span /><span /><span /></div>
          : comparison ? <BranchCompare comparison={comparison} activeLeafId={graph?.activeLeafId ?? null} {...(onOpenSession ? { onOpenSession } : {})} /> : null)
          : !node ? null : mode === "rewind" ? <>
            <h3 className="bm-node-title">{t("r195.branch.rewindTo", { label: node.toolName ?? node.label })}</h3>
            <p className="bm-node-preview">{node.preview}</p>
            <RewindOptionsPanel node={node} granularities={granularities} choices={choices} onChange={setChoices} preview={rewindPreview} loading={previewing} streaming={streaming} />
          </> : <>
            <div className="bm-node-head">
              <h3 className="bm-node-title">{node.toolName ?? node.label}</h3>
              <span className="muted small">{new Date(node.createdAt).toLocaleString(zh ? "zh-CN" : "en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
              {node.onActivePath ? <span className="r195-pill blue">{t("r195.branch.onPath")}</span> : <span className="r195-pill">{t("r195.branch.offPath")}</span>}
            </div>
            <p className="bm-node-preview">{node.preview}</p>
            <div className="bm-actions">
              {!node.ownerSessionId ? <button type="button" className="btn small" disabled={isLeaf || !rewindSupported || !graph?.supportsFineGrainedRewind} data-tip={!rewindSupported ? t("r195.common.upgradeRequired") : isLeaf ? t("r195.branch.isLeaf") : undefined} onClick={() => activate()}>
                <Icon name="rewind" extra="sm" />{t("r195.branch.rewindHere")}
              </button> : null}
              <button type="button" className="btn small ghost" disabled={node.branchCount < 2} data-tip={node.branchCount < 2 ? t("r195.branch.noFork") : undefined} onClick={() => compare()}>
                <Icon name="columns" extra="sm" />{t("r195.branch.compare")}
              </button>
              {openSessionId && !preview && onOpenSession ? <button type="button" className="btn small ghost" onClick={() => onOpenSession(openSessionId)}>
                <Icon name="external" extra="sm" />{node.ownerSessionId ? t("r195.branch.openOwner") : t("r195.branch.openFork")}
              </button> : null}
            </div>
          </>}
      </section>
    </div>}
  </R195Dialog>;
}

/** Local stand-in for `session.rewind.preview` on the demo map; real mode never uses it. */
function fakeRewindPreview(graph: SessionBranchGraph, targetId: string, options: ReturnType<typeof rewindTarget>): SessionRewindPreview {
  const path = graph.nodes.filter(node => node.onActivePath);
  const index = path.findIndex(node => node.id === targetId);
  const dropped = index < 0 ? path.length : path.length - index - 1;
  return {
    ...options, targetId: options.targetId, previousLeafId: graph.activeLeafId, newLeafId: targetId,
    droppedTurns: Math.max(1, Math.ceil(dropped / 3)), droppedMessages: Math.max(1, dropped),
    droppedTurnIds: [], hasUntrackedShellCommands: dropped > 3, approximate: false, previewToken: "preview",
    files: dropped > 2 ? [
      { path: "src/composer/editorDom.ts", action: "restore", status: "clean", added: 0, removed: 38 },
      { path: "src/composer/commandFrecency.ts", action: "delete", status: "clean", added: 0, removed: 61 },
      { path: "src/composer/ChipComposer.tsx", action: "restore", status: "conflict", added: 4, removed: 52, reason: "Edited after this point" },
    ] : [],
  };
}
