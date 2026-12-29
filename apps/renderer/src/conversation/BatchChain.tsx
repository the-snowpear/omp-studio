import { toolOwnerKey } from "@omp-studio/studio-protocol";
import { TruncatedBlockBar } from "../content";
import { createContext, memo, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type RefObject, type PointerEvent as ReactPointerEvent } from "react";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { Icon } from "../icons";
import { AgentAvatar, avatarTone } from "../agents/AgentAvatar";
import { ToolBody } from "./ToolBody";
import { TruncationMark } from "./tools/primitives";
import { useInlineDocument } from "../content/TranscriptContent";
import { LiveElapsed } from "./tools/LiveElapsed";
import { CardActions } from "./tools/CardActions";
import { ToolViewport, toolDuration, toolDurationMs } from "./tools/ToolCardFrame";
import { normalizeToolEnvelope } from "./tools/envelope";
import { durationText } from "./tools/values";
import { ContentView } from "../content";
import { batchSummary, chainItemDetail, thinkingPreview } from "./tools/batchMeta";
import { collectAgents, resolveSubagentHubTarget, subagentCardKey, saPill, type SubagentHubTarget, type SubagentView } from "./subagentMeta";
import { isAskPending } from "./askMeta";
import { toolHeaderFileTarget } from "./filePathMeta";
import { statusLabel, toolIcon, toolKind, toolLabel, type ThinkView } from "./tools/registry";
import { toolDiffStats } from "./tools/extractChanges";
import { toolImages } from "./toolMedia";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewAgentDisplay } from "../preview/agentDockPreview";
import { useI18n } from "../i18n";
import { jsonRecord, jsonString, type ToolView } from "./conversationViewModel";
import { applyLiveSubagentRoster, resolveSubagentMetrics, SubagentMetrics } from "./SubagentMetrics";
import { useSubagentHoverPreview } from "./SubagentHoverContext";
import { MOTION_MS, MOTION_SLACK_MS, motionReduced } from "../motion";
import { useToolFileLink } from "../files/fileLinks";
import { ToolImageThumbs, type ToolImageEntry } from "./ToolImageThumbs";

function SubagentStrip({
  tools,
  liveAgents,
  onInspectSubagent,
}: {
  tools: readonly ToolView[];
  liveAgents?: readonly StudioAgentSnapshot[];
  onInspectSubagent?: (target: SubagentHubTarget) => void;
}) {
  const agents = collectAgents(tools).map((agent) => applyLiveSubagentRoster(agent, liveAgents ?? []));
  if (agents.length === 0) return null;
  return (
    <div className="subagent-strip">
      {agents.map(source => <SubagentCard key={subagentCardKey(source)} source={source}
        {...(onInspectSubagent === undefined ? {} : { onInspectSubagent })} />)}
    </div>
  );
}

