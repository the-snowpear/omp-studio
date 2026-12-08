import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { localizeMentionStatus } from "./MentionMenu";
import type { StudioAgentSnapshot } from "@omp-studio/studio-protocol";

export function ComposerRecipient({ label, agent, onRemove }: { label: string; agent?: StudioAgentSnapshot | undefined; onRemove: () => void }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  return <div className="composer-mode-hint" data-mode="recipient">
    <span className="composer-mode-badge"><Icon name="message" extra="sm" />{zh ? "发送给" : "To"} {label}</span>
    <span className="composer-mode-text">{agent ? localizeMentionStatus(agent.status, zh) : zh ? "收件人不可用" : "Recipient unavailable"}</span>
    <button type="button" className="btn small" onClick={onRemove}>{zh ? "取消收件人" : "Remove recipient"} · Esc</button>
  </div>;
}
