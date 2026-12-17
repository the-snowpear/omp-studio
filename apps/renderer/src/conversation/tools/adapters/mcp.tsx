import type { JsonValue } from "@omp-studio/client-contract";
import { externalImageUrl, ImageView } from "../../../content/inline/ImageView";
import { Icon } from "../../../icons";
import { useI18n } from "../../../i18n";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { MarkdownText } from "../../markdown";
import { type ToolBodyProps, type ToolRecord } from "../envelope";
import { JsonBlock, MediaList, ProgressBar, ScrollPane } from "../primitives";
import { byteSize } from "../ToolOutputMetaFooter";

type McpCall = { name: string; args: ToolRecord; result: ToolRecord };

/** The projection has already removed private fields at source. A wrapper
 * can contain more than one call, each with its own structured labels. */
function mcpCalls(name: string, args: ToolRecord, result: ToolRecord): McpCall[] {
  const calls: McpCall[] = [];
  if (/^mcp(?:__|$)/iu.test(name) || result.mcpToolName || result.structuredContent || result.rawContent) {
    calls.push({ name, args, result });
  }
  const nested = Array.isArray(result.toolCommands) ? result.toolCommands : [];
  for (const dispatch of nested) {
    const tool = jsonRecord(dispatch);
    if (!tool) continue;
    calls.push(...mcpCalls(jsonString(tool.tool) ?? "", jsonRecord(tool.args) ?? {}, jsonRecord(tool.inner) ?? {}));
  }
  const xdev = jsonRecord(result.xdev);
  if (xdev && !calls.length) return mcpCalls(jsonString(xdev.tool) ?? "", jsonRecord(xdev.args) ?? {}, jsonRecord(xdev.inner) ?? {});
  return calls;
}

function PublicResource({ item }: { item: JsonValue }) {
  const { t } = useI18n();
  const entry = jsonRecord(item);
  if (!entry) return null;
  const resource = jsonRecord(entry.resource) ?? entry;
  const uri = jsonString(resource.uri ?? resource.url);
  const mime = jsonString(resource.mimeType);
  const label = jsonString(resource.name ?? resource.title);
  if (entry.type === "text") return null;
  if (entry.type === "image" && typeof entry.mediaIndex === "number") return null;
  if (uri && (mime?.startsWith("image/") || entry.type === "image") && externalImageUrl(uri)) {
    return <ImageView src={uri} alt={label ?? t("content.externalImage")} local={false} resources={false} />;
  }
  // A third party may use exactly the same URI scheme as an internal viewer.
  // Keep it inert, including resource text containing Markdown or HTML.
  return <div className="tc-resource-note">
    <Icon name={entry.type === "audio" ? "pulse" : "file"} extra="xs" />
    <strong>{label ?? t(entry.type === "audio" ? "toolCard.audio" : "toolCard.resource")}</strong>
    {mime && <span>{mime}</span>}
    {typeof resource.byteLength === "number" && <span>{byteSize(resource.byteLength)}</span>}
    {resource.stripped === true && <span>{t("toolCard.mediaMetadata")}</span>}
    {entry.omittedReason !== undefined && <span>{t("toolCard.notIncluded")}</span>}
    {uri && <code>{uri}</code>}
    {jsonString(resource.text) && <pre>{jsonString(resource.text)}</pre>}
  </div>;
}

function McpResult({ call, text, live }: { call: McpCall; text?: string | undefined; live: boolean }) {
  const { t } = useI18n();
  const { name, args, result } = call;
  const server = jsonString(result.serverName);
  const label = jsonString(result.mcpToolName) ?? name;
  const raw = Array.isArray(result.rawContent) ? result.rawContent : [];
  const message = text ?? raw.map(item => jsonString(jsonRecord(item)?.text)).filter(Boolean).join("\n");
  return <section className="tc-mcp">
    <div className="tc-mcp-title">
      <Icon name="plug" extra="sm" />
      {server && <span className="tc-server">[{server}]</span>}
      <code>{label}</code>
    </div>
    {Object.keys(args).length > 0 && <details className="tc-disclosure tc-mcp-args">
      <summary data-marker="none"><Icon name="chevron-r" extra="xs" />{t("toolCard.args")}</summary>
      <JsonBlock value={args} />
    </details>}
    {message && <ScrollPane className="tc-answer tc-markdown">
      <MarkdownText preset="mcp-content" text={message} streaming={live} />
    </ScrollPane>}
    {result.structuredContent !== undefined && <div className="tc-mcp-structured">
      <div className="tc-label">{t("toolCard.structured")}</div>
      <JsonBlock value={result.structuredContent} />
    </div>}
    {raw.map((item, index) => <PublicResource item={item} key={index} />)}
    {!!raw.length && <details className="tc-disclosure">
      <summary data-marker="none"><Icon name="chevron-r" extra="xs" />{t("toolCard.publicContent")} · {raw.length}</summary>
      <JsonBlock value={raw} />
    </details>}
  </section>;
}

export function McpBody({ env }: ToolBodyProps) {
  const { tool, args, result, textOutput, isLive } = env;
  const primary = { name: env.xdevTool ?? tool.toolName, args, result };
  const calls = mcpCalls(primary.name, args, result);
  const nested = calls.length > 1 || calls[0] && calls[0].result !== result;
  return <>
    {tool.progress && isLive && <ProgressBar progress={tool.progress} label={tool.toolName} />}
    {nested && textOutput && <MarkdownText preset="mcp-content" text={textOutput} streaming={isLive} />}
    {(calls.length ? calls : [primary]).map((call, index) =>
      <McpResult key={index} call={call} text={nested ? undefined : textOutput} live={isLive} />)}
    <MediaList value={isLive && tool.images?.length ? tool.images : result.media} />
  </>;
}