function SubagentCard({ source, onInspectSubagent }: {
  source: SubagentView;
  onInspectSubagent?: (target: SubagentHubTarget) => void;
}) {
  const { preview } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const previewControl = useSubagentHoverPreview();
  const hover = onInspectSubagent === undefined ? null : previewControl;
  const anchorRef = useRef<HTMLElement | null>(null);
  const id = `subagent-preview-${useId()}`;
  const demo = preview ? previewAgentDisplay(source.agentId ?? "", zh) : undefined;
  const agent = demo ? { ...source, dur: demo.duration, tokens: demo.tokens, cost: demo.cost } : source;
  const pill = demo ? { cls: demo.tone === "waiting" ? "waiting" : demo.tone === "failed" ? "aborted" : "thinking", label: demo.status } : saPill(agent, zh);
  const target = resolveSubagentHubTarget(agent);
  const inspectable = onInspectSubagent !== undefined && target !== undefined;
  const card = (anchor: HTMLElement) => ({ anchor, id, agent, pill, inspectable, ...(target === undefined ? {} : { target }) });
  const lastOpenedAnchorRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (anchorRef.current) hover?.update(card(anchorRef.current));
  });
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    return () => {
      if (anchor) hover?.close(anchor);
      if (lastOpenedAnchorRef.current && lastOpenedAnchorRef.current !== anchor) {
        hover?.close(lastOpenedAnchorRef.current);
      }
      if (anchorRef.current && anchorRef.current !== anchor) {
        hover?.close(anchorRef.current);
      }
    };
  }, [hover, inspectable]);
  const close = () => {
    if (anchorRef.current) hover?.close(anchorRef.current);
    if (lastOpenedAnchorRef.current && lastOpenedAnchorRef.current !== anchorRef.current) {
      hover?.close(lastOpenedAnchorRef.current);
    }
    lastOpenedAnchorRef.current = null;
  };
  const hoverProps = {
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch") {
        lastOpenedAnchorRef.current = event.currentTarget;
        hover?.open(card(event.currentTarget));
      }
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => hover?.leave(event.currentTarget, event.relatedTarget),
    onFocus: () => {
      if (anchorRef.current) {
        lastOpenedAnchorRef.current = anchorRef.current;
        hover?.open(card(anchorRef.current));
      }
    },
    onBlur: close,
    onClickCapture: close,
    ...(hover ? { "aria-describedby": id } : {}),
  };
  const aria = [agent.name, pill.label, agent.dur, agent.tokens ? `${agent.tokens} tok` : ""].filter(Boolean).join(zh ? "，" : ", ");
  const description = agent.task;
  const body = <>
    <div className="sa-top">
      <AgentAvatar agentId={source.agentId} name={agent.name} tone={avatarTone(pill.cls)} size={36} className="sa-avatar" />
      <div className="sa-identity">
        <div className="sa-heading">
          <span className="sa-name">{agent.name}</span>
          <span className={`hub-act ${pill.cls}`}>
            <span className="sa-status-dot" aria-hidden="true" />
            <span className="sa-status-label">{pill.label}</span>
          </span>
          {agent.dur ? <span className="sa-dur"><Icon name="clock" extra="sm" />{agent.dur}</span> : null}
          {inspectable ? <Icon name="chevron-r" extra="sm sa-open" /> : null}
        </div>
        {agent.task ? <div className="sa-brief"><div className="sa-task">{agent.task}</div></div> : null}
      </div>
    </div>
    <SubagentMetrics {...resolveSubagentMetrics(undefined, agent)} showTooltips={false} />
  </>;
  if (inspectable) return <button ref={anchorRef as RefObject<HTMLButtonElement | null>} type="button"
    className={`sa-card is-inspectable ${agent.status}`} data-activity={pill.cls}
    aria-label={zh ? `${aria}，打开对话` : `${aria}, open conversation`} aria-description={description} {...hoverProps}
    onClick={event => { event.stopPropagation(); onInspectSubagent(target); }}>
    {body}
  </button>;
  return <div ref={anchorRef as RefObject<HTMLDivElement | null>} className={`sa-card ${agent.status}`}
    data-activity={pill.cls} role="group" tabIndex={hover ? 0 : undefined} {...hoverProps}
    aria-label={target === undefined ? (zh ? `${aria}，无法打开对话：缺少 Agent 身份` : `${aria}, cannot open conversation: missing agent identity`) : aria} aria-description={description}>
    {body}
  </div>;
}

function pathBaseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1) || path;
}

/**
 * 一张工具卡里模型看过的图，带上显示名。多张时按 `图N` / `ImgN` 编号（只是显示标签）。
 * `file` 打开对应文件；`other` 给没有内联字节的帧 / 省略项一个去处（摘要行用它展开所在卡片）。
 */
const toolSlot = (tool: ToolView) => toolOwnerKey(tool.itemId ?? "", tool.toolCallId);

function toolImageEntries(tool: ToolView, base: string, zh: boolean, actions: { readonly file?: () => void; readonly other?: () => void } = {}): ToolImageEntry[] {
  const { items } = toolImages(tool);
  const numbered = items.filter((image) => image.kind !== "omitted").length > 1;
  let ordinal = 0;
  return items.map((image) => {
    const label = image.kind === "file"
      ? pathBaseName(image.path)
      : image.kind !== "omitted" && numbered
        ? `${base} · ${zh ? "图" : "Img"}${(ordinal += 1)}`
        : base;
    const activate = image.kind === "file" ? actions.file ?? actions.other : image.kind === "inline" ? undefined : actions.other;
    return { image: { ...image, key: `${toolSlot(tool)}:${image.key}` }, label, ...(activate === undefined ? {} : { activate }) };
  });
}

/** 收起过渡（`.tl-card` / `.batch-chain`，--dur-slow）跑完之后再卸载正文。 */
const COLLAPSE_UNMOUNT_MS = MOTION_MS.slow + MOTION_SLACK_MS;

