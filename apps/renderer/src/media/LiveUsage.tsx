import type { LiveCallUsage } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";

export function LiveUsage({ usage }: { usage: LiveCallUsage }) {
  const zh = useI18n().resolvedLanguage === "zh";
  const format = new Intl.NumberFormat(zh ? "zh-CN" : "en", { maximumFractionDigits: 2 });
  const minutes = Math.floor(usage.seconds / 60);
  const remainder = format.format(usage.seconds % 60);
  const duration = minutes ? (zh ? `${minutes} 分 ${remainder} 秒` : `${minutes}m ${remainder}s`) : (zh ? `${remainder} 秒` : `${remainder}s`);
  const estimate = [
    usage.usdBudgetEquivalent !== undefined && "$" + format.format(usage.usdBudgetEquivalent),
    usage.paidCreditsEquivalent !== undefined && `${format.format(usage.paidCreditsEquivalent)} ${zh ? "额度" : "credits"}`,
  ].filter(Boolean).join(" / ");
  return <span className="live-usage">
    <Icon name="clock" extra="sm" />
    {usage.final ? (zh ? "计费时长" : "Billable duration") : (zh ? "已报告时长" : "Reported duration")} {duration}
    {estimate && <span>{zh ? "预算估算" : "Estimated budget equivalent"} {estimate}</span>}
  </span>;
}
