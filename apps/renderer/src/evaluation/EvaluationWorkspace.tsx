import { ArchiveActivityPane } from "../history/ArchiveExplorer";
// The archive pane is shared with History; its styles ship with that page, so load them here too.
import "../history/archive.css";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useCallback, useEffect, useRef, useState, type AnimationEvent, type CSSProperties } from "react";
import type {
  ClientBootstrap,
  ClientInteraction,
  CommandInput,
  CommandResult,
  StudioClient,
} from "@omp-studio/client-contract";
import type {
  EvaluationKind,
  EvaluationSpec,
  EvaluationRecord,
  EvaluationPlan,
  EvaluationContext,
  EvaluationResultPage,
  EvaluationControlInput,
  EvaluationExportInput,
} from "@omp-studio/studio-protocol";
import {
  WorkspaceDialog,
  WorkspaceStatus,
} from "../workspaces/Workspace";
import { PageTabBar } from "../PageTabBar";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { InteractionDeck } from "../InteractionDeck";
import { Icon, type IconName } from "../icons";
import { EvaluationConfig } from "./EvaluationConfig";
import { startEvaluationPolling } from "./evaluationPolling";
import { EvaluationResults, EvaluationComparison, ModelBadge, ProgressRing } from "./EvaluationResults";
import {
  evaluationNames,
  evaluationDescriptions,
  EVALUATION_KINDS,
  emptyEvaluation,
  asObject,
} from "./model";
import {
  EVALUATION_PREVIEW_CONTEXT,
  previewEvaluationRecords,
  previewEvaluation,
  previewEvaluationPlan,
  previewEvaluationRows,
} from "../preview/evaluationPreview";
import "./evaluation.css";

type EvaluationCommand =
  | "evaluations.prepare"
  | "evaluations.start"
  | "evaluations.control"
  | "evaluations.export"
  | "evaluations.respond"
  | "evaluations.openWorkspace";
type ViewRecord = EvaluationRecord & { clientInteraction?: ClientInteraction };
type CSSVars = CSSProperties & Record<`--${string}`, string | number>;
type RunTone = "accent" | "green" | "amber" | "red" | "neutral";

/** One glyph per evaluation kind: the tab, the page title and the run card share it. */
const KIND_ICONS: Record<EvaluationKind, IconName> = {
  benchmark: "zap",
  instruction: "tool-list",
  "wm-bench": "brain",
  "size-bench": "layers",
  judgment: "check",
  ratchet: "rotate",
};

const EVALUATION_ERRORS = {
  context: ["评测工作区不可用", "Evaluation workspace unavailable"],
  read: ["无法读取评测", "Cannot read evaluation"],
  history: ["无法读取历史记录", "Cannot read history"],
  reconnect: ["无法重新连接", "Cannot reconnect"],
} satisfies Readonly<Record<string, readonly [string, string]>>;