/**
 * 卡片展开/收起的三件事：正文按需挂载、首次展开推迟一帧起跳、收起过渡结束后卸载。
 *
 * 折叠的卡片是 CSS 隐藏而不是卸载的，所以「一挂就挂全部正文」意味着视口里每张卡都
 * 要构建自己的完整载荷；更糟的是流式期间它们每帧都要重建一遍——一张在跑的 bash 卡
 * 被收起后仍在按帧重渲染上千行输出，屏幕上什么都看不见。
 *
 * `open` 类还要再等一帧。一张工具卡的正文可以是 1500 行代码，把它和一个基于时间的
 * CSS 过渡放在同一帧提交，挂载就吃掉 250ms 过渡里的头 100ms——观感是卡片先瞬间跳到
 * 大半开，再慢慢补完剩下的。等布局落定后再起跳，整段过渡才跑得完整。
 *
 * `instant` 只收起一侧：仍在运行的卡片被收起时同步卸载正文，不为看不见的过渡多挂
 * 320ms 白渲染二十来帧。展开一律走两帧过渡——运行卡往往是输入驱动（编辑卡一开始就
 * 带着完整 diff），「刚开始高度接近 0 没动画可看」并不成立，跳变在流式尾部非常显眼。
 * 运行卡初次挂载也不直接给终态，先闭后开让自动展开同样播放过渡；已完成的卡保持挂载
 * 即终态，翻历史或 expandAll 时不会每张卡都播一次动画。
 *
 * 代价是收起后再展开会丢掉卡内滚动位置，与从没打开过的卡一致。
 */
function useLazyExpand(open: boolean, instant = false): { readonly mounted: boolean; readonly expanded: boolean } {
  const [state, setState] = useState<{ readonly mounted: boolean; readonly expanded: boolean }>(() => ({ mounted: open, expanded: open && !instant }));
  useLayoutEffect(() => {
    if (open) {
      if (state.expanded) return;
      // 这一帧只把正文挂进去；下一帧才加 `open` 类，过渡因此从已排好的布局起跳。
      if (!state.mounted) {
        setState({ mounted: true, expanded: false });
        return;
      }
      if (typeof requestAnimationFrame !== "function") {
        setState({ mounted: true, expanded: true });
        return;
      }
      const frame = requestAnimationFrame(() => setState({ mounted: true, expanded: true }));
      return () => cancelAnimationFrame(frame);
    }
    if (instant) {
      if (state.mounted || state.expanded) setState({ mounted: false, expanded: false });
      return;
    }
    if (state.expanded) {
      setState({ mounted: true, expanded: false });
      return;
    }
    if (!state.mounted) return;
    const timer = window.setTimeout(() => setState({ mounted: false, expanded: false }), COLLAPSE_UNMOUNT_MS);
    return () => window.clearTimeout(timer);
  }, [instant, open, state]);
  return state;
}

function ThinkText({ text, titles, duration, streaming, follow, mounted, truncated }: {
  text: string; titles: boolean; duration?: string | undefined; streaming: boolean; follow: boolean; mounted: boolean; truncated: boolean;
}) {
  const { t } = useI18n();
  const [raised, setRaised] = useState(false);
  const { openInline, window } = useInlineDocument();
  return <>
    <div className={`think-surface${raised ? " is-raised" : ""}`}>
      {mounted && duration && (
        <div className="think-float think-float-meta">
          <span>{t("toolCard.thinkTime", { time: duration })}</span>
        </div>
      )}
      {mounted && (
        <div className="think-float think-float-actions" role="toolbar" aria-label={t("toolCard.think")}>
          <CardActions raised={raised} setRaised={setRaised} value={text}
            open={() => openInline({ title: titles ? t("toolCard.think") : "Think", text, language: titles ? "text" : "markdown" })} />
        </div>
      )}
      <ToolViewport className={raised ? "think-scroll is-raised" : "think-scroll"} follow={follow && mounted}>
        {mounted && <>
          {truncated && <TruncationMark />}
          {titles ? <div className="think-titles">{text}</div> : <ContentView preset="tool-output" text={text} streaming={streaming} historical={!streaming} />}
        </>}
      </ToolViewport>
    </div>
    {window}
  </>;
}

/**
 * 一张思考卡。`memo` 是必需的而不是优化：流式期间链尾那条 assistant 行每帧换对
 * 象，整条链会跟着重渲染，而卡片自己的 `think` 在绝大多数帧里没变。
 */
