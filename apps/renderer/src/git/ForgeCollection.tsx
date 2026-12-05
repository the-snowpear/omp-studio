import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import type { ForgeCheck } from "./forgeTypes";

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

export function ForgeChecks({ checks }: { checks: readonly ForgeCheck[] }) {
  const { t } = useI18n();
  const status = useForgeStatus();
  if (!checks.length) return <p className="muted">{t("github.noChecks")}</p>;
  return <ul className="gh-checks">{checks.map((check, index) => <li key={check.name + ":" + index}>
    <span className={"gh-check " + check.bucket}>{status(check.state)}</span>
    {check.link ? <a href={check.link} target="_blank" rel="noreferrer">{check.name}</a> : <span>{check.name}</span>}
  </li>)}</ul>;
}
