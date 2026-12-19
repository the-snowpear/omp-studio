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
import { GROUP_OF, GROUPS, SOURCES, trayModel, urgent, type TrayGroup, type TrayReport, type TrayReports, type TraySource } from "./trayModel";
import "./composerTray.css";

interface TrayApi {
  report(source: TraySource, report: TrayReport): void;
  slot(source: TraySource): HTMLElement | null;
  open: TrayGroup | null;
  setOpen(group: TrayGroup | null): void;
}

const TrayContext = createContext<TrayApi | null>(null);

function groupTitle(group: TrayGroup, zh: boolean): string {
  switch (group) {
    case "session": return zh ? "会话" : "Session";
    case "recovery": return zh ? "恢复" : "Recovery";
    case "activity": return zh ? "后台任务" : "Background";
    case "submitted": return zh ? "已提交" : "Submitted";
    case "scheduled": return zh ? "定时" : "Scheduled";
    case "drafts": return zh ? "草稿" : "Drafts";
  }
}
/** 面板标题用全称，计数标签用短称。 */
function groupLongTitle(group: TrayGroup, zh: boolean): string {
  switch (group) {
    case "session": return zh ? "会话提示" : "Session notices";
    case "recovery": return zh ? "发送恢复" : "Message recovery";
    case "activity": return zh ? "后台任务" : "Background tasks";
    case "submitted": return zh ? "已提交" : "Submitted";
    case "scheduled": return zh ? "定时提示词" : "Scheduled prompts";
    case "drafts": return zh ? "本地草稿" : "Local drafts";
  }
}
const GROUP_ICON: Record<Exclude<TrayGroup, "activity">, IconName> = {
  recovery: "undo",
  session: "layers",
  submitted: "queue",
  scheduled: "clock",
  drafts: "draft-pencil",
};

function GroupMark({ group }: { group: TrayGroup }) {
  if (group === "activity") return <span className="ctray-pulse" aria-hidden="true" />;
  return <Icon name={GROUP_ICON[group]} extra="sm" />;
}

/** 让一个块在常驻条、面板里出现。没有托盘时独立渲染。 */
interface TraySectionProps {
  headerSlot?: ReactNode;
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
}

export function TraySection(props: TraySectionProps) {
  const { source, report, keepWhileOpen, openSignal, children } = props;
  const tray = useContext(TrayContext);
  const group = GROUP_OF[source];
  const present = report.present || (!!keepWhileOpen && tray?.open === group);
  const reportTo = tray?.report;
  useLayoutEffect(() => {
    reportTo?.(source, present ? { ...report, present } : { present: false });
  }, [reportTo, source, report, present]);
  useLayoutEffect(() => () => reportTo?.(source, { present: false }), [reportTo, source]);
  const signal = useRef(openSignal);
  useEffect(() => {
    if (signal.current === openSignal) return;
    signal.current = openSignal;
    if (openSignal !== undefined && (present || keepWhileOpen)) tray?.setOpen(group);
  });
  if (!tray) return <StandaloneSection {...props} />;
  // Animate the container only. A sibling may keep this panel open.
  if (!present) return null;
  const target = tray.slot(source);
  return target ? createPortal(children, target) : null;
}

/** 没有托盘时：一个计数头 + 可展开的面板，供单测和独立使用。 */
function StandaloneSection({ source, label, report, keepWhileOpen, openSignal, headerSlot, children }: TraySectionProps) {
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
      <div className="ctray-standalone-head">
        <button type="button" className="ctray-token" aria-expanded={open} onClick={() => setOpen(!open)}>
          <GroupMark group={group} />
          <span className="ctray-token-label">{groupLongTitle(group, zh)}</span>
          {report.count !== undefined ? <span className="ctray-token-count">{report.count}</span> : null}
          {report.tokenMeta ? <span className="ctray-token-meta">{report.tokenMeta}</span> : null}
        </button>
        {report.demo ? <span className="chip gray xs ctray-demo">{zh ? "演示" : "Demo"}</span> : null}
        {headerSlot}
      </div>
      {error ? <p className="ctray-standalone-error" role={error.tone === "error" ? "alert" : "status"}>{error.text}</p> : null}
      {open ? <div className="ctray-panel-body">{children}</div> : null}
    </div>
  );
}