const ThinkCard = memo(function ThinkCard({ preview, full, titles = false, duration, tool, truncated, omittedFields, open, streaming = false, follow = false, instant = false, onToggle, slot, itemKey, band = 0 }: {
  preview?: string;
  titles?: boolean;
  duration?: string | undefined;
  tool?: ToolView;
  full: string;
  omittedFields?: ThinkView["omittedFields"];
  truncated?: boolean;
  open: boolean;
  streaming?: boolean;
  follow?: boolean;
  instant?: boolean;
  onToggle: (slot: string) => void;
  slot: string;
  itemKey: string;
  band?: RailBand;
}) {
  const { resolvedLanguage, t } = useI18n();
  const { preview: previewMode, marks } = usePreviewMode();
  const zh = resolvedLanguage === "zh";
  const { mounted, expanded } = useLazyExpand(open, instant);
  // 只在正文变化时清理 Markdown 摘要，避免链内其他卡流式更新时重扫全文。
  const summary = useMemo(() => preview ?? thinkingPreview(full, titles), [full, preview, titles]);
  const label = titles ? t("toolCard.think") : "Think";
  const aria = zh
    ? `${label}${summary ? ` · ${summary.slice(0, 48)}` : ""}，${open ? "收起" : "展开"}详情`
    : `${label}${summary ? ` · ${summary.slice(0, 48)}` : ""}, ${open ? "collapse" : "expand"} details`;
  const body = (text: string) => <ThinkText text={text} titles={titles} duration={duration} mounted={mounted}
    truncated={!!truncated && !omittedFields?.length} streaming={streaming} follow={follow} />;
  return (
    <div className={`tl-item${expanded ? " open" : ""}`} data-kind="think" data-tool-call-id={tool?.toolCallId} data-tool-item-id={tool?.itemId} data-item-key={itemKey} data-band={band}>
      <button type="button" className="tl-row" aria-expanded={open} aria-label={aria} onClick={() => onToggle(slot)}>
        <span className="tl-icon"><Icon name="brain" extra="sm" /></span>
        <span className="tl-name">{label}</span>
        {summary ? (
          <>
            <span className="tl-sep">·</span>
            <span className="tl-detail">{summary}</span>
          </>
        ) : null}
        {previewMode && marks && <span className="chip gray xs tc-demo">{t("common.demo")}</span>}
        {streaming && tool?.startedAt && <LiveElapsed startedAt={tool.startedAt} />}
        <Icon name="chevron-d" extra="sm tl-chev" />
      </button>
      <div className="tl-card think-card">
        <div className="tl-card-motion-inner">
          {omittedFields?.length && mounted
            ? <TruncatedBlockBar fields={omittedFields} renderFull={body}>{body(full)}</TruncatedBlockBar>
            : body(full)}
        </div>
      </div>
    </div>
  );
});

/**
 * 一张工具卡。同样 `memo`：`toolLabel` / `chainItemDetail` / `toolDiffStats` 都要走
 * 一遍参数与 diff（编辑卡是逐行正则），没有它，链里每张卡每帧都要重算一次。
 */
type ToolItemProps = {
  tool: ToolView; open: boolean; onToggle: (slot: string) => void;
  slot: string; showDetail?: boolean; band?: RailBand;
  earlierWaits?: readonly ToolView[] | undefined;
};

const ToolItem = memo(function ToolItem(props: ToolItemProps) {
  const { tool, open, slot, onToggle, band } = props;
  const env = normalizeToolEnvelope(tool);
  if (env.kind !== "think" || env.restricted) return <ActionItem {...props} />;
  const { result, args } = env;
  const preview = jsonString(result.preview ?? args.preview);
  const full = jsonString(result.full ?? result.thoughts ?? args.full ?? args.thoughts) ?? env.textOutput ?? "";
  const running = tool.status === "running";
  return <ThinkCard itemKey={slot} slot={slot} tool={tool} duration={toolDuration(env) ?? jsonString(result.dur ?? args.dur)}
    {...(preview === undefined ? {} : { preview })} full={full} omittedFields={tool.omittedFields}
    {...(tool.truncated && { truncated: true })} open={open} streaming={running} follow={open && running}
    instant={running} onToggle={onToggle} band={band ?? 0} />;
});

