import type { CSSProperties, ReactNode } from "react";
import type { ForgeItemKind } from "@omp-studio/client-contract";
import { Icon, type IconName } from "../icons";
import { useI18n } from "../i18n";
import type { ForgeCheck, ForgeItem } from "./forgeTypes";

export function ForgeCollection({ selected, list, detail }: { selected: boolean; list: ReactNode; detail: ReactNode }) {
  const { t } = useI18n();
  return <div className={selected ? "gh-browser has-detail" : "gh-browser"}>
    <div className="gh-list-pane">{list}</div>
    <section className="gh-detail-pane" aria-label={t("github.detail")}>{detail}</section>
  </div>;
}

const gitlabStatus: Record<string, [string, string]> = {
  success: ["通过", "Passed"], failed: ["失败", "Failed"], running: ["运行中", "Running"],
  pending: ["等待中", "Pending"], created: ["已创建", "Created"], canceled: ["已取消", "Canceled"],
  skipped: ["已跳过", "Skipped"], manual: ["手动", "Manual"], scheduled: ["已计划", "Scheduled"],
};

export function useForgeStatus() {
  const { t, resolvedLanguage } = useI18n();
  return (status: string | undefined) => {
    if (!status) return t("github.noStatus");
    const entry = gitlabStatus[status];
    if (entry) return entry[resolvedLanguage === "zh" ? 0 : 1];
    const key = "github.status." + status;
    const translated = t(key);
    return translated === key ? status : translated;
  };
}

/** Item, check and pipeline states folded into the tones the browser paints with. */
export type ForgeTone = "open" | "done" | "merged" | "closed" | "draft" | "pass" | "fail" | "pending" | "muted";

/** GitHub rollups, GitLab pipeline states and review decisions share one scale. */
export function forgeTone(status: string | undefined): ForgeTone {
  switch (status?.toLowerCase()) {
    case "success": case "passed": case "completed": case "approved": return "pass";
    case "failure": case "failed": case "error": case "timed_out": case "changes_requested": case "action_required": return "fail";
    case "pending": case "expected": case "in_progress": case "queued": case "running": case "created": case "scheduled":
    case "manual": case "preparing": case "waiting_for_resource": case "review_required": return "pending";
    default: return "muted";
  }
}

const BUCKET_TONES: Record<ForgeCheck["bucket"], ForgeTone> = { pass: "pass", fail: "fail", pending: "pending", skipping: "muted", cancel: "muted" };
const TONE_ICONS: Partial<Record<ForgeTone, IconName>> = { pass: "check", fail: "x", pending: "clock", muted: "slash" };

export function forgeToneIcon(tone: ForgeTone): IconName {
  return TONE_ICONS[tone] ?? "slash";
}

/** The tone and icon of a merge request, pull request or issue in its list row and heading. */
export function forgeItemLook(kind: ForgeItemKind, item: Pick<ForgeItem, "state" | "draft">): { tone: ForgeTone; icon: IconName } {
  if (kind !== "pr") return item.state === "open" ? { tone: "open", icon: "issue" } : { tone: "done", icon: "check" };
  if (item.draft) return { tone: "draft", icon: "pull-request" };
  if (item.state === "merged") return { tone: "merged", icon: "fork" };
  return { tone: item.state === "open" ? "open" : "closed", icon: "pull-request" };
}

/** A status word in a pill. Without a status there is nothing to say, so nothing renders. */
export function ForgeStatusPill({ status, prefix }: { status: string | undefined; prefix?: string }) {
  const text = useForgeStatus();
  if (!status) return null;
  const tone = forgeTone(status);
  return <span className="gh-pill gh-tone" data-tone={tone}>
    <Icon name={forgeToneIcon(tone)} extra="xs" />
    {prefix ? <b>{prefix}</b> : null}
    {text(status)}
  </span>;
}

const LABEL_TINTS = ["violet", "blue", "teal", "orange", "pink", "cyan", "lime", "indigo", "rose", "green"] as const;
const KNOWN_LABELS: Readonly<Record<string, (typeof LABEL_TINTS)[number]>> = {
  bug: "rose", regression: "rose", security: "orange", enhancement: "teal", feature: "teal",
  docs: "blue", documentation: "blue", question: "indigo", "good first issue": "violet",
};

/** A stable tint per name, so a label or an author keeps its colour across lists and reloads. */
export function forgeTint(name: string): string {
  const known = KNOWN_LABELS[name.toLowerCase()];
  if (known) return `var(--tint-${known})`;
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.codePointAt(0)!) >>> 0;
  return `var(--tint-${LABEL_TINTS[hash % LABEL_TINTS.length]})`;
}

export function ForgeLabels({ labels }: { labels: readonly string[] }) {
  if (!labels.length) return null;
  return <span className="gh-labels">{labels.map(name => <span key={name} className="gh-label" style={{ "--tint": forgeTint(name) } as CSSProperties}>{name}</span>)}</span>;
}

export function ForgeAvatar({ name }: { name: string }) {
  const initial = Array.from(name.trim())[0]?.toUpperCase() ?? "?";
  return <span className="gh-avatar" aria-hidden="true" style={{ "--tint": forgeTint(name) } as CSSProperties}>{initial}</span>;
}

const TALLY_ORDER = ["fail", "pending", "pass", "muted"] as const;

export function ForgeChecks({ checks }: { checks: readonly ForgeCheck[] }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const status = useForgeStatus();
  if (!checks.length) return <p className="gh-quiet">{t("github.noChecks")}</p>;
  const counts = { fail: 0, pending: 0, pass: 0, muted: 0 };
  for (const check of checks) counts[BUCKET_TONES[check.bucket] as keyof typeof counts]++;
  const tallyLabel: Record<keyof typeof counts, string> = zh
    ? { fail: "失败", pending: "进行中", pass: "通过", muted: "已跳过" }
    : { fail: "failed", pending: "pending", pass: "passed", muted: "skipped" };
  return <div className="gh-checks-block">
    <div className="gh-checks-summary">
      <div className="gh-checks-summary-row">
        <strong>{zh ? `${checks.length} 项检查` : `${checks.length} ${checks.length === 1 ? "check" : "checks"}`}</strong>
        <span className="gh-checks-tally">{TALLY_ORDER.filter(tone => counts[tone]).map(tone => <span key={tone} className="gh-tally-item gh-tone" data-tone={tone}><i />{counts[tone]} {tallyLabel[tone]}</span>)}</span>
      </div>
      <span className="gh-checks-bar" aria-hidden="true">
        {(["pass", "fail", "pending", "muted"] as const).map(tone => counts[tone] ? <i key={tone} className="gh-tone" data-tone={tone} style={{ flexGrow: counts[tone] }} /> : null)}
      </span>
    </div>
    <ul className="gh-checks">{checks.map((check, index) => {
      const tone = BUCKET_TONES[check.bucket];
      return <li key={check.name + ":" + index} style={{ "--i": Math.min(index, 10) } as CSSProperties}>
        <span className="gh-check-icon gh-tone" data-tone={tone}><Icon name={forgeToneIcon(tone)} extra="xs" /></span>
        <span className="gh-check-name">
          {check.link ? <a href={check.link} target="_blank" rel="noreferrer">{check.name}</a> : <span>{check.name}</span>}
          {check.workflow ? <small>{check.workflow}</small> : null}
        </span>
        <span className="gh-pill gh-tone" data-tone={tone}>{status(check.state)}</span>
      </li>;
    })}</ul>
  </div>;
}