/** 托盘本体：WorkbenchCanvas 把各块放进 children。 */
export function ComposerTray({ children, demo }: {
  children: ReactNode;
  /** 预览模式且显示演示标记：常驻条末尾放一个「演示」。 */
  demo?: boolean;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const panelId = useId();
  const [reports, setReports] = useState<TrayReports>({});
  const [slots, setSlots] = useState<Partial<Record<TraySource, HTMLElement>>>({});
  const [{ open, from }, setPanel] = useState<{ open: TrayGroup | null; from: number }>({ open: null, from: 1 });
  const report = useCallback((source: TraySource, next: TrayReport) => {
    setReports(current => {
      if (!next.present && !current[source]?.present) return current;
      return { ...current, [source]: next };
    });
  }, []);
  const slotRefs = useMemo(() => Object.fromEntries(SOURCES.map(source => [source, (node: HTMLElement | null) => {
    setSlots(current => (current[source] === (node ?? undefined) ? current : { ...current, [source]: node ?? undefined }));
  }])) as Record<TraySource, (node: HTMLElement | null) => void>, []);

  const { groups, leadGroup, headline } = trayModel(reports);
  const any = leadGroup !== null;
  const openNote = groups.find(item => item.group === open)?.note;
  const setOpen = useCallback((group: TrayGroup | null) => {
    setPanel(current => {
      if (current.open === group) return current;
      const backwards = group && current.open && GROUPS.indexOf(group) < GROUPS.indexOf(current.open);
      return { open: group, from: backwards ? -1 : 1 };
    });
  }, []);
  // A /schedule request can open the empty panel before it reports in.
  useEffect(() => {
    if (open && !groups.some(item => item.group === open && item.present)) setOpen(null);
  }, [reports]);

  const api = useMemo<TrayApi>(() => ({ report, slot: source => slots[source] ?? null, open, setOpen }), [report, slots, open, setOpen]);

  // ---- 卡片进出：先撑开高度再显影；离场时先淡出再收起。
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    setSettled(false);
    if (!any) return;
    const timer = setTimeout(() => setSettled(true), motionMs("slow") + MOTION_SLACK_MS);
    return () => clearTimeout(timer);
  }, [any]);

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
  const toggleLead = () => setOpen(open ? null : leadGroup);

  return (
    <TrayContext.Provider value={api}>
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
                data-tone={open ? "plain" : headline?.tone ?? "plain"}
                aria-expanded={open !== null}
                aria-controls={open ? `${panelId}-${open}` : leadGroup ? `${panelId}-${leadGroup}` : undefined}
                onClick={toggleLead}
              >
                {open ? (
                  <span className="ctray-lead-swap" key={open}>
                    <span className="ctray-lead-mark" data-group={open}><GroupMark group={open} /></span>
                    <span className="ctray-lead-title">{groupLongTitle(open, zh)}</span>
                    {openNote ? <span className="ctray-lead-note">{openNote}</span> : null}
                  </span>
                ) : leadGroup ? (
                  <span className="ctray-lead-swap" key={`lead-${leadGroup}-${headline?.tone}`}>
                    <span className="ctray-lead-mark" data-group={leadGroup} data-tone={headline?.tone}>
                      {urgent(headline?.tone) ? <Icon name="alert-c" extra="sm" /> : <GroupMark group={leadGroup} />}
                    </span>
                    <span className="ctray-lead-text" role={headline?.tone === "error" ? "alert" : headline?.tone === "warn" ? "status" : undefined}>{headline?.text || groupLongTitle(leadGroup, zh)}</span>
                    {headline?.meta ? <span className="ctray-lead-meta">{headline.meta}</span> : null}
                  </span>
                ) : null}
              </button>
              {demo ? <span className="chip gray xs ctray-demo">{zh ? "演示" : "Demo"}</span> : null}
              <div className="ctray-tokens" role="toolbar" aria-label={zh ? "托盘分块" : "Tray sections"}>
                {groups.map(({ group, present: on, count, meta, tone }) => (
                  <TokenSlot key={group} on={on}>
                    <button
                      ref={node => { tokens.current[group] = node; }}
                      type="button"
                      className="ctray-token"
                      data-group={group}
                      data-tone={urgent(tone) ? tone : undefined}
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
                      {meta ? <span className="ctray-token-meta">{meta}</span> : null}
                    </button>
                  </TokenSlot>
                ))}
              </div>
              <button
                type="button"
                className="icon-btn small ctray-chevron"
                aria-expanded={open !== null}
                aria-label={open ? (zh ? "收起托盘" : "Collapse tray") : (zh ? "展开托盘" : "Expand tray")}
                data-tip={open ? (zh ? "收起" : "Collapse") : (zh ? "展开" : "Expand")}
                disabled={!any}
                onClick={toggleLead}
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
  return <span className="ctray-token-slot" data-on={on || undefined} aria-hidden={on ? undefined : true} inert={on ? undefined : true}>
    <span className="ctray-token-fold">{children}</span>
  </span>;
}
