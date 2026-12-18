// Groups define the visual order. Handoff and tool hints share a panel.
export const GROUPS = ["recovery", "session", "activity", "submitted", "scheduled", "drafts"] as const;
export type TrayGroup = typeof GROUPS[number];
export const GROUP_OF = {
  recovery: "recovery",
  session: "session",
  outbox: "drafts",
  handoff: "activity",
  hints: "activity",
  submitted: "submitted",
  scheduled: "scheduled",
  drafts: "drafts",
} as const satisfies Record<string, TrayGroup>;
export type TraySource = keyof typeof GROUP_OF;
export const SOURCES = Object.keys(GROUP_OF) as TraySource[];

export type TrayTone = "error" | "warn" | "live" | "plain";
interface TrayHeadline {
  text: string;
  meta?: string;
  tone?: TrayTone;
}

export interface TrayReport {
  present: boolean;
  count?: number;
  tokenMeta?: string;
  headline?: TrayHeadline | undefined;
  note?: string;
  demo?: boolean;
}

export type TrayReports = Partial<Record<TraySource, TrayReport>>;
export const urgent = (tone: TrayTone | undefined) => tone === "error" || tone === "warn";

// An unconfirmed send always leads. Other errors precede background work
// and queued drafts, independently of the order of buttons in the bar.
const priority: readonly TraySource[] = ["recovery", "outbox", "session", "handoff", "hints", "drafts", "submitted", "scheduled"];

export function trayModel(reports: TrayReports) {
  const active = priority.filter(source => reports[source]?.present);
  const groups = GROUPS.map(group => {
    const sources = active.filter(source => GROUP_OF[source] === group);
    const [first] = sources;
    const data = first ? reports[first] : undefined;
    return {
      group,
      present: sources.length > 0,
      count: group === "activity" ? sources.length : data?.count,
      meta: data?.tokenMeta,
      note: data?.note,
      tone: data?.headline?.tone,
    };
  });
  const source = active.find(key => key === "recovery" || reports[key]?.headline?.tone === "error")
    ?? active.find(key => reports[key]?.headline?.tone === "warn")
    ?? active.find(key => reports[key]?.headline)
    ?? active[0];
  return { groups, leadGroup: source ? GROUP_OF[source] : null, headline: source ? reports[source]?.headline : undefined };
}
