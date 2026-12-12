import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import { MOTION_SLACK_MS, motionMs } from "../motion";
import "./composerTray.css";

/* ------------------------------------------------------------------
   输入框上方的托盘：一张卡片，底部一行常驻条，上方一次只展开一块。

   - 常驻条（最小折叠态）= 标题区 + 每块一个计数标签 + 展开/收起箭头。
     标题区说当下最要紧的一件事（出错 > 后台任务 > 草稿 > 已提交 > 定时），
     展开后改说当前这块是什么。
   - 托盘贴在输入框上沿，向上长：面板从条的上方长出来，条和输入框都不动。
   - 各块（已提交、定时、草稿、后台任务）自己取数据，通过 TraySection 把
     「报告」交给托盘，把面板内容 portal 进托盘里固定顺序的槽位。
   - 没有托盘上下文时（单测、独立使用），TraySection 退回成一个可展开的
     独立条，行为与托盘里一致。
   ------------------------------------------------------------------ */

export type TrayGroup = "activity" | "submitted" | "scheduled" | "drafts";
/** 报告来源。后台任务有两个来源（交接、工具提示），合在 activity 一块里。 */
export type TraySource = "handoff" | "hints" | "submitted" | "scheduled" | "drafts";

const GROUP_OF: Record<TraySource, TrayGroup> = {
  handoff: "activity",
  hints: "activity",
  submitted: "submitted",
  scheduled: "scheduled",
  drafts: "drafts",
};
const GROUPS: readonly TrayGroup[] = ["activity", "submitted", "scheduled", "drafts"];
const SOURCES: readonly TraySource[] = ["handoff", "hints", "submitted", "scheduled", "drafts"];

export type TrayTone = "error" | "warn" | "live" | "plain";

export interface TrayHeadline {
  /** 标题区文字，单行省略。 */
  text: string;
  /** 跟在文字后面的次要信息（倒计时、计数）。 */
  meta?: string;
  tone?: TrayTone;
}

export interface TrayReport {
  present: boolean;
  /** 列表块的计数；后台任务没有计数。 */
  count?: number;
  /** 计数标签上的附加信息（定时：下一条的倒计时）。 */
  tokenMeta?: string;
  /** 这一块能给常驻条提供的标题；出错时 tone 为 error，永远排在最前。 */
  headline?: TrayHeadline | undefined;
  /** 展开这块时标题区显示的说明。 */
  note?: string;
  demo?: boolean;
}

const urgent = (tone: TrayTone | undefined) => tone === "error" || tone === "warn";

interface TrayApi {
  report(source: TraySource, report: TrayReport): void;
  slot(source: TraySource): HTMLElement | null;
  open: TrayGroup | null;
  setOpen(group: TrayGroup | null): void;
}

const TrayContext = createContext<TrayApi | null>(null);

const RANK: Record<TraySource, number> = { handoff: 1, hints: 2, drafts: 3, submitted: 4, scheduled: 5 };

function sameReport(a: TrayReport | undefined, b: TrayReport): boolean {
  return !!a && a.present === b.present && a.count === b.count && a.tokenMeta === b.tokenMeta
    && a.note === b.note && a.demo === b.demo
    && a.headline?.text === b.headline?.text && a.headline?.meta === b.headline?.meta && a.headline?.tone === b.headline?.tone;
}

/** 用最近一次「在场」的报告代替已经离场的报告，让离场动画里的内容不变。 */
function useFrozen<T>(value: T, live: boolean): T {
  const last = useRef(value);
  if (live) last.current = value;
  return live ? value : last.current;
}

function groupTitle(group: TrayGroup, zh: boolean): string {
  switch (group) {
    case "activity": return zh ? "后台任务" : "Background";
    case "submitted": return zh ? "已提交" : "Submitted";
    case "scheduled": return zh ? "定时" : "Scheduled";
    case "drafts": return zh ? "草稿" : "Drafts";
  }
}
/** 面板标题用全称，计数标签用短称。 */
function groupLongTitle(group: TrayGroup, zh: boolean): string {
  switch (group) {
    case "activity": return zh ? "后台任务" : "Background tasks";
    case "submitted": return zh ? "已提交" : "Submitted";
    case "scheduled": return zh ? "定时提示词" : "Scheduled prompts";
    case "drafts": return zh ? "本地草稿" : "Local drafts";
  }
}
const GROUP_ICON: Record<Exclude<TrayGroup, "activity">, IconName> = {
  submitted: "queue",
  scheduled: "clock",
  drafts: "draft-pencil",
};

