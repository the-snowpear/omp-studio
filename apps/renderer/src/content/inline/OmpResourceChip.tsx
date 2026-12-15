import { useContext, type ReactNode } from "react";
import { BrowserLink } from "../../browser/browserLinks";
import { SpillViewer } from "../../conversation/SpillLink";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { usePreviewMode } from "../../preview/PreviewContext";
import { CopyControl } from "../blocks/CopyControl";
import { InternalResourceRouter, resourceAction } from "../resourceRoutes";

export function OmpResourceChip({ uri, children, readOnly }: { uri: string; children: ReactNode; readOnly: boolean }) {
  const router = useContext(InternalResourceRouter);
  const legacy = useContext(SpillViewer);
  const { preview } = usePreviewMode();
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const routes = router?.preview === preview ? router : { preview, read: preview || router ? undefined : legacy };
  const action = resourceAction(uri, routes, readOnly);
  if (!action) {
    const reason = !routes.read && /^(?:omp|git|mr|local|attachment|conflict|proc|artifact):/iu.test(uri)
      ? (zh ? "需要连接支持资源读取的 Runtime" : "Connect a Runtime with resource reading support")
      : readOnly ? (zh ? "此内容只允许查看资源" : "This content only allows reading resources")
        : (zh ? "当前会话无法打开此资源" : "This resource cannot be opened in this session");
    return <span className="md-resource is-unavailable" title={reason + " · " + uri}>
      <Icon name="lock" extra="xs" /><span>{children}</span>
      <CopyControl value={uri} label={zh ? "复制资源地址" : "Copy resource URI"} />
    </span>;
  }
  const label = <><Icon name={action.icon} extra="xs" /><span>{children}</span></>;
  if ("href" in action) return <span className="md-resource"><BrowserLink href={action.href}>{label}<Icon name="external" extra="xs" /></BrowserLink></span>;
  return <button type="button" className="md-spill-link md-resource" data-tip={uri} onClick={action.run}>{label}</button>;
}