function ActionItem({ tool, open, onToggle, slot, earlierWaits, showDetail = true, band = 0 }: ToolItemProps) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { mounted, expanded } = useLazyExpand(open, tool.status === "running");
  const env = normalizeToolEnvelope(tool);
  const { kind, workTape } = env;
  const label = earlierWaits ? `${toolLabel(tool)} ×${earlierWaits.length + 1}` : toolLabel(tool);
  const detail = showDetail ? chainItemDetail(tool, zh) : undefined;
  const fileTarget = showDetail ? toolHeaderFileTarget(tool) : undefined;
  const fileMeta = fileTarget?.meta;
  const fileLink = useToolFileLink({
    path: fileTarget?.openablePath,
    line: fileTarget?.line,
    column: fileTarget?.column,
    endLine: fileTarget?.endLine,
    endColumn: fileTarget?.endColumn,
    defaultRegion: "right",
  });
  const running = tool.status === "running";
  const queued = tool.status === "queued";
  const failed = env.isError;
  const active = running && kind === "task" ? collectAgents([tool])
    .filter(agent => ["starting", "running", "pending"].includes(agent.status)).length : 0;
  const phase = env.argsPreview && !open ? t("toolCard.generatingArgs") : workTape?.waitingPhase ?? workTape?.activeStep?.program ?? tool.progress?.message ??
    (active ? t("toolCard.activeAgents", { count: active }) : undefined);
  const previousMs = earlierWaits && totalWaitTime(earlierWaits);
  const currentMs = toolDurationMs(env);
  const duration = !running && !queued && (earlierWaits
    ? previousMs !== undefined && currentMs !== undefined && durationText(previousMs + currentMs)
    : toolDuration(env));
  const diff = toolDiffStats(tool);
  const diffLabel = [
    diff.add ? (zh ? `新增 ${diff.add} 行` : `added ${diff.add} ${diff.add === 1 ? "line" : "lines"}`) : "",
    diff.del ? (zh ? `删除 ${diff.del} 行` : `removed ${diff.del} ${diff.del === 1 ? "line" : "lines"}`) : "",
  ].filter(Boolean).join(zh ? "，" : ", ");
  const aria = zh
    ? `${label}${detail ? ` · ${detail}` : ""}${diffLabel ? `，${diffLabel}` : ""}，${statusLabel(tool.status, zh)}，${open ? "收起" : "展开"}详情`
    : `${label}${detail ? ` · ${detail}` : ""}${diffLabel ? `, ${diffLabel}` : ""}, ${statusLabel(tool.status, zh)}, ${open ? "collapse" : "expand"} details`;
  const imageEntries = toolImageEntries(tool, detail || label, zh, fileLink.openable ? { file: () => void fileLink.activate() } : {});
  // 行上有缩略图按钮时，行本身不能再是 <button>（按钮不能嵌按钮），与可打开文件的标题行走同一个 div 分支。
  const rowAsDiv = fileLink.openable || imageEntries.length > 0;
  const rowClassName = `tl-row${failed ? " is-error" : ""}${running ? " is-running" : ""}`;
  const isPath = fileMeta !== undefined || kind === "glob";
  const detailText = <span className={`tl-detail${isPath ? " is-path" : ""}`}>
    {isPath ? <>
      <span className="tl-path-sizer" aria-hidden="true">{detail}</span>
      <span className="tl-path-clip"><span className="tl-path-scroll">{detail}</span></span>
    </> : detail}
  </span>;
  const detailNode = detail ? (
    <>
      <span className="tl-sep">·</span>
      {fileLink.openable ? (
        <button
          type="button"
          className={`tl-file-link${fileLink.kind === "directory" ? " is-directory" : ""}`}
          data-tip={fileLink.tip}
          aria-busy={fileLink.opening || undefined}
          onMouseEnter={fileLink.refresh}
          onFocus={fileLink.refresh}
          onContextMenu={fileLink.onContextMenu}
          onClick={(event) => {
            event.stopPropagation();
            void fileLink.activate();
          }}
        >
          {fileMeta ? (
            <span className="tl-file-icon" aria-hidden="true">
              <Icon name={fileMeta.icon} extra="sm" />
            </span>
          ) : null}
          {detailText}
        </button>
      ) : (
        <>
          {fileMeta ? (
            <span className="tl-file-icon" aria-hidden="true">
              <Icon name={fileMeta.icon} extra="sm" />
            </span>
          ) : null}
          {detailText}
        </>
      )}
    </>
  ) : null;
  const rowContent = (
    <>
      <span className="tl-icon">
        {running ? <span className="spinner" /> : <Icon name={queued ? "clock" : toolIcon(kind)} extra="sm" />}
      </span>
      <span className="tl-name">{label}</span>
      {tool.parentToolCallId ? <span className="chip gray xs" data-tip={`${zh ? "由工具调用" : "Called by tool"} ${tool.parentToolCallId}`}>{zh ? "嵌套" : "Nested"}</span> : null}
      {detailNode}
      {running && phase && <span className="tl-phase" data-tip={phase}>{phase}</span>}
      {running && tool.startedAt && <LiveElapsed startedAt={tool.startedAt} previousMs={previousMs ?? 0} />}
      {duration && (!open || earlierWaits) && <span className="tl-elapsed">{duration}</span>}
      {diff.add || diff.del ? (
        <span className="tl-diff" aria-hidden="true">
          {diff.add ? <span className="add">+{diff.add}</span> : null}
          {diff.del ? <span className="del">−{diff.del}</span> : null}
        </span>
      ) : null}
      {imageEntries.length > 0 ? <ToolImageThumbs entries={imageEntries} variant="row" /> : null}
      <Icon name="chevron-d" extra="sm tl-chev" />
    </>
  );
  return (
    <div className={`tl-item${expanded ? " open" : ""}${running ? " is-running" : ""}`} data-kind={kind} data-status={tool.status} data-band={band} data-tool-call-id={tool.toolCallId} data-tool-item-id={tool.itemId} data-parent-tool-call-id={tool.parentToolCallId}>
      {rowAsDiv ? (
        <div
          role="button"
          tabIndex={0}
          className={rowClassName}
          data-ftype={fileMeta?.ftype ?? undefined}
          data-secret={fileMeta?.secret || undefined}
          aria-expanded={open}
          aria-label={aria}
          onMouseEnter={!fileLink.openable && fileTarget?.openablePath ? fileLink.refresh : undefined}
          onClick={() => onToggle(slot)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return;
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onToggle(slot);
            }
          }}
        >
          {rowContent}
        </div>
      ) : (
        <button
          type="button"
          className={rowClassName}
          data-ftype={fileMeta?.ftype ?? undefined}
          data-secret={fileMeta?.secret || undefined}
          aria-expanded={open}
          aria-label={aria}
          onMouseEnter={fileTarget?.openablePath ? fileLink.refresh : undefined}
          onClick={() => onToggle(slot)}
        >
          {rowContent}
        </button>
      )}
      {fileLink.menu}
      <div className="tl-card">
        <div className="tl-card-motion-inner">
          <div className="tc-body">
            {mounted && earlierWaits && <EarlierWaits waits={earlierWaits} />}
            {mounted ? <ToolBody tool={tool} follow={open && running} /> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 一条工具链里的单个条目，顺序即模型产出顺序。`round` 是工具所属的模型响应（一轮）
 * 序号，只用于比较相邻条目是否同轮；缺省视为同一轮。
 */
// A settled poll gives way only to the very next native wait. A visible message, another tool,
// a failure, or a poll that returned new output ends the run.
function openWait(tool: ToolView): boolean {
  if (tool.status !== "succeeded" || toolKind(tool) !== "wait") return false;
  const { result, restricted, isError } = normalizeToolEnvelope(tool);
  if (restricted || isError) return false;
  if (result.interrupted === true || result.expired === true) return true;
  if (result.hasNewOutput || (Array.isArray(result.cancelled) && result.cancelled.length)) return false;
  return Array.isArray(result.jobs) && result.jobs.length > 0 && result.jobs.every(job => jsonRecord(job)?.status === "running");
}

function totalWaitTime(waits: readonly ToolView[]): number | undefined {
  let total = 0;
  for (const wait of waits) {
    const ms = toolDurationMs(normalizeToolEnvelope(wait));
    if (ms === undefined) return undefined;
    total += ms;
  }
  return total;
}

function EarlierWaits({ waits }: { waits: readonly ToolView[] }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [open, setOpen] = useState(false);
  return <details className="tl-earlier-waits" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{zh ? `查看之前的 ${waits.length} 次等待` : `Earlier waits (${waits.length})`}</summary>
    {open && waits.map(wait => <div key={toolSlot(wait)} data-tool-call-id={wait.toolCallId}><ToolBody tool={wait} /></div>)}
  </details>;
}

export type ChainItem =
  | { readonly kind: "think"; readonly think: ThinkView }
  | { readonly kind: "tool"; readonly tool: ToolView; readonly round?: number };

/** 左侧竖线的轮次色带：0 = 灰，1 = 主色。只做奇偶交替，不承担计数。 */
type RailBand = 0 | 1;

/**
 * 按可见轮次的奇偶给每张卡分配色带。思考卡归入其后第一张工具卡的轮次（同一次响应里
 * 先思考后调用工具）；链尾没有工具跟随的思考沿用前一轮。从 0（灰）起算，只有一轮的链
 * 整条是灰线，多轮时第二轮起才出现主色。
 */
function railBands(chain: readonly { readonly item: ChainItem }[]): readonly RailBand[] {
  const bands: RailBand[] = chain.map(() => 0);
  let ordinal = -1;
  let current: number | undefined;
  let pendingThinks: number[] = [];
  chain.forEach(({ item }, index) => {
    if (item.kind === "think") {
      pendingThinks.push(index);
      return;
    }
    const round = item.round ?? current ?? 0;
    if (ordinal < 0 || round !== current) {
      ordinal += 1;
      current = round;
    }
    const band: RailBand = ordinal % 2 === 0 ? 0 : 1;
    bands[index] = band;
    for (const think of pendingThinks) bands[think] = band;
    pendingThinks = [];
  });
  const tailBand: RailBand = ordinal > 0 && ordinal % 2 === 1 ? 1 : 0;
  for (const think of pendingThinks) bands[think] = tailBand;
  return bands;
}

export type BatchDisclosure = {
  manualOpen: boolean | undefined;
  overrides: Readonly<Record<string, boolean>>;
};
export const BatchDisclosureContext = createContext<Map<string, BatchDisclosure> | null>(null);

export function BatchChain({
  items,
  batchKey,
  expandAll = false,
  standalone = false,
  liveTail = false,
  showDetail = true,
  liveAgents,
  onInspectSubagent,
}: {
  /** 已按模型产出顺序排好的链条目；相邻思考应在上游合并后再传进来。 */
  items: readonly ChainItem[];
  batchKey: string;
  expandAll?: boolean;
  standalone?: boolean;
  /** 该链是流式 assistant 输出的尾部（其后还没有新的文本段）时为 true。 */
  liveTail?: boolean;
  /** 工具行上的意图摘要行（设置 → 对话与交互 → 显示工具调用意图）。 */
  showDetail?: boolean;
  liveAgents?: readonly StudioAgentSnapshot[];
  onInspectSubagent?: (target: SubagentHubTarget) => void;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  // 展开状态按「槽位」寻址而不是按 segment key：同一条链在 live → 落盘之间会换 key
  // （`m1:thinking:0` → `thinking-0`），按槽位寻址才不会在落盘那一刻丢掉展开状态。
  const chain: { slot: string; item: ChainItem; earlierWaits?: ToolView[] }[] = [];
  const visible: ToolView[] = [];
  const thinking: ThinkView[] = [];
  for (const item of items) {
    if (item.kind === "think") {
      chain.push({ slot: `think-${thinking.length}`, item });
      thinking.push(item.think);
      continue;
    }
    if (isAskPending(item.tool)) continue;
    const previous = chain.at(-1);
    if (previous?.item.kind === "tool" && toolKind(item.tool) === "wait" && !normalizeToolEnvelope(item.tool).restricted
      && openWait(previous.item.tool) && previous.item.tool.parentToolCallId === item.tool.parentToolCallId) {
      (previous.earlierWaits ??= []).push(previous.item.tool);
      previous.item = item;
      previous.slot = toolSlot(item.tool);
    } else {
      chain.push({ slot: toolSlot(item.tool), item });
    }
    visible.push(item.tool);
  }
  const running = visible.some((tool) => tool.status === "running" || tool.status === "queued");
  const askOnly = visible.length > 0 && visible.every((tool) => {
    const kind = toolKind(tool);
    return kind === "ask" || kind === "askuser";
  });
  // 真实事件顺序里 message.completed 先于第一个 tool.started，整条链会先全部落成
  // queued，所以只有 running 才算「正在跑」；否则倒序扫描会跟到链尾那个还没启动的调用。
  let lastRunId: string | undefined;
  let nextQueuedId: string | undefined;
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    const tool = visible[index];
    if (tool === undefined) continue;
    if (tool.status === "running") {
      lastRunId = toolSlot(tool);
      break;
    }
    if (tool.status === "queued") nextQueuedId = toolSlot(tool);
  }
  // 流式跟随：最后一个运行中的工具 → 下一个待跑的工具 → 链尾仍在输出的思考 / 等待模型回复中刚完成的末尾工具。
  // 链尾之前的思考已经被后面的工具接管，不该再跟着它。
  const tail = chain[chain.length - 1];
  const tailSlot = tail !== undefined ? tail.slot : undefined;
  const activeKey = lastRunId ?? nextQueuedId ?? (liveTail ? tailSlot : undefined);
  // 用户手动切换过的项/链记入 override，之后不再被自动展开/折叠覆盖。
  const memory = useContext(BatchDisclosureContext);
  const [manualOpen, setManualOpen] = useState(() => memory?.get(batchKey)?.manualOpen);
  const [overrides, setOverrides] = useState<Readonly<Record<string, boolean>>>(() => memory?.get(batchKey)?.overrides ?? {});
  useLayoutEffect(() => {
    if (manualOpen !== undefined || Object.keys(overrides).length) memory?.set(batchKey, { manualOpen, overrides });
  }, [memory, batchKey, manualOpen, overrides]);
  const open = manualOpen ?? (running || liveTail || askOnly || expandAll);
  const runningIds = new Set(visible.filter(tool => tool.status === "running").map(toolSlot));
  const itemOpen = (slot: string) => overrides[slot] ?? (runningIds.has(slot) || slot === activeKey || expandAll || askOnly);
  const bodyId = useId();
  // 默认展开态取决于「点击那一刻」的 activeKey/expandAll/askOnly，但 handler 必须保
  // 持同一身份，否则每帧新建的 `() => toggleItem(slot)` 会让每张卡的 memo 全部失效。
  const itemDefaults = useRef({ activeKey, runningIds, expandAll, askOnly });
  itemDefaults.current = { activeKey, runningIds, expandAll, askOnly };
  const toggleItem = useCallback((slot: string) => {
    const defaults = itemDefaults.current;
    setOverrides((previous) => ({
      ...previous,
      [slot]: !(previous[slot] ?? (defaults.runningIds.has(slot) || slot === defaults.activeKey || defaults.expandAll || defaults.askOnly)),
    }));
  }, []);
  const toggleOpen = () => setManualOpen(!open);
  // 摘要行上的帧 / 省略项没有可直接打开的字节：点它展开整链并打开所在卡片。
  const revealItem = useCallback((slot: string) => {
    setManualOpen(true);
    setOverrides((previous) => ({ ...previous, [slot]: true }));
  }, []);
  const single = chain.length === 1;
  const batchOpen = open || single;
  // Keep a finished chain for the collapse animation only. A closed history
  // batch should cost one summary, including when first entering overscan.
  const { mounted: mountCards } = useLazyExpand(batchOpen, !batchOpen && (running || motionReduced()));
  if (chain.length === 0) return null;
  const bands = mountCards ? railBands(chain) : [];
  const cards = !mountCards ? null : chain.map(({ slot, item, earlierWaits }, index) =>
    item.kind === "think" ? (
      <ThinkCard
        key={slot}
        slot={slot}
        band={bands[index] ?? 0}
        itemKey={item.think.key}
        full={item.think.text}
        titles={item.think.titles === true}
        omittedFields={item.think.omittedFields}
        {...(item.think.truncated === true ? { truncated: true } : {})}
        open={itemOpen(slot)}
        streaming={liveTail && slot === activeKey}
        follow={itemOpen(slot) && liveTail && slot === activeKey}
        onToggle={toggleItem}
      />
    ) : (
      <ToolItem
        key={slot}
        slot={slot}
        band={bands[index] ?? 0}
        tool={item.tool}
        open={itemOpen(slot)}
        earlierWaits={earlierWaits}
        onToggle={toggleItem}
        showDetail={showDetail}
      />
    ),
  );
  // 单卡（只有一段思考，或只用了一个工具）没有可归纳的批次：摘要行只会把「Read ·
  // a.ts」重述成「阅读 1 个文件」，还多要一次点击才看得到内容。单卡不渲染摘要行，
  // 但链条容器与多卡保持同一结构——模型随后再产出工具时，首张卡原地收起、新卡进场，
  // 不触发整棵子树重挂载（重挂载会把首张卡的展开状态和过渡动画一起吞掉）。
  const summary = batchSummary(thinking, visible, zh);
  // 链折叠时（翻历史的常态）摘要行是唯一看得见的地方，把整链看过的图叠在行尾；
  // 链展开后每张卡的行上已有自己的缩略图，摘要行不再重复。
  const summaryImages: ToolImageEntry[] = single || open
    ? []
    : chain.flatMap(({ slot, item }) => item.kind === "tool" && toolImages(item.tool).count > 0
      ? toolImageEntries(item.tool, chainItemDetail(item.tool, zh) || toolLabel(item.tool), zh, { other: () => revealItem(slot) })
      : []);
  return (
    <div
      className={`${standalone ? "ev " : ""}ev-batch${single ? " is-single" : ""}${batchOpen ? " open" : ""}${running ? " is-running" : ""}`}
      data-batch-key={batchKey}
      data-collapsed-tools={!batchOpen ? JSON.stringify(visible.map(toolSlot)) : undefined}
    >
      <SubagentStrip
        tools={visible}
        {...(liveAgents === undefined ? {} : { liveAgents })}
        {...(onInspectSubagent === undefined ? {} : { onInspectSubagent })}
      />
      {/* 摘要行的轨道常驻：单卡时 0fr，第二张卡进场那一帧才把摘要行挂进来并把轨道放开，
          高度沿过渡长出来，首张卡不会被一行摘要瞬间顶下去。 */}
      <div className="batch-sum-track">
      {single ? null : (
        <div className="batch-sum-line">
          <button
            type="button"
            className="batch-sum"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={toggleOpen}
          >
            <span className="batch-text">{summary.text}</span>
            {summary.add || summary.del ? (
              <span className="batch-diff">
                {summary.add ? <span className="add">+{summary.add}</span> : null}
                {summary.del ? <span className="del">−{summary.del}</span> : null}
              </span>
            ) : null}
            {!open && <>
              {summary.failedCount > 0 && <span className="chip red xs">{t("toolCard.failed", { count: summary.failedCount })}</span>}
              {summary.lspErrorCount > 0 && <span className="chip amber xs">{t("toolCard.lspFailed", { count: summary.lspErrorCount })}</span>}
              {summary.policyCount > 0 && <span className="chip gray xs">{t("toolCard.blocked", { count: summary.policyCount })}</span>}
              {summary.truncatedCount > 0 && <span className="batch-truncated">{t("toolCard.truncated", { count: summary.truncatedCount })}</span>}
            </>}
            <Icon name="chevron-d" extra="sm batch-chev" />
          </button>
          {summaryImages.length > 0 ? <ToolImageThumbs entries={summaryImages} variant="summary" /> : null}
        </div>
      )}
      </div>
      <div className="batch-chain" id={bodyId}>
        <div className="batch-chain-inner">{cards}</div>
      </div>
    </div>
  );
}