function GroupMark({ group }: { group: TrayGroup }) {
  if (group === "activity") return <span className="ctray-pulse" aria-hidden="true" />;
  return <Icon name={GROUP_ICON[group]} extra="sm" />;
}

/** 让一个块在常驻条、面板里出现。没有托盘时独立渲染。 */
export function TraySection({ source, label, report, keepWhileOpen, openSignal, children }: {
  source: TraySource;
  /** 面板（独立渲染时整条）的无障碍名称。 */
  label: string;
  report: TrayReport;
  /** 面板开着时，即使没有内容也留在场（定时：全部取消后还能看到空态和「添加」）。 */
  keepWhileOpen?: boolean;
  /** 变化时把这一块展开（/schedule 打开表单）。 */
  openSignal?: unknown;
  /** 面板内容。 */
  children?: ReactNode;
}) {
  const tray = useContext(TrayContext);
  const group = GROUP_OF[source];
  const present = report.present || (!!keepWhileOpen && tray?.open === group);
  const effective = present === report.present ? report : { ...report, present };
  const content = useFrozen(children, present);
  useLayoutEffect(() => { tray?.report(source, effective); });
  // 只在卸载（或换了托盘）时撤下汇报；托盘的 api 每次展开收起都会换新对象，不能拿它当依赖。
  const reportTo = tray?.report;
  useEffect(() => () => { reportTo?.(source, { present: false }); }, [reportTo, source]);
  const signal = useRef(openSignal);
  useEffect(() => {
    if (signal.current === openSignal) return;
    signal.current = openSignal;
    if (openSignal !== undefined && (present || keepWhileOpen)) tray?.setOpen(group);
  });
  if (!tray) return <StandaloneSection source={source} label={label} report={report} keepWhileOpen={keepWhileOpen} openSignal={openSignal}>{children}</StandaloneSection>;
  const target = tray.slot(source);
  return target ? createPortal(content, target) : null;
}

/** 没有托盘时：一个计数头 + 可展开的面板，供单测和独立使用。 */
function StandaloneSection({ source, label, report, keepWhileOpen, openSignal, children }: { source: TraySource; label: string; report: TrayReport; keepWhileOpen?: boolean | undefined; openSignal?: unknown; children?: ReactNode }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [open, setOpen] = useState(false);
  const signal = useRef(openSignal);
  useEffect(() => {
    if (signal.current === openSignal) return;
    signal.current = openSignal;
    if (openSignal !== undefined) setOpen(true);
  });
  if (!report.present && !(keepWhileOpen && open)) return null;
  const group = GROUP_OF[source];
  const error = urgent(report.headline?.tone) ? report.headline : undefined;
  return (
    <div className="ctray-standalone" role="group" aria-label={label}>
      <button type="button" className="ctray-token" aria-expanded={open} onClick={() => setOpen(!open)}>
        <GroupMark group={group} />
        <span className="ctray-token-label">{groupLongTitle(group, zh)}</span>
        {report.count !== undefined ? <span className="ctray-token-count">{report.count}</span> : null}
        {report.tokenMeta ? <span className="ctray-token-meta">{report.tokenMeta}</span> : null}
      </button>
      {report.demo ? <span className="chip gray xs ctray-demo">{zh ? "演示" : "Demo"}</span> : null}
      {error ? <p className="ctray-standalone-error" role={error.tone === "error" ? "alert" : "status"}>{error.text}</p> : null}
      {open ? <div className="ctray-panel-body">{children}</div> : null}
    </div>
  );
}