function LazyJsonDetails({
  summary,
  getValue,
}: {
  summary: string;
  getValue: () => unknown;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="eval-advanced"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary>{summary}</summary>
      {open ? <pre>{JSON.stringify(getValue(), null, 2)}</pre> : null}
    </details>
  );
}
export function EvaluationPage({
  client,
  workspaceId,
  sessionId,
  onOpenModels,
  onOpenDiagnostics,
  intent,
}: {
  client: StudioClient;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
  intent?: { id: string; kind: EvaluationKind } | undefined;
  onOpenModels?(): void;
  onOpenDiagnostics?(): void;
}) {
  const executionTarget = useExecutionTarget();
  const { preview, marks } = usePreviewMode(),
    { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh",
    previewLocale = preview ? resolvedLanguage : "",
    t = (cn: string, en: string) => (zh ? cn : en);
  const names = evaluationNames(zh),
    descriptions = evaluationDescriptions(zh);
  const [tab, setTab] = useState<EvaluationKind>(() => intent?.kind ?? "benchmark"),
    [context, setContext] = useState<EvaluationContext>();
  const [archiveActivity, setArchiveActivity] = useState(false);
  const [records, setRecords] = useState<EvaluationRecord[]>([]),
    [selected, setSelected] = useState<string | undefined>(() => intent?.id);
  const [record, setRecord] = useState<ViewRecord>(),
    [page, setPage] = useState<EvaluationResultPage>();
  const [offset, setOffset] = useState(0),
    [history, setHistory] = useState(false),
    [search, setSearch] = useState("");
  const [historyRows, setHistoryRows] = useState<EvaluationRecord[]>([]),
    [historyTotal, setHistoryTotal] = useState(0),
    [historyOffset, setHistoryOffset] = useState(0);
  const [compare, setCompare] = useState<EvaluationRecord>(),
    [compareOpen, setCompareOpen] = useState(false);
  const [draft, setDraft] = useState<EvaluationSpec>(),
    [title, setTitle] = useState(""),
    [sourceId, setSourceId] = useState<string>();
  const [patchText, setPatchText] = useState<string>();
  const [pendingAction, setPendingAction] = useState<"start" | "pilot">();
  const [revising, setRevising] = useState(false),
    [plan, setPlan] = useState<EvaluationPlan>();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<string | { cause: unknown; kind: keyof typeof EVALUATION_ERRORS }>(""),
    [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0),
    [filter, setFilter] = useState("");
  const epoch = useRef(0),
    actionLock = useRef(false),
    previewRecords = useRef<EvaluationRecord[]>([]),
    pendingIntentRef = useRef(intent),
    prevScopeRef = useRef<{
      client: StudioClient;
      workspaceId: string | undefined;
      preview: boolean;
    } | null>(null),
    draftOpenRef = useRef(false),
    workingRef = useRef(false);
  draftOpenRef.current = draft !== undefined;
  const confirmButton = useRef<HTMLButtonElement>(null);
  const invoke = useCallback(
    async <K extends EvaluationCommand>(
      name: K,
      input: CommandInput<K>,
    ): Promise<CommandResult<K>> => {
      const handle = await client.command(name, input);
      return waitReceipt<CommandResult<K>>(client, handle.requestId);
    },
    [client],
  );
  useEffect(() => {
    const prev = prevScopeRef.current;
    const isPreviewLocaleOnly =
      prev !== null &&
      prev.client === client &&
      prev.workspaceId === workspaceId &&
      prev.preview &&
      preview;
    const isInitialWorkspaceHydration =
      prev !== null &&
      prev.client === client &&
      prev.preview === preview &&
      prev.workspaceId === undefined &&
      workspaceId !== undefined &&
      pendingIntentRef.current !== undefined;
    prevScopeRef.current = { client, workspaceId, preview };
    if (isPreviewLocaleOnly) {
      const titles = new Map(previewEvaluationRecords(zh).map(row => [row.id, row.title]));
      previewRecords.current = previewRecords.current.map(row => {
        const title = titles.get(row.id);
        return title === undefined ? row : { ...row, title };
      });
      setRecords(previewRecords.current);
      return;
    }
    const current = ++epoch.current;
    setContext(undefined);
    setRecords([]);
    setRecord(undefined);
    if (!isInitialWorkspaceHydration) {
      setSelected(pendingIntentRef.current?.id);
    }
    setDraft(undefined);
    setRevising(false);
    setSourceId(undefined);
    setPlan(undefined);
    setError("");
    setNotice("");
    setOffset(0);
    setCompare(undefined);
    workingRef.current = false;
    if (preview) {
      previewRecords.current = previewEvaluationRecords(zh);
      setRecords(previewRecords.current);
      setContext(EVALUATION_PREVIEW_CONTEXT);
    } else if (workspaceId)
      void client
        .query("evaluations.context", { workspaceId })
        .then((value) => {
          if (current === epoch.current) setContext(value);
        })
        .catch((cause) => {
          if (current === epoch.current)
            setError({ cause, kind: "context" });
        });
    return () => {
      epoch.current++;
    };
  }, [client, workspaceId, preview, previewLocale]);
  useEffect(() => {
    if (intent) {
      pendingIntentRef.current = intent;
      setTab(intent.kind);
      setSelected(intent.id);
      setOffset(0);
      setDraft(undefined);
      setRevising(false);
      setSourceId(undefined);
    }
  }, [intent]);
  useEffect(() => {
    if (plan) confirmButton.current?.focus();
  }, [plan]);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const list = preview
          ? previewRecords.current
          : (
              await client.query("evaluations.list", {
                ...(workspaceId ? { workspaceId } : {}),
                limit: 200,
              })
            ).records;
        if (!active) return;
        if (list.length > 0) pendingIntentRef.current = undefined;
        setRecords(list);
        const listWorking = list.some((r) =>
          ["preparing", "running", "cancelling"].includes(r.state),
        );
        const tabFallback = preview
          ? (list.find((r) => r.spec.kind === tab) ?? list[0])
          : list.find((r) => r.spec.kind === tab);
        const matchedPreview =
          preview && selected ? list.find((r) => r.id === selected) : undefined;
        const id = preview
          ? (matchedPreview ?? tabFallback)?.id
          : (selected ?? tabFallback?.id);
        if (!id) {
          workingRef.current = listWorking;
          setRecord(undefined);
          setPage(undefined);
          return;
        }
        const value = preview
          ? (matchedPreview ?? tabFallback)
          : await client.query("evaluations.read", { id });
        if (!active) return;
        if (!value) {
          workingRef.current = listWorking;
          setRecord(undefined);
          setPage(undefined);
          return;
        }
        workingRef.current =
          listWorking || ["preparing", "running", "cancelling"].includes(value.state);
        setRecord(value);
        if (id !== selected) {
          setSelected(id);
          setOffset(0);
        }
        const rows = preview ? previewEvaluationRows(value) : undefined;
        const result = rows
          ? {
              rows: rows.slice(offset, offset + 30),
              offset,
              nextOffset: Math.min(rows.length, offset + 30),
              total: rows.length,
            }
          : await client.query("evaluations.rows", { id, offset, limit: 30 });
        if (active) setPage(result);
      } catch (cause) {
        if (active) {
          setRecord((current) => (current && current.spec.kind !== tab ? undefined : current));
          setError({ cause, kind: "read" });
        }
      }
    };
    let stop: (() => void) | undefined;
    if (preview) void load();
    else
      stop = startEvaluationPolling({
        client,
        load,
        intervalMs: () => (!draftOpenRef.current && workingRef.current ? 1500 : undefined),
      });
    return () => {
      active = false;
      stop?.();
    };
  }, [client, workspaceId, preview, tab, selected, offset, refresh, previewLocale]);
  useEffect(() => {
    if (!history) return;
    let active = true;
    if (preview) {
      const rows = previewRecords.current.filter(
        (r) => r.spec.kind === tab && r.title.toLowerCase().includes(search.toLowerCase()),
      );
      setHistoryRows(rows.slice(historyOffset, historyOffset + 50));
      setHistoryTotal(rows.length);
      return;
    }
    const load = async () => {
      try {
        const result = await client.query("evaluations.list", {
          ...(workspaceId ? { workspaceId } : {}),
          kind: tab,
          search,
          offset: historyOffset,
          limit: 50,
        });
        if (active) {
          setHistoryRows(result.records);
          setHistoryTotal(result.total);
        }
      } catch (cause) {
        if (active) setError({ cause, kind: "history" });
      }
    };
    const stop = startEvaluationPolling({ client, load });
    return () => {
      active = false;
      stop();
    };
  }, [history, search, historyOffset, tab, preview, client, workspaceId, refresh]);
  const action = async (run: (currentEpoch: number) => Promise<void>) => {
    if (actionLock.current) return;
    actionLock.current = true;
    const current = epoch.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await run(current);
    } catch (cause) {
      if (epoch.current === current)
        setError(hostErrorMessage(cause, t("操作未完成", "Action did not complete")));
    } finally {
      actionLock.current = false;
      if (epoch.current === current) {
        setBusy(false);
        setRefresh((n) => n + 1);
      }
    }
  };
  const draftKey = `omp.evaluation.draft.${preview ? "preview" : (workspaceId ?? "none")}.${tab}`;
  const editDraft = (spec: EvaluationSpec) => {
    setDraft(spec);
    setPlan(undefined);
    if (!sourceId && !revising) {
      sessionStorage.setItem(draftKey, JSON.stringify(spec));
    }
  };
  const create = () => {
    let spec = emptyEvaluation(tab);
    const saved = sessionStorage.getItem(draftKey);
    if (saved) {
      try {
        spec = JSON.parse(saved) as EvaluationSpec;
      } catch {
        /* Obsolete local draft. */
      }
    }
    setDraft(spec);
    setTitle(names[tab]);
    setSourceId(undefined);
    setRevising(false);
    setPlan(undefined);
    setError("");
  };
  const retryFailed = () =>
    void action(async () => {
      if (!record || record.spec.kind !== "judgment") return;
      const spec = preview
        ? record.spec
        : await client.query("evaluations.retrySpec", { id: record.id });
      setDraft(spec);
      setTitle(record.title + t(" · 失败项重试", " · Retry failures"));
      setSourceId(record.id);
      setRevising(false);
      setPlan(undefined);
    });
  const rerun = () => {
    if (!record) return;
    setDraft(structuredClone(record.spec));
    setTitle(record.title);
    setSourceId(record.id);
    setRevising(false);
    setPlan(undefined);
  };
  const review = () =>
    void action(async current => {
      if (!draft) return;
      if ("models" in draft && !draft.models.length)
        throw new Error(t("请选择至少一个模型。", "Select at least one model."));
      if (revising && draft.kind === "ratchet" && record) {
        if (preview)
          previewRecords.current = previewRecords.current.map((r) =>
            r.id === record.id
              ? {
                  ...r,
                  spec: draft,
                  detail: {
                    ...r.detail,
                    approvals: { inputs: "stale", grader: "stale", plan: "stale" },
                  },
                }
              : r,
          );
        else
          await invoke("evaluations.control", { id: record.id, action: "configure", spec: draft });
        setDraft(undefined);
        setRevising(false);
        return;
      }
      const next = preview
        ? previewEvaluationPlan(draft)
        : await invoke("evaluations.prepare", { workspaceId: workspaceId!, spec: draft });
      if (current === epoch.current) setPlan(next);
    });
  const start = () =>
    void action(async () => {
      if (!plan) return;
      const value = preview
        ? previewEvaluation(plan.spec, title)
        : await invoke("evaluations.start", {
            workspaceId: workspaceId!,
            title,
            spec: plan.spec,
            ...(sourceId ? { sourceId } : {}),
          });
      if (preview) previewRecords.current = [value, ...previewRecords.current];
      setSelected(value.id);
      setRecord(value);
      const wasNewDraft = !sourceId && !revising;
      setDraft(undefined);
      setRevising(false);
      setSourceId(undefined);
      setPlan(undefined);
      setOffset(0);
      if (wasNewDraft) sessionStorage.removeItem(draftKey);
    });
  const control = (input: Omit<EvaluationControlInput, "id">) =>
    void action(async () => {
      if (!record) return;
      if (preview) {
        const next: EvaluationRecord = {
          ...record,
          state:
            input.action === "cancel"
              ? "cancelled"
              : input.action === "start"
                ? "running"
                : "ready",
          detail:
            input.action === "approve"
              ? {
                  ...record.detail,
                  approvals: { ...asObject(record.detail.approvals), [input.stage!]: "current" },
                }
              : record.detail,
        };
        previewRecords.current = previewRecords.current.map((r) => (r.id === next.id ? next : r));
        setRecord(next);
        return;
      }
      setRecord(await invoke("evaluations.control", { id: record.id, ...input }));
    });
  const exportReport = (format: EvaluationExportInput["format"]) =>
    void action(async (currentEpoch) => {
      if (!record) return;
      if (preview) {
        if (marks)
          setNotice(
            t(
              "演示报告已准备好；没有写入真实产物库。",
              "Demo report ready; no real files were written.",
            ),
          );
        return;
      }
      const result = await invoke("evaluations.export", { id: record.id, format });
      if (epoch.current !== currentEpoch) return;
      if (!executionTarget.id && globalThis.ompStudioChrome?.exportArtifact) {
        const saved = await globalThis.ompStudioChrome.exportArtifact({
          artifactId: result.artifactId,
        });
        if (!saved.ok) throw new Error(saved.message);
        if (!saved.cancelled && epoch.current === currentEpoch)
          setNotice(t("报告已导出。", "Report exported."));
      } else {
        const chunks: Uint8Array<ArrayBuffer>[] = [];
        let offset = 0;
        let mimeType = "application/octet-stream";
        for (;;) {
          if (epoch.current !== currentEpoch) return;
          const part = await client.query("evaluations.exportChunk", {
            artifactId: result.artifactId,
            offset,
          });
          if (epoch.current !== currentEpoch) return;
          if (part.data) {
            chunks.push(Uint8Array.from(atob(part.data), (char) => char.charCodeAt(0)));
          }
          mimeType = part.mimeType;
          if (part.nextOffset >= part.total || part.nextOffset <= offset) break;
          offset = part.nextOffset;
        }
        const url = URL.createObjectURL(new Blob(chunks, { type: mimeType }));
        const link = document.createElement("a");
        link.href = url;
        link.download = result.name;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice(t("报告已导出。", "Report exported."));
      }
    });
  const working = !!record && ["preparing", "running", "cancelling"].includes(record.state);
  const approvals = asObject(record?.detail.approvals);
  const canStartRatchet =
    record?.spec.kind === "ratchet" &&
    ["inputs", "grader", "plan"].every((stage) => approvals[stage] === "current");
  const approvedCount = (["inputs", "grader", "plan"] as const).filter((stage) => approvals[stage] === "current").length;
  const nextStage = (["inputs", "grader", "plan"] as const).find((stage) => approvals[stage] !== "current");
  const runTone: RunTone = !record
    ? "neutral"
    : record.clientInteraction
      ? "amber"
      : working
        ? "accent"
        : ["failed", "error", "interrupted"].includes(record.state)
          ? "red"
          : ["partial", "cancelled"].includes(record.state) || record.failed > 0
            ? "amber"
            : ["completed", "complete"].includes(record.state)
              ? "green"
              : "neutral";
  const runSubjects: Array<{ kind: "model" | "fact"; label: string; value: string }> = !record
    ? []
    : "models" in record.spec
      ? record.spec.models.map((value) => ({ kind: "model" as const, label: "", value }))
      : record.spec.kind === "judgment"
        ? [
            ...(typeof record.detail.model === "string" ? [{ kind: "model" as const, label: "", value: record.detail.model }] : []),
            { kind: "fact" as const, label: t("样本", "Items"), value: String(record.spec.items.length) },
            { kind: "fact" as const, label: t("问题", "Questions"), value: String(Object.keys(record.spec.questions).length) },
          ]
        : record.spec.kind === "ratchet"
          ? [
              { kind: "fact" as const, label: t("流程", "Flow"), value: record.spec.flow || "—" },
              { kind: "fact" as const, label: t("指标", "Metric"), value: `${record.spec.metric} ${record.spec.direction === "lower" ? "↓" : "↑"}` },
            ]
          : [];
  const nativeState = asObject(record?.detail.nativeState);
  const ratchetFacts =
    record?.spec.kind === "ratchet"
      ? [
          {
            label: t("训练／留出", "Train / held-out"),
            value: `${Array.isArray(nativeState.train_ids) ? nativeState.train_ids.length : "—"} / ${Array.isArray(nativeState.test_ids) ? nativeState.test_ids.length : "—"}`,
          },
          { label: t("轮次上限", "Round limit"), value: String(record.spec.roundsLimit ?? "—") },
          { label: t("费用上限", "Cost limit"), value: record.spec.costLimit === undefined ? "—" : `$${record.spec.costLimit}` },
        ]
      : [];
  const actionNotes: string[] = [];
  if (record?.replayable === false)
    actionNotes.push(
      t(
        "旧报告缺少原始输入，可查看和导出。",
        "Legacy report has no original inputs; viewing and export remain available.",
      ),
    );
  if (record?.spec.kind === "ratchet" && !working && !canStartRatchet)
    actionNotes.push(
      t("完成三项原生审批后，才能启动迭代或运行试评。", "Approve all three stages before starting an iteration or a pilot."),
    );
  if (record && (!compare || compare.id === record.id))
    actionNotes.push(
      compare
        ? t("对比报告：所选报告就是当前报告，请在「历史记录」中另选一份。", "Compare: the selected report is this one. Choose another in History.")
        : t("对比报告：先在「历史记录」中选择一份要对比的报告。", "Compare: choose a report to compare in History first."),
    );
  // Tabs are siblings: the next pane drifts in from the side the user moved towards.
  // Drop the entrance class on completion so it does not retain a permanent z-index stacking context.
  const [tabDir, setTabDir] = useState<"fwd" | "back" | "">("");
  const paneClass = tabDir ? ` tab-pane-enter-${tabDir}` : "";
  const clearTabAnim = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target === event.currentTarget && event.animationName === "omp-enter") {
      setTabDir("");
    }
  };
  // A real read for the new tab is still in flight: hold a skeleton rather than
  // the previous tab's report under the new title.
  const staleRecord = !preview && !!record && record.spec.kind !== tab;
  const shownPage =
    page && filter
      ? {
          ...page,
          rows: page.rows.filter((row) =>
            `${row.key} ${row.model ?? ""} ${JSON.stringify(row.data)}`
              .toLowerCase()
              .includes(filter.toLowerCase()),
          ),
        }
      : page;
  return (
    <div className="page-wide evaluation-workspace">
      <PageTabBar
        id="evaluation"
        ariaLabel={t("评测工作区", "Evaluation workspace")}
        value={tab}
        onChange={(value) => {
          pendingIntentRef.current = undefined;
          setTabDir(EVALUATION_KINDS.indexOf(value) >= EVALUATION_KINDS.indexOf(tab) ? "fwd" : "back");
          setTab(value);
          setSelected(undefined);
          setOffset(0);
          setDraft(undefined);
          setRevising(false);
          setSourceId(undefined);
          setPlan(undefined);
          setCompare(undefined);
          setFilter("");
        }}
        items={EVALUATION_KINDS.map((kind) => ({
          id: kind,
          label: names[kind],
          icon: KIND_ICONS[kind],
        }))}
      />
      <section role="tabpanel" id={`evaluation-${tab}-panel`} aria-labelledby={`evaluation-${tab}`}>
        <header className="eval-header">
          <div className={`eval-header-copy${paneClass}`} key={tab}>
            <span className="eval-tile xl tone-accent" aria-hidden="true">
              <Icon name={KIND_ICONS[tab]} />
            </span>
            <div>
              <div className="eval-eyebrow">
                <i className="eval-dot accent" />
                OMP {context?.runtimeVersion ?? record?.runtimeVersion ?? ""}
                {preview && marks ? <span className="eval-tag">{t("演示", "Demo")}</span> : null}
              </div>
              <h2>{names[tab]}</h2>
              <p>{descriptions[tab]}</p>
            </div>
          </div>
          <div className="eval-header-actions">
            <button className={`btn ${archiveActivity ? "primary" : "outline"}`} aria-pressed={archiveActivity} onClick={() => setArchiveActivity(value => !value)}><Icon name="chart" extra="sm" />{t("归档调用分析", "Archive call analysis")}</button>
            <button
              className="btn outline"
              onClick={() => {
                setHistoryOffset(0);
                setHistory(true);
              }}
            >
              <Icon name="clock" />
              {t("历史记录", "History")}
              <span>{records.filter((r) => r.spec.kind === tab).length}</span>
            </button>
            <button
              className="btn primary"
              disabled={busy || (!preview && !workspaceId)}
              onClick={create}
            >
              <Icon name="plus" />
              {t("新建评测", "New evaluation")}
            </button>
          </div>
        </header>
        {archiveActivity ? <section className="eval-archive-activity" aria-label={t("归档调用分析", "Archive call analysis")}><header className="eval-board-title"><span className="eval-tile tone-accent" aria-hidden="true"><Icon name="chart" /></span><span><strong>{t("归档调用分析", "Archive call analysis")}</strong><small>{t("当前工作区已归档会话中的工具调用、错误与转录搜索。", "Tool calls, errors and transcript search across archived sessions in this workspace.")}</small></span></header><ArchiveActivityPane client={client} sessionId={sessionId} scope="workspace" active available={preview || Boolean(sessionId)} /></section> : null}
        {error ? (
          <div className="eval-message error" role="alert">
            <Icon name="alert-c" />
            {typeof error === "string" ? error : hostErrorMessage(error.cause, t(...EVALUATION_ERRORS[error.kind]))}
            <button
              className="btn small"
              onClick={() => {
                setError("");
                setRefresh((n) => n + 1);
                if (!preview && workspaceId && !context?.available) {
                  const current = epoch.current;
                  void client
                    .query("evaluations.context", { workspaceId })
                    .then(value => { if (current === epoch.current) setContext(value); })
                    .catch(cause => { if (current === epoch.current) setError({ cause, kind: "reconnect" }); });
                }
              }}
            >
              {t("重新读取", "Refresh")}
            </button>
          </div>
        ) : null}
        {notice ? (
          <p className="eval-message" role="status">
            <Icon name="check" />
            {notice}
          </p>
        ) : null}
        {!preview && !context?.available ? (
          <div className="eval-message">
            <Icon name="plug" />
            <span>
              {context?.reason ??
                (!workspaceId
                  ? t("选择工作区后即可配置评测。", "Choose a workspace to configure evaluations.")
                  : t("模型来自本地配置，尚未验证。生成计划时会检查运行环境，确认后才开始评测。", "Models from local settings are unverified. Review checks the runtime. Evaluation starts only after confirmation."))}
            </span>
            <button className="btn small" onClick={onOpenDiagnostics}>
              {t("诊断中心", "Diagnostics")}
            </button>
            <button className="btn small" onClick={onOpenModels}>
              {t("模型与凭据", "Models and credentials")}
            </button>
          </div>
        ) : null}
        <div className={`eval-pane${paneClass}`} key={tab} onAnimationEnd={clearTabAnim}>
        {draft ? (
          <div className="eval-create">
            <div className="eval-toolbar eval-create-head">
              <button
                className="btn small outline"
                onClick={() => {
                  setDraft(undefined);
                  setRevising(false);
                  setSourceId(undefined);
                  setPlan(undefined);
                  if (working) setRefresh((n) => n + 1);
                }}
              >
                <Icon name="chevron-l" />
                {t("返回结果", "Back to results")}
              </button>
              <span className="eval-chip">
                <Icon name={sourceId ? "history" : "draft-pencil"} />
                {sourceId
                  ? t("按历史配置创建或修订", "Based on saved configuration")
                  : t("草稿会在当前窗口保留", "Draft retained in this window")}
              </span>
            </div>
            <section className="eval-create-hero">
              <span className="eval-tile lg tone-accent" aria-hidden="true">
                <Icon name={KIND_ICONS[tab]} />
              </span>
              <label className="eval-field eval-name">
                <span>{t("评测名称", "Evaluation name")}</span>
                <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <span className="eval-create-kind">
                <small>{revising ? t("修订", "Revision") : sourceId ? t("复跑", "Rerun") : t("新建", "New")}</small>
                {names[tab]}
              </span>
            </section>
            <EvaluationConfig
              key={`${tab}:${sourceId ?? "new"}`}
              spec={draft}
              onChange={editDraft}
              context={context}
              client={client}
              workspaceId={workspaceId}
              currentSessionId={sessionId}
              preview={preview}
              t={t}
            />
            <div className="eval-config-footer">
              <span>
                <Icon name="info" />
                {t(
                  "只有主动填写的参数会覆盖原生默认。",
                  "Only explicit values override native defaults.",
                )}
              </span>
              <button
                className="btn primary"
                disabled={busy || (!preview && !workspaceId)}
                onClick={review}
              >
                <Icon name={revising ? "save" : "check"} />
                {busy
                  ? t("正在准备…", "Preparing…")
                  : revising
                    ? t("保存修订并重新审查", "Save and review changes")
                    : t("检查并准备开始", "Review evaluation")}
              </button>
            </div>
          </div>
        ) : staleRecord ? (
          <div className="eval-run-stack" aria-busy="true">
            <div className="eval-run eval-skeleton" role="status" aria-label={t("正在读取评测", "Loading evaluation")}>
              <span className="eval-skel w40" />
              <span className="eval-skel w25" />
              <div className="eval-skel-grid">
                {[0, 1, 2, 3].map((i) => <span key={i} className="eval-skel block" />)}
              </div>
            </div>
          </div>
        ) : record ? (
          <div className="eval-run-stack" key={record.id}>
            <section
              className={`eval-run tone-${runTone}`}
              data-working={working || undefined}
              aria-label={record.title}
            >
              <span className="eval-run-light" aria-hidden="true" />
              <div className="eval-run-heading">
                <span className={`eval-tile lg tone-${runTone}`} aria-hidden="true">
                  <Icon name={KIND_ICONS[record.spec.kind]} />
                </span>
                <div className="eval-run-copy">
                  <h3>{record.title}</h3>
                  <span className="eval-hint">
                    <Icon name="clock" extra="sm" />
                    {new Date(record.createdAt).toLocaleString()} ·{" "}
                    {record.saveError ? t("保存待重试", "Save pending") : t("自动保存", "Autosaved")}
                  </span>
                  {runSubjects.length ? (
                    <div className="eval-run-subjects">
                      {runSubjects.map((subject, index) =>
                        subject.kind === "model" ? (
                          <ModelBadge key={`${subject.kind}:${subject.value}:${index}`} selector={subject.value} compact />
                        ) : (
                          <span key={`${subject.kind}:${subject.label}:${index}`} className="eval-subject">
                            <small>{subject.label}</small>
                            {subject.value}
                          </span>
                        ),
                      )}
                    </div>
                  ) : null}
                </div>
                <span className={`eval-state-pill tone-${runTone}`}>
                  <WorkspaceStatus state={record.state} />
                </span>
              </div>
              {record.error ? (
                <p className="eval-message error" role="alert">
                  <Icon name="alert-c" />
                  {record.error}
                </p>
              ) : null}
              {record.saveError ? (
                <p className="eval-message error" role="alert">
                  <Icon name="alert-c" />
                  {record.saveError}
                </p>
              ) : null}
              <dl className="eval-overview">
                <div className="eval-stat eval-stat-progress" style={{ "--i": 0 } as CSSVars}>
                  <ProgressRing
                    value={record.completed}
                    max={record.total}
                    tone={record.failed ? "amber" : !working && record.total > 0 && record.completed >= record.total ? "green" : "accent"}
                  />
                  <span>
                    <dt>
                      {record.spec.kind === "ratchet"
                        ? t("评测轮次", "Rounds")
                        : t("已完成", "Completed")}
                    </dt>
                    <dd>
                      {record.completed}
                      <small> / {record.total || "—"}</small>
                    </dd>
                  </span>
                </div>
                <div className={`eval-stat${record.failed ? " is-bad" : ""}`} style={{ "--i": 1 } as CSSVars}>
                  <dt>{t("失败", "Failed")}</dt>
                  <dd className={record.failed ? "eval-error" : ""}>{record.failed}</dd>
                  <span className="eval-stat-note">
                    <i className={`eval-dot ${record.failed ? "red" : "green"}`} />
                    {record.failed
                      ? record.total > 0
                        ? t(
                            `占 ${Math.min(100, Math.round((record.failed / record.total) * 100))}%`,
                            `${Math.min(100, Math.round((record.failed / record.total) * 100))}% of total`,
                          )
                        : t(`${record.failed} 次失败`, `${record.failed} failed`)
                      : t("没有失败请求", "No failed requests")}
                  </span>
                </div>
                <div className="eval-stat" style={{ "--i": 2 } as CSSVars}>
                  <dt>{t("已记录费用", "Recorded cost")}</dt>
                  <dd>{record.cost === null ? "—" : `$${record.cost.toFixed(4)}`}</dd>
                  <span className="eval-stat-note">
                    {record.cost !== null && record.completed > 0
                      ? t(`每项约 $${(record.cost / record.completed).toFixed(4)}`, `≈ $${(record.cost / record.completed).toFixed(4)} each`)
                      : t("价格缺失时显示未知", "Unknown when prices are missing")}
                  </span>
                </div>
                <div className="eval-stat" style={{ "--i": 3 } as CSSVars}>
                  <dt>{t("运行状态", "Run status")}</dt>
                  <dd className="eval-status-text">
                    <i className={`eval-dot ${record.clientInteraction ? "amber pulse" : working ? "accent pulse" : runTone === "red" ? "red" : runTone === "amber" ? "amber" : "green"}`} />
                    {record.clientInteraction
                      ? t("等待你的审查", "Awaiting review")
                      : working
                        ? t("后台运行中", "Running in background")
                        : t("结果已保留", "Results retained")}
                  </dd>
                  <span className="eval-stat-note">
                    {working
                      ? t("离开页面不会停止当前任务", "Navigation does not stop this run")
                      : record.runtimeVersion
                        ? `OMP ${record.runtimeVersion}`
                        : t("结果自动保存在此工作区", "Saved in this workspace")}
                  </span>
                </div>
              </dl>
              {working ? (
                <div className="eval-progress-line">
                  <progress
                    className="eval-progress"
                    aria-label={t("评测进度", "Evaluation progress")}
                    max={record.total || 1}
                    {...(record.total ? { value: record.completed } : {})}
                  />
                  <span className="eval-progress-fill" style={{ "--p": record.total ? record.completed / record.total : 0 } as CSSVars} aria-hidden="true" />
                </div>
              ) : null}
              {record.clientInteraction ? (
                <div className="eval-approval">
                  <InteractionDeck
                    interaction={record.clientInteraction}
                    disabled={busy}
                    onRespond={async (decision, value) => {
                      try {
                        await invoke("evaluations.respond", {
                          id: record.id,
                          interactionId: record.clientInteraction!.interactionId,
                          leaseGeneration: record.clientInteraction!.leaseGeneration,
                          decision,
                          ...(value === undefined ? {} : { value }),
                        });
                        setRefresh((n) => n + 1);
                        return true;
                      } catch (cause) {
                        setError(hostErrorMessage(cause, "Cannot submit review"));
                        return false;
                      }
                    }}
                  />
                </div>
              ) : null}
              <div className="eval-toolbar eval-run-actions">
                <div className="eval-action-group">
                  {working ? (
                    <button
                      className="btn outline danger"
                      disabled={busy || record.state === "cancelling"}
                      onClick={() => control({ action: "cancel" })}
                    >
                      <Icon name="stop" />
                      {t("停止评测", "Stop evaluation")}
                    </button>
                  ) : (
                    <button
                      className={`btn ${record.spec.kind === "ratchet" ? "outline" : "primary"}`}
                      disabled={record.replayable === false}
                      onClick={rerun}
                    >
                      <Icon name="refresh" />
                      {t("按此配置复跑", "Run again")}
                    </button>
                  )}
                  {record.spec.kind === "judgment" && record.failed > 0 ? (
                    <button
                      className="btn outline"
                      disabled={busy || working || record.replayable === false}
                      onClick={retryFailed}
                    >
                      <Icon name="rotate" />
                      {t("重试失败项", "Retry failed items")}
                    </button>
                  ) : null}
                  {record.spec.kind === "ratchet" ? (
                    <>
                      <button
                        className="btn primary"
                        disabled={busy || working || !canStartRatchet}
                        onClick={() => setPendingAction("start")}
                      >
                        <Icon name="play" />
                        {t("启动／继续迭代", "Start / continue")}
                      </button>
                      <button
                        className="btn outline"
                        disabled={busy || working || !canStartRatchet}
                        onClick={() => setPendingAction("pilot")}
                      >
                        <Icon name="flask" />
                        {t("运行一次基线／试评", "Run baseline / pilot")}
                      </button>
                      <button
                        className="btn"
                        disabled={busy || working}
                        onClick={() => {
                          setDraft(structuredClone(record.spec));
                          setTitle(record.title);
                          setSourceId(record.id);
                          setRevising(true);
                        }}
                      >
                        <Icon name="pencil" />
                        {t("修改材料与计划", "Revise setup")}
                      </button>
                    </>
                  ) : null}
                </div>
                <div className="eval-action-group end">
                  <details className="eval-export">
                    <summary className="btn outline" data-marker="none">
                      <Icon name="export" />
                      {t("导出报告", "Export")}
                      <Icon name="chevron-d" extra="eval-disclosure" />
                    </summary>
                    <div role="group" aria-label={t("导出格式", "Export format")}>
                      {(["json", "csv", "html"] as const).map((format) => (
                        <button
                          className="btn small"
                          key={format}
                          disabled={busy}
                          onClick={() => exportReport(format)}
                        >
                          <Icon name={format === "html" ? "globe" : format === "csv" ? "table" : "code"} />
                          {format.toUpperCase()}
                        </button>
                      ))}
                      {record.spec.kind === "ratchet" ? (
                        <button
                          className="btn small"
                          disabled={busy || !record.detail.patchAvailable}
                          onClick={() => exportReport("patch")}
                        >
                          <Icon name="diff" />
                          {t("最佳版本补丁", "Best-version patch")}
                        </button>
                      ) : null}
                    </div>
                  </details>
                  <button
                    className="btn outline"
                    disabled={!compare || compare.id === record.id}
                    onClick={() => setCompareOpen(true)}
                  >
                    <Icon name="columns" />
                    {t("对比报告", "Compare")}
                  </button>
                </div>
              </div>
              {actionNotes.length ? (
                <ul className="eval-action-notes">
                  {actionNotes.map((note) => (
                    <li key={note}>
                      <Icon name="info" />
                      {note}
                    </li>
                  ))}
                </ul>
              ) : null}
            </section>
            {record.spec.kind === "ratchet" ? (
              <section className="eval-stepper-card" aria-label={t("原生审批", "Native approvals")}>
                <header className="eval-board-head">
                  <span className="eval-board-title">
                    <span className="eval-tile tone-accent" aria-hidden="true"><Icon name="shield" /></span>
                    <span>
                      <strong>{t("原生审批", "Native approvals")}</strong>
                      <small>
                        {t(
                          `已确认 ${approvedCount} / 3 · 全部确认后才能启动迭代`,
                          `${approvedCount} of 3 approved · all three are required to start`,
                        )}
                      </small>
                    </span>
                  </span>
                  <span className="eval-subject-row">
                    {ratchetFacts.map((fact) => (
                      <span key={fact.label} className="eval-subject">
                        <small>{fact.label}</small>
                        {fact.value}
                      </span>
                    ))}
                  </span>
                </header>
                <ol className="eval-approval-stages">
                  {(["inputs", "grader", "plan"] as const).map((stage, index) => {
                    const reviewDisabled = busy || working || !!record.clientInteraction || !record.detail.nativeState;
                    const state =
                      approvals[stage] === "current"
                        ? "done"
                        : approvals[stage] === "stale"
                          ? "stale"
                          : stage === nextStage && !reviewDisabled
                            ? "next"
                            : "todo";
                    return (
                      <li key={stage} className={`eval-step ${state}`} style={{ "--i": index } as CSSVars}>
                        <div className="eval-step-track">
                          <span
                            className={`eval-stage-index${approvals[stage] === "current" ? " complete" : ""}`}
                          >
                            {approvals[stage] === "current" ? <Icon name="check" /> : index + 1}
                          </span>
                          {index < 2 ? <i className="eval-step-line" aria-hidden="true" /> : null}
                        </div>
                        <span className="eval-step-copy">
                          <strong>
                            {stage === "inputs"
                              ? t("输入与划分", "Inputs and split")
                              : stage === "grader"
                                ? t("评分器", "Grader")
                                : t("计划与边界", "Plan and limits")}
                          </strong>
                          <small>
                            {approvals[stage] === "current"
                              ? t("已确认", "Approved")
                              : approvals[stage] === "stale"
                                ? t("材料已变化", "Material changed")
                                : t("待审查", "Needs review")}
                          </small>
                        </span>
                        <button
                          className={`btn small ${state === "done" ? "" : "outline"}`}
                          disabled={reviewDisabled}
                          onClick={() => control({ action: "approve", stage })}
                        >
                          {t("审查", "Review")}
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ) : null}
            {record.spec.kind === "ratchet" ? (
              <details className="eval-advanced eval-disclosure-card">
                <summary>{t("隔离工作区与恢复信息", "Isolation and recovery")}</summary>
                <p className="mono eval-path">{String(record.detail.workspace ?? "—")}</p>
                <div className="eval-toolbar">
                  <button
                    className="btn small outline"
                    onClick={() =>
                      void action(async () => {
                        if (!preview) await invoke("evaluations.openWorkspace", { id: record.id });
                      })
                    }
                  >
                    <Icon name="folder-open" />
                    {t("打开隔离工作区", "Open isolated workspace")}
                  </button>
                  <button
                    className="btn small outline"
                    disabled={!record.detail.patchAvailable}
                    onClick={() =>
                      void action(async (currentEpoch) => {
                        if (preview) {
                          setPatchText(
                            [
                              "--- a/prompts/router.md",
                              "+++ b/prompts/router.md",
                              "@@ -1 +1 @@",
                              "-Classify requests.",
                              "+Classify billing and technical requests using the approved examples.",
                            ].join(String.fromCharCode(10)),
                          );
                          return;
                        }
                        let offset = 0,
                          text = "";
                        for (;;) {
                          if (epoch.current !== currentEpoch) return;
                          const part = await client.query("evaluations.patch", {
                            id: record.id,
                            offset,
                          });
                          if (epoch.current !== currentEpoch) return;
                          text += part.text;
                          if (part.nextOffset >= part.total || part.nextOffset <= offset) break;
                          offset = part.nextOffset;
                        }
                        if (epoch.current === currentEpoch) setPatchText(text);
                      })
                    }
                  >
                    <Icon name="diff" />
                    {t("查看最佳版本差异", "View best-version diff")}
                  </button>
                </div>
                <p>
                  {t(
                    "导出差异对应已验证的最佳版本，由你决定如何合入原项目。",
                    "The exported patch belongs to the verified best version. Applying it remains your decision.",
                  )}
                </p>
              </details>
            ) : null}
            <EvaluationResults
              key={record.id}
              record={record}
              page={shownPage}
              t={t}
              toolbar={
            <div className="eval-filter">
              <label className="eval-search">
                <Icon name="search" />
                <input
                  className="input"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  placeholder={t("筛选当前页结果", "Filter results on this page")}
                  aria-label={t("筛选结果", "Filter results")}
                />
              </label>
              <span className="eval-count">
                {page
                  ? `${page.offset + (page.rows.length ? 1 : 0)}–${page.nextOffset} / ${page.total}`
                  : ""}
              </span>
            </div>
              }
            />
            <div className="eval-pagination">
              <button
                className="btn small outline"
                disabled={offset === 0}
                onClick={() => setOffset(Math.max(0, offset - 30))}
              >
                <Icon name="chevron-l" />
                {t("上一页", "Previous")}
              </button>
              <span className="mono">
                {page
                  ? `${page.offset + (page.rows.length ? 1 : 0)}–${page.nextOffset} / ${page.total}`
                  : ""}
              </span>
              <button
                className="btn small outline"
                disabled={!page || page.nextOffset >= page.total}
                onClick={() => setOffset(page!.nextOffset)}
              >
                {t("下一页", "Next")}
                <Icon name="chevron-r" />
              </button>
            </div>
            <LazyJsonDetails
              summary={t("配置与原生详情", "Configuration and native details")}
              getValue={() => ({
                id: record.id,
                runtimeVersion: record.runtimeVersion ?? null,
                configuration: record.spec,
                plan: record.plan,
                details: record.detail,
              })}
            />
          </div>
        ) : (
          <div className="eval-empty">
            <span className="eval-empty-mark" aria-hidden="true">
              <Icon name={KIND_ICONS[tab]} />
            </span>
            <strong>{t("还没有评测记录", "No evaluations yet")}</strong>
            <p>
              {t(
                "从原生工作负载开始，结果会自动保存在此工作区。",
                "Start with a native workload. Results are saved automatically for this workspace.",
              )}
            </p>
            <button
              className="btn primary"
              disabled={busy || (!preview && !workspaceId)}
              onClick={create}
            >
              <Icon name="plus" />
              {t("开始第一次评测", "Start first evaluation")}
            </button>
          </div>
        )}
        </div>
      </section>
      {patchText !== undefined ? (
        <WorkspaceDialog
          title={t("最佳版本差异", "Best-version diff")}
          onClose={() => setPatchText(undefined)}
        >
          <pre className="eval-diff">
            {patchText || t("最佳版本没有代码差异。", "The best version has no code changes.")}
          </pre>
        </WorkspaceDialog>
      ) : null}
      {pendingAction ? (
        <WorkspaceDialog
          title={
            pendingAction === "pilot"
              ? t("运行一次试评", "Run a pilot")
              : t("启动迭代", "Start iteration")
          }
          onClose={() => setPendingAction(undefined)}
        >
          <p>
            {t(
              "将调用原生代理和已审批的运行器，可能产生费用。",
              "Runs the native agent and approved runner; usage may incur charges.",
            )}
          </p>
          <p>
            {record?.spec.kind === "ratchet"
              ? `${t("目标", "Target")}: ${record.spec.metric} · ${t("轮次上限", "Round limit")}: ${record.spec.roundsLimit ?? "—"} · USD ${record.spec.costLimit ?? "—"}`
              : ""}
          </p>
          <button
            className="btn primary"
            disabled={busy}
            onClick={() => {
              control({ action: pendingAction });
              setPendingAction(undefined);
            }}
          >
            {t("确认并运行", "Confirm and run")}
          </button>
        </WorkspaceDialog>
      ) : null}
      {plan ? (
        <WorkspaceDialog
          title={t("确认评测配置", "Review evaluation")}
          onClose={() => setPlan(undefined)}
        >
          <p className="eval-review-title">{title}</p>
          <div className="eval-review-count">
            <strong>
              {plan.requests === null
                ? t("按实际执行计费", "Usage-based")
                : `${plan.upperBound ? "≤ " : ""}${plan.requests}`}
            </strong>
            <span>
              {plan.requests === null
                ? t(
                    "问题分组、重试与代理流程影响请求数量",
                    "Grouping, retries and agent work determine request count",
                  )
                : t("次模型请求（不含额外重试）", "model requests, excluding additional retries")}
            </span>
          </div>
          {plan.resolvedModels?.length ? (
            <p className="mono">{plan.resolvedModels.join(" · ")}</p>
          ) : null}
          <div className="eval-plan-phases">
            {plan.phases.map((phase) => (
              <div key={phase.name}>
                <strong>{phase.name}</strong>
                <span>
                  {phase.requests} {t("次／模型", "requests / model")} · {phase.concurrency}{" "}
                  {t("并发", "concurrent")}
                  {phase.maxTokens ? ` · ${phase.maxTokens} max tokens` : ""}
                </span>
              </div>
            ))}
          </div>
          <p>
            {t(
              "开始后会产生模型或运行器费用，失败及重试也可能计费。价格缺失时显示未知。",
              "Model or runner usage is billable, including possible failures and retries. Missing prices remain unknown.",
            )}
          </p>
          {plan.spec.kind === "ratchet" && plan.spec.assist ? (
            <p>
              {t(
                "本次先由代理准备评测材料。优化仍需完成三个原生审批后主动启动。",
                "The agent first prepares material. Optimization requires three native approvals and an explicit start.",
              )}
            </p>
          ) : null}
          <LazyJsonDetails
            summary={t("完整冻结配置", "Frozen configuration")}
            getValue={() => plan.spec}
          />
          <div className="eval-dialog-actions">
            <button className="btn" onClick={() => setPlan(undefined)}>
              {t("返回修改", "Back")}
            </button>
            <button ref={confirmButton} className="btn primary" disabled={busy} onClick={start}>
              {busy ? t("启动中…", "Starting…") : t("确认并开始", "Confirm and start")}
            </button>
          </div>
        </WorkspaceDialog>
      ) : null}
      {history ? (
        <WorkspaceDialog
          title={t("评测历史", "Evaluation history")}
          onClose={() => setHistory(false)}
        >
          <input
            className="input eval-history-search"
            aria-label={t("搜索历史", "Search history")}
            placeholder={t("搜索名称或 ID", "Search name or ID")}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setHistoryOffset(0);
            }}
          />
          <div className="eval-history-list">
            {historyRows.map((r, index) => (
              <div key={r.id} className={r.id === record?.id ? "current" : undefined} style={{ "--i": Math.min(index, 8) } as CSSVars}>
                <button
                  onClick={() => {
                    pendingIntentRef.current = undefined;
                    setSelected(r.id);
                    setOffset(0);
                    setDraft(undefined);
                    setRevising(false);
                    setSourceId(undefined);
                    setHistory(false);
                  }}
                >
                  <span className="eval-tile tone-accent" aria-hidden="true">
                    <Icon name={KIND_ICONS[r.spec.kind]} />
                  </span>
                  <span>
                    <strong>{r.title}</strong>
                    <small>
                      {new Date(r.createdAt).toLocaleString()} · {r.completed}/{r.total}
                    </small>
                  </span>
                </button>
                <WorkspaceStatus state={r.state} />
                <button
                  className="btn small"
                  disabled={r.id === record?.id}
                  onClick={() => {
                    setCompare(r);
                    setHistory(false);
                    setCompareOpen(true);
                  }}
                >
                  {t("与当前对比", "Compare with current")}
                </button>
              </div>
            ))}
          </div>
          <div className="eval-pagination">
            <button
              className="btn small"
              disabled={!historyOffset}
              onClick={() => setHistoryOffset(Math.max(0, historyOffset - 50))}
            >
              {t("上一页", "Previous")}
            </button>
            <span>
              {historyOffset + historyRows.length} / {historyTotal}
            </span>
            <button
              className="btn small"
              disabled={historyOffset + historyRows.length >= historyTotal}
              onClick={() => setHistoryOffset(historyOffset + 50)}
            >
              {t("下一页", "Next")}
            </button>
          </div>
        </WorkspaceDialog>
      ) : null}
      {compareOpen && compare && record ? (
        <WorkspaceDialog
          title={t("报告对比", "Compare reports")}
          onClose={() => setCompareOpen(false)}
        >
          <EvaluationComparison before={compare} after={record} t={t} />
        </WorkspaceDialog>
      ) : null}
    </div>
  );
}
