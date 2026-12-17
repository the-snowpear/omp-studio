import { memo } from "react";
import { useHydratedTool } from "./tools/useHydratedTool";
import { useI18n } from "../i18n";
import { type ToolView } from "./conversationViewModel";
import { normalizeToolEnvelope, type ToolBodyProps } from "./tools/envelope";
import { createToolRegistry } from "./tools/registry";
import { FallbackToolBody, RestrictedToolBody, ToolCardFrame, ToolCardLive, ToolCodeText, ToolMedia, TruncationMark } from "./tools/primitives";
import { ConfigBody, DocumentationBody, ReadBody, WriteBody } from "./tools/adapters/filesystem";
import { AstEditBody, EditBody, ResolveBody } from "./tools/adapters/edit";
import { FindBody, GlobBody, GrepBody } from "./tools/adapters/search";
import { BashBody, DebugBody, EvalBody, LspBody } from "./tools/adapters/shell";
import { CoordinationBody, HubBody, TaskBody, VibeBody } from "./tools/adapters/agents";
import { ForgeBody } from "./tools/adapters/forge";
import { McpBody } from "./tools/adapters/mcp";
import { MemoryChangeBody, RecallBody, RetainBody } from "./tools/adapters/memory";
import { AskBody, GoalBody, PlanBody, ThinkBody, TodoBody } from "./tools/adapters/planningAndGoal";
import { BrowserBody, ComputerBody, GenerateImageBody, InspectBody, SpeechBody, WebSearchBody } from "./tools/adapters/automationAndMedia";
import { MiscBody } from "./tools/adapters/metaAndMisc";
import "./gitlabTool.css";

export { TruncationMark };
export { TOOL_ROWS_MAX } from "./tools/primitives";
const adapter = createToolRegistry<(props: ToolBodyProps) => React.ReactNode>([
  { kinds: ["read"], body: ReadBody }, { kinds: ["write"], body: WriteBody },
  { kinds: ["documentation"], body: DocumentationBody }, { kinds: ["config"], body: ConfigBody },
  { kinds: ["edit"], body: EditBody }, { kinds: ["ast_edit"], body: AstEditBody },
  { kinds: ["resolve", "reject"], body: ResolveBody },
  { kinds: ["grep", "ast_grep"], body: GrepBody }, { kinds: ["glob"], body: GlobBody },
  { kinds: ["find"], body: FindBody }, { kinds: ["bash"], body: BashBody },
  { kinds: ["debug"], body: DebugBody }, { kinds: ["eval"], body: EvalBody },
  { kinds: ["lsp"], body: LspBody }, { kinds: ["task"], body: TaskBody },
  { kinds: ["wait", "process", "agent_message"], body: CoordinationBody },
  { kinds: ["hub"], body: HubBody }, { kinds: ["vibe"], body: VibeBody },
  { kinds: ["github", "gitlab"], body: ForgeBody },
  { kinds: ["mcp"], body: McpBody }, { kinds: ["retain"], body: RetainBody },
  { kinds: ["memory_edit", "learn"], body: MemoryChangeBody },
  { kinds: ["propose"], body: PlanBody }, { kinds: ["think"], body: ThinkBody },
  { kinds: ["recall", "reflect"], body: RecallBody }, { kinds: ["ask", "askuser"], body: AskBody },
  { kinds: ["todo"], body: TodoBody }, { kinds: ["goal"], body: GoalBody },
  { kinds: ["browser"], body: BrowserBody }, { kinds: ["computer"], body: ComputerBody },
  { kinds: ["web_search", "web"], body: WebSearchBody }, { kinds: ["inspect_image"], body: InspectBody },
  { kinds: ["generate_image"], body: GenerateImageBody }, { kinds: ["tts"], body: SpeechBody },
  { kinds: ["checkpoint", "rewind", "security_scan", "context_notes", "new_context", "manage_skill", "yield", "report_issue"],
    body: MiscBody },
], FallbackToolBody);

export const ToolBody = memo(function ToolBody({ tool, follow }: { tool: ToolView; follow?: boolean }) {
  const { env, slots } = useHydratedTool(normalizeToolEnvelope(tool));
  const { t } = useI18n();
  if (env.restricted) return <RestrictedToolBody tool={tool} />;
  const mcp = env.projection === "mcp-v1";
  const Body = adapter(mcp ? "mcp" : env.kind);
  if (!mcp && env.kind === "think") return <ThinkBody env={env} />;
  return (
    <ToolCardLive.Provider value={follow ?? env.isLive}>
      <ToolCardFrame env={env} slots={slots} follow={follow ?? env.isLive}>
        {env.argsPreview ? <ToolCodeText text={env.argsPreview.text} language={env.kind} className="tc-args-preview" disabled />
          : tool.status === "running" && tool.askPreview ? <div className="tc-ask-preview" aria-live="polite">
          <strong>{tool.askPreview.title ?? t("r195.ask.preview")}</strong>
          {tool.askPreview.questions.map(question => <div key={question.id}>
            <p>{question.prompt}</p>
            {question.options?.map((option, i) => <span className="chip gray xs" key={i}>{option}</span>)}
          </div>)}
        </div> : <Body env={env} />}
        {!mcp && <ToolMedia tool={env.tool} />}
      </ToolCardFrame>
    </ToolCardLive.Provider>
  );
});