/** 托盘本体：WorkbenchCanvas 把各块放进 children。 */
export function ComposerTray({ children, demo, legacy }: {
  children: ReactNode;
  /** 预览模式且显示演示标记：常驻条末尾放一个「演示」。 */
  demo?: boolean;
  /** 旧 Runtime 的兼容队列条：自带卡片，原样放在托盘上方。 */
  legacy?: ReactNode;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const panelId = useId();
  const [reports, setReports] = useState<Partial<Record<TraySource, TrayReport>>>({});
  const [slots, setSlots] = useState<Partial<Record<TraySource, HTMLElement>>>({});
  const [open, setOpenState] = useState<TrayGroup | null>(null);
  // 打开方向：后打开的块在条上更靠右时，从右侧进入（兄弟内容横向流动）。
  const [from, setFrom] = useState<1 | -1>(1);
  const reportsRef = useRef(reports);
  reportsRef.current = reports;

  const report = useCallback((source: TraySource, next: TrayReport) => {
    if (sameReport(reportsRef.current[source], next)) return;
    setReports(current => ({ ...current, [source]: next }));
  }, []);
  const slotRefs = useMemo(() => Object.fromEntries(SOURCES.map(source => [source, (node: HTMLElement | null) => {
    setSlots(current => (current[source] === (node ?? undefined) ? current : { ...current, [source]: node ?? undefined }));
  }])) as Record<TraySource, (node: HTMLElement | null) => void>, []);

  const groupPresent = (group: TrayGroup) => SOURCES.some(source => GROUP_OF[source] === group && reports[source]?.present);
  const present = GROUPS.filter(groupPresent);
  const any = present.length > 0;
  const setOpen = useCallback((group: TrayGroup | null) => {
    setOpenState(current => {
      if (group && current && group !== current) setFrom(GROUPS.indexOf(group) > GROUPS.indexOf(current) ? 1 : -1);
      else if (group) setFrom(1);
      return group;
    });
  }, []);
  // 打开的那块离场（最后一条草稿发出去了）：面板收起。
  // 只在汇报变化时检查：刚被信号打开、还没来得及汇报在场的块（定时空态）不会被立刻收起。
  useEffect(() => { if (open && !groupPresent(open)) setOpenState(null); }, [reports]);

  const api = useMemo<TrayApi>(() => ({ report, slot: source => slots[source] ?? null, open, setOpen }), [report, slots, open, setOpen]);

  // ---- 标题区：收起时说最要紧的一件事，展开时说当前这块。
  const candidates = SOURCES
    .map(source => ({ source, report: reports[source] }))
    .filter((row): row is { source: TraySource; report: TrayReport } => !!row.report?.present && !!row.report.headline)
    .sort((a, b) => {
      const error = Number(urgent(b.report.headline!.tone)) - Number(urgent(a.report.headline!.tone));
      return error || RANK[a.source] - RANK[b.source];
    });
  const lead = candidates[0];
  const extraActivity = (reports.handoff?.present ? 1 : 0) + (reports.hints?.present ? 1 : 0);
  const openGroup = useFrozen(open, open !== null);
  const openNote = openGroup ? SOURCES.find(source => GROUP_OF[source] === openGroup && reports[source]?.present && reports[source]?.note) : undefined;
  const leadGroup = lead ? GROUP_OF[lead.source] : null;

  // ---- 卡片进出：先撑开高度再显影；离场时先淡出再收起。
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!any) return;
    const timer = setTimeout(() => setSettled(true), motionMs("slow") + MOTION_SLACK_MS);
    return () => clearTimeout(timer);
  }, [any]);
  const frozenLead = useFrozen(lead, any);
  const frozenPresent = useFrozen(present, any);

  // ---- 面板高度：量出当前块的内容高度，过渡到这个高度。
  const viewport = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const host = viewport.current;
    if (!host) return;
    const panel = open ? host.querySelector<HTMLElement>(`[data-group="${open}"] > .ctray-panel-body`) : null;
    if (!panel) { setHeight(0); return; }
    const measure = () => setHeight(panel.offsetHeight);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [open, slots]);

  const tokens = useRef<Partial<Record<TrayGroup, HTMLButtonElement | null>>>({});
  const toggle = (group: TrayGroup) => setOpen(open === group ? null : group);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      const group = open;
      setOpen(null);
      tokens.current[group]?.focus();
    }
  };
  const chevronTarget = open ? null : (leadGroup ?? frozenPresent[0] ?? null);

  return (
    <TrayContext.Provider value={api}>
      {legacy}
      <div className="ctray" data-open={any || undefined} data-settled={settled || undefined} onKeyDown={onKeyDown}>
        <div className="ctray-fold">
          <div className="ctray-card" inert={any ? undefined : true}>
            <div
              ref={viewport}
              className="ctray-viewport"
              style={{ height }}
              data-from={from}
              aria-hidden={open ? undefined : true}
            >
              {GROUPS.map(group => (
                <section
                  key={group}
                  id={`${panelId}-${group}`}
                  className="ctray-panel"
                  data-group={group}
                  data-active={open === group || undefined}
                  aria-label={groupLongTitle(group, zh)}
                  inert={open === group ? undefined : true}
                >
                  <div className="ctray-panel-body">
                    {SOURCES.filter(source => GROUP_OF[source] === group).map(source => (
                      <div key={source} ref={slotRefs[source]} className="ctray-slot" data-source={source} />
                    ))}
                  </div>
                </section>
              ))}
            </div>
            <div className="ctray-bar">
              <button
                type="button"
                className="ctray-lead"
                data-tone={open ? "plain" : frozenLead?.report.headline?.tone ?? "plain"}
                aria-expanded={open !== null}
                aria-controls={open ? `${panelId}-${open}` : leadGroup ? `${panelId}-${leadGroup}` : undefined}
                onClick={() => {
                  if (open) setOpen(null);
                  else if (leadGroup) setOpen(leadGroup);
                }}
              >
                {open || openGroup && !any ? (
                  <span className="ctray-lead-swap" key={`open-${openGroup}`}>
                    <span className="ctray-lead-mark" data-group={openGroup}><GroupMark group={openGroup!} /></span>
                    <span className="ctray-lead-title">{groupLongTitle(openGroup!, zh)}</span>
                    {openNote ? <span className="ctray-lead-note">{reports[openNote]?.note}</span> : null}
                  </span>
                ) : frozenLead ? (
                  <span className="ctray-lead-swap" key={`lead-${frozenLead.source}-${frozenLead.report.headline!.tone}`}>
                    <span className="ctray-lead-mark" data-group={GROUP_OF[frozenLead.source]} data-tone={frozenLead.report.headline!.tone}>
                      {urgent(frozenLead.report.headline!.tone) ? <Icon name="alert-c" extra="sm" /> : <GroupMark group={GROUP_OF[frozenLead.source]} />}
                    </span>
                    <span className="ctray-lead-text" role={frozenLead.report.headline!.tone === "error" ? "alert" : frozenLead.report.headline!.tone === "warn" ? "status" : undefined}>{frozenLead.report.headline!.text}</span>
                    {frozenLead.report.headline!.meta ? <span className="ctray-lead-meta">{frozenLead.report.headline!.meta}</span> : null}
                  </span>
                ) : null}
              </button>
              {demo ? <span className="chip gray xs ctray-demo">{zh ? "演示" : "Demo"}</span> : null}
              <div className="ctray-tokens" role="toolbar" aria-label={zh ? "托盘分块" : "Tray sections"}>
                {GROUPS.map(group => {
                  const on = groupPresent(group);
                  const sources = SOURCES.filter(source => GROUP_OF[source] === group);
                  const data = sources.map(source => reports[source]).find(row => row?.present) ?? sources.map(source => reports[source]).find(Boolean);
                  const count = group === "activity" ? extraActivity : data?.count;
                  const error = sources.some(source => reports[source]?.present && urgent(reports[source]?.headline?.tone));
                  return (
                    <TokenSlot key={group} on={on}>
                      <button
                        ref={node => { tokens.current[group] = node; }}
                        type="button"
                        className="ctray-token"
                        data-group={group}
                        data-tone={error ? "error" : undefined}
                        aria-expanded={open === group}
                        aria-controls={`${panelId}-${group}`}
                        aria-label={`${groupLongTitle(group, zh)}${count !== undefined && group !== "activity" ? ` ${count}` : ""}`}
                        data-tip={groupLongTitle(group, zh)}
                        tabIndex={on ? undefined : -1}
                        onClick={() => toggle(group)}
                      >
                        <GroupMark group={group} />
                        <span className="ctray-token-label">{groupTitle(group, zh)}</span>
                        {group !== "activity" || (count ?? 0) > 1
                          ? <span className="ctray-token-count" key={count}>{count}</span>
                          : null}
                        {data?.tokenMeta ? <span className="ctray-token-meta">{data.tokenMeta}</span> : null}
                      </button>
                    </TokenSlot>
                  );
                })}
              </div>
              <button
                type="button"
                className="icon-btn small ctray-chevron"
                aria-expanded={open !== null}
                aria-label={open ? (zh ? "收起托盘" : "Collapse tray") : (zh ? "展开托盘" : "Expand tray")}
                data-tip={open ? (zh ? "收起" : "Collapse") : (zh ? "展开" : "Expand")}
                disabled={!open && !chevronTarget}
                onClick={() => setOpen(open ? null : chevronTarget)}
              >
                <Icon name="chevron-u" extra="sm" />
              </button>
            </div>
          </div>
        </div>
        {children}
      </div>
    </TrayContext.Provider>
  );
}

/** 计数标签的位置：进出时宽度从 0 展开 / 收到 0，旁边的标签平滑让位。 */
function TokenSlot({ on, children }: { on: boolean; children: ReactNode }) {
  const content = useFrozen(children, on);
  return <span className="ctray-token-slot" data-on={on || undefined} aria-hidden={on ? undefined : true} inert={on ? undefined : true}>
    <span className="ctray-token-fold">{content}</span>
  </span>;
}
