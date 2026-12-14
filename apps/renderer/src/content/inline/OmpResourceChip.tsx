import { useContext, type ReactNode } from "react";
import { SpillViewer, isSpillUri, isStudioInternalUri, SpillLink } from "../../conversation/SpillLink";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";

export const resourcePattern = /(?:local|artifact|omp|attachment|conflict|git|mr|proc|session|agent|skill|pr|issue):\/\/[^\s<>\])"'\\，。；！？、）]+/giu;
export function isResourceUri(value: string) {
  return /^(?:local|artifact|omp|attachment|conflict|git|mr|proc|session|agent|skill|pr|issue):\/\/[^\s<>"'\\]+$/iu.test(value);
}

export function OmpResourceChip({ uri, children }: { uri: string; children: ReactNode }) {
  const open = useContext(SpillViewer);
  const { t } = useI18n();
  if (isStudioInternalUri(uri) || isSpillUri(uri)) return <SpillLink uri={uri}>{children}</SpillLink>;
  const readable = /^(?:local|omp|attachment|conflict):\/\//i.test(uri);
  return open && readable ? <button type="button" className="md-spill-link" title={uri} onClick={() => open(uri)}>
    <Icon name="file" extra="xs" />{children}
  </button> : <span className="md-resource" title={t("content.unavailable")}>{children}</span>;
}
