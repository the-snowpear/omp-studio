import type { ModelAuthProviderSummary } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";

type Deprecation = NonNullable<ModelAuthProviderSummary["deprecation"]>;

export function retirementLabel(status: Deprecation["status"], zh: boolean) {
  return status === "sunset" ? (zh ? "已停服" : "Retired") : (zh ? "即将停服" : "Retiring soon");
}

export function ProviderDeprecation({ info }: { info: Deprecation | undefined }) {
  const zh = useI18n().resolvedLanguage === "zh";
  if (!info) return null;
  const date = info.sunsetDate && new Date(info.sunsetDate);
  const formatted = date && Number.isFinite(date.getTime())
    ? date.toLocaleDateString(zh ? "zh-CN" : "en-US", { dateStyle: "long", timeZone: "UTC" }) : info.sunsetDate;
  return <div className={`model-retirement ${info.status}`} role="status">
    <Icon name="alert" extra="sm" />
    <div><strong>{retirementLabel(info.status, zh)}</strong>
      {formatted ? <> · <time dateTime={info.sunsetDate}>{formatted}</time></> : null}
      {info.message ? <div>{info.message}</div> : null}
    </div>
  </div>;
}
