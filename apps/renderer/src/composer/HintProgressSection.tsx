import { useI18n } from "../i18n";
import { TraySection } from "./ComposerTray";

/** 后台整理工具提示：托盘「后台」一组里的一项。只是进度，没有操作。 */
export function HintProgressSection({ skills, mcp }: { skills: number; mcp: number }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const title = zh ? "正在后台整理工具提示" : "Preparing tool hints in the background";
  const skillText = skills > 0 ? (zh ? `${skills} 项技能` : `${skills} ${skills === 1 ? "skill" : "skills"}`) : undefined;
  const mcpText = mcp > 0 ? (zh ? `${mcp} 个 MCP` : `${mcp} MCP`) : undefined;
  const meta = [skillText, mcpText].filter(Boolean).join(" · ");
  return <TraySection
    source="hints"
    label={title}
    report={{
      present: skills > 0 || mcp > 0,
      note: zh ? "完成前照常可用" : "Everything keeps working meanwhile",
      headline: { text: title, tone: "live", ...(meta ? { meta } : {}) },
    }}
  >
    <div className="ctray-row composer-hint-progress" data-kind="task" role="status">
      <span className="ctray-row-mark"><span className="ctray-dot" data-tone="accent" data-live aria-hidden="true" /></span>
      <span className="ctray-row-copy">
        <span className="ctray-row-title" data-live>{title}</span>
        <span className="ctray-row-sub">{zh ? "整理完成前，技能和 MCP 工具照常可用。" : "Skills and MCP tools stay usable until it finishes."}</span>
      </span>
      <span className="ctray-pills">
        {skillText ? <span>{skillText}</span> : null}
        {mcpText ? <span>{mcpText}</span> : null}
      </span>
    </div>
  </TraySection>;
}
