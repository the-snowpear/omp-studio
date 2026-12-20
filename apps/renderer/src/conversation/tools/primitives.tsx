import { referenceLocation } from "../../files/references";
import { useInlineDiff } from "./useInlineDiff";
import type { LocaleDictionary } from "../../i18n/locales/zh";
import { publicResultData } from "./cardText";
import { ChunkedRows, ChunkedText } from "../textChunks";
import { type ComponentProps, createContext, useContext, useMemo, useRef, useState } from "react";
import { ComputerToolMedia } from "../../computer/ComputerToolMedia";
import type { EditDiffRow } from "./extractChanges";
import { computerToolMedia, hasComputerMedia } from "../toolMedia";
import { jsonStringArray } from "./values";
import { openableToolFilePath, resolveFileIconMeta } from "../filePathMeta";
import { resolveToolTextOutput, type ToolBodyProps } from "./envelope";
import { toolKind } from "./registry";
import { type GrepMatchRange } from "../grepMatches";
import { type GrepSearch, renderGrepMatches, useGrepMatches } from "../grepHighlight";
import { Icon } from "../../icons";
import { JsonTree } from "../JsonTree";
import { type JsonValue } from "@omp-studio/client-contract";
import { ContentView } from "../../content";
import { RasterPreview, TerminalGraphicView } from "../../TerminalGraphicView";
import { TerminalGraphicsDecoder } from "../../terminalGraphics";
import type { ToolCardScroll } from "../useToolCardFollowScroll";
import { OpenCardDocument, ToolButton } from "./CardActions";
import { type ToolView, jsonRecord } from "../conversationViewModel";
import { WorkTapeDetailsView } from "../WorkTapeDetailsView";
import { renderHighlightTokens, useCodeHighlight, useHighlightedBatch, useHighlightedLines } from "../../highlight/toolCodeHighlight";
import { useI18n } from "../../i18n";
import { useToolFileLink } from "../../files/fileLinks";

export { ToolCardFrame } from "./ToolCardFrame";
export { ToolOutputMetaFooter } from "./ToolOutputMetaFooter";

export const ToolCardLive = createContext(false);

export function ScrollPane({ containerRef, className, ...props }: Omit<ComponentProps<typeof ToolCardScroll>, "follow">) {
  const live = useContext(ToolCardLive);
  return <div {...props} ref={containerRef} className={live ? `${className ?? ""} is-live` : className}
    data-live={live ? "tail" : undefined} />;
}

export function TruncationMark() {
  const zh = useI18n().resolvedLanguage === "zh";
  return (
    <span className="chip gray xs" role="note" aria-label={zh ? "已截断" : "Truncated"}>
      {zh ? "已截断" : "Truncated"}
    </span>
  );
}

export function displayValue(value: JsonValue | undefined): string | number | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "boolean") return value ? "true" : "false";
  return JSON.stringify(value);
}

type ToolField = keyof LocaleDictionary["toolField"];

export function Kv({ pairs }: { pairs: ReadonlyArray<readonly [ToolField, JsonValue | undefined]> }) {
  const { t } = useI18n();
  const bits = pairs.filter((pair) => pair[1] !== undefined && pair[1] !== "" && pair[1] !== null);
  if (bits.length === 0) return null;
  return (
    <div className="tc-kv">
      {bits.map(([label, value]) => (
        <span key={label} className="kv">
          <span className="k">{t("toolField." + label)}</span>
          <span className="v">{typeof value === "boolean" ? t(value ? "toolCard.yes" : "toolCard.no") : String(displayValue(value))}</span>
        </span>
      ))}
    </div>
  );
}

export function useLocalPage<T>(all: readonly T[], limit = 50) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const count = all.length - limit;
  const items = useMemo(() => count > 0 && !expanded ? all.slice(0, limit) : all, [all, count, limit, expanded]);
  return {
    items,
    control: count > 0 ? <button type="button" className="tc-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Icon name={expanded ? "chevron-u" : "chevron-d"} extra="xs" />
      {expanded ? t("toolCard.less") : t("toolCard.more", { count })}
    </button> : null,
  };
}

export function MediaList({ value, alt }: { value: unknown; alt?: string }) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const items = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const page = useLocalPage(items, 8);
  const resolvedAlt = alt ?? (zh ? "图片" : "Image");
  return items.length === 0 ? null : <div className="tool-media-list">{page.items.map((item, i) => <RasterPreview key={i} value={item} alt={resolvedAlt} />)}{page.control}</div>;
}

export function ToolMedia({ tool }: { tool: ToolView }) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const data = jsonRecord(tool.result?.data);
  const computer = hasComputerMedia(tool);
  const items = useMemo(() => computer ? computerToolMedia(tool) : [], [computer, tool]);
  const output = resolveToolTextOutput(tool);
  const graphics = useMemo(() => output?.includes("\u001b")
    ? new TerminalGraphicsDecoder().push(output) : { images: [], errors: [] }, [output]);
  const media = data?.media ?? data?.image ?? data?.images ?? data?.screenshot ??
    (data?.screenshotData && { data: data.screenshotData, mimeType: data.mimeType });
  const omitted = tool.result?.mediaSummary?.omittedCount ?? (typeof data?.mediaOmitted === "number" ? data.mediaOmitted : 0);
  return <>
    {tool.status === "running" && tool.images?.length ? <div className="tc-stream-images">
      {tool.images.map((image, index) => <img key={index} src={`data:${image.mimeType};base64,${image.data}`} width={image.width} height={image.height} alt={zh ? `图${index + 1}` : `Img${index + 1}`} />)}
    </div> : null}
    {computer ? <ComputerToolMedia items={items} /> : toolKind(tool) !== "eval" ? <MediaList value={media} /> : null}
    {graphics.images.map((image, index) => <TerminalGraphicView key={index} image={image} />)}
    {graphics.errors.map((error, index) => <p role="status" key={index}>{error}</p>)}
    {omitted > 0 && <p role="status">{zh ? `${omitted} 张图片因超出大小限制或格式不受支持已省略` : `${omitted} image(s) omitted due to format or size limits`}</p>}
  </>;
}

/** Bound line DOM independently of the transcript's virtual row count. */
export const TOOL_ROWS_MAX = 1500;

export function capRows<T>(rows: readonly T[], max = TOOL_ROWS_MAX): { rows: readonly T[]; omitted: number } {
  if (rows.length <= max) return { rows, omitted: 0 };
  return { rows: rows.slice(0, max), omitted: rows.length - max };
}

export function OmittedRows({ count }: { count: number }) {
  const { t, resolvedLanguage } = useI18n();
  const open = useContext(OpenCardDocument);
  return <div className="tc-note tc-omitted-rows">
    {resolvedLanguage === "zh" ? `另有 ${count} 行未展示` : `${count} more ${count === 1 ? "line" : "lines"} omitted`}
    {open && <ToolButton icon="external" label={t("content.openDocument")} onClick={open} />}
  </div>;
}

export function ToolMarkdown({ text }: { text: string }) {
  const live = useContext(ToolCardLive);
  const capped = useMemo(() => {
    // 流式时不截尾，也不逐帧 split 全文；结束后再应用工具卡的行数上限。
    if (live) return { text, omitted: 0 };
    const { rows, omitted } = capRows(text.split("\n"));
    return { text: omitted ? rows.join("\n") : text, omitted };
  }, [live, text]);
  return <>
    <ContentView preset="tool-output" text={capped.text} streaming={live} />
    {capped.omitted > 0 ? <OmittedRows count={capped.omitted} /> : null}
  </>;
}

export function parsePositiveLine(value: string | number | undefined): number | undefined {
  if (typeof value === "number") return Number.isInteger(value) && value >= 1 ? value : undefined;
  if (typeof value !== "string") return undefined;
  const match = /^\s*(\d+)/.exec(value);
  if (!match) return undefined;
  const parsed = Number(match[1]);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

function hasTextSelection(target: EventTarget | null): boolean {
  const doc = target instanceof Node ? target.ownerDocument : document;
  const selection = doc?.defaultView?.getSelection?.() ?? window.getSelection?.();
  return Boolean(selection && selection.toString().length > 0);
}

export function ToolFileRow({ path, link = path, suffix, allowDirectory = false, probe = true }: {
  path: string; link?: string | null | undefined; suffix?: string; allowDirectory?: boolean; probe?: boolean;
}) {
  const meta = resolveFileIconMeta(path, { allowBareName: true, allowDirectory });
  const fileLink = useToolFileLink({
    ...(link && referenceLocation(link)),
    path: openableToolFilePath(link ?? undefined, { allowBareName: true, allowDirectory }),
    allowDirectory,
    probe,
    defaultRegion: "right",
  });
  const inner = (
    <>
      {meta ? (
        <span className="tt-file-icon" aria-hidden="true">
          <Icon name={meta.icon} extra="sm" />
        </span>
      ) : null}
      <span className="tt-file-name">{path}</span>
      {suffix ? <span className="tt-file-meta">{suffix}</span> : null}
    </>
  );
  if (!fileLink.openable) {
    return (
      <div
        className="tt-file"
        data-ftype={meta?.ftype ?? undefined}
        data-secret={meta?.secret || undefined}
        onMouseEnter={meta ? fileLink.refresh : undefined}
      >
        {inner}
      </div>
    );
  }
  return (
    <>
      <button
        type="button"
        className={`tt-file is-openable${fileLink.kind === "directory" ? " is-directory" : ""}`}
        data-ftype={meta?.ftype ?? undefined}
        data-secret={meta?.secret || undefined}
        data-tip={fileLink.tip}
        aria-busy={fileLink.opening || undefined}
        onMouseEnter={fileLink.refresh}
        onFocus={fileLink.refresh}
        onContextMenu={fileLink.onContextMenu}
        onClick={() => { void fileLink.activate(); }}
      >
        {inner}
      </button>
      {fileLink.menu}
    </>
  );
}

export function MatchHitRow({
  filePath,
  line,
  text,
  tokens,
  matchRanges,
  probe,
}: {
  filePath: string;
  line: string;
  text: string;
  tokens: ReturnType<typeof useHighlightedBatch>[number];
  matchRanges: readonly GrepMatchRange[] | undefined;
  probe: boolean;
}) {
  const lineNumber = parsePositiveLine(line);
  const fileLink = useToolFileLink({
    path: openableToolFilePath(filePath, { allowBareName: true }),
    line: lineNumber,
    probe,
    defaultRegion: "right",
  });
  return (
    <>
      <div
        className={`tt-hit${fileLink.openable ? " is-openable" : ""}`}
        data-tip={fileLink.openable ? fileLink.tip : undefined}
        onMouseEnter={fileLink.refresh}
        onContextMenu={fileLink.onContextMenu}
        onClick={fileLink.openable ? (event) => {
          if (hasTextSelection(event.target)) return;
          void fileLink.activate();
        } : undefined}
      >
        {fileLink.openable && lineNumber
          ? <button type="button" className="m-line is-openable" onFocus={fileLink.refresh}
            onClick={event => { event.stopPropagation(); void fileLink.activate(); }}>{line}</button>
          : <span className="m-line">{line}</span>}
        <span className="m-text">{renderGrepMatches(text, matchRanges, tokens)}</span>
      </div>
      {fileLink.menu}
    </>
  );
}

export function CodeLines({ lines, start = 1, lineNumbers, language }: {
  lines: readonly string[]; start?: number; lineNumbers?: readonly JsonValue[] | undefined; language?: string | undefined;
}) {
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDivElement>(null);
  const capped = capRows(lines);
  const tokenLines = useHighlightedLines(language, capped.rows, { disabled: live, rootRef });
  return (
    <ScrollPane containerRef={rootRef} className="tc-code tool-card-scroll" data-tool-scroll="both">
      <ChunkedRows
        count={capped.rows.length}
        chunkClassName="cv-chunk-rows"
        renderRow={(index) => {
          const row = capped.rows[index] ?? "";
          const tokens = tokenLines?.[index];
          return (
            <div key={index} className="cl">
              <span className="ln">{lineNumbers?.[index] === null ? "…" : String(lineNumbers?.[index] ?? (start + index))}</span>
              <span className="lx">{tokens && tokens.length > 0 ? renderHighlightTokens(tokens) : (row || "\u00a0")}</span>
            </div>
          );
        }}
      />
      {capped.omitted > 0 ? <OmittedRows count={capped.omitted} /> : null}
    </ScrollPane>
  );
}

function prettyJson(value: JsonValue): string {
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2);
}

export function ToolCodeText({ text, language, className, disabled = false }: {
  text: string; language: string; className: string; disabled?: boolean;
}) {
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDivElement>(null);
  const tokens = useCodeHighlight(language, text, { disabled: disabled || live, rootRef });
  return <ScrollPane containerRef={rootRef} className={`codeblock ${className}`}>{tokens?.length ? renderHighlightTokens(tokens) : text}</ScrollPane>;
}

export function JsonBlock({ value }: { value: JsonValue }) {
  if (value !== null && typeof value === "object") return <ScrollPane className="codeblock tc-json"><JsonTree value={value} /></ScrollPane>;
  return <ToolCodeText text={prettyJson(value)} language="json" className="tc-json" />;
}

/** Preserve the three independent public surfaces even when a tool also
 * provides a short summary. Never dump the raster payload a second time. */
export function FallbackToolBody({ env }: ToolBodyProps) {
  const { t } = useI18n();
  const { args, tool, textOutput } = env;
  const data = publicResultData(env);
  return <>
    {tool.arguments !== undefined && <>
      <div className="tc-label">{t("toolCard.args")}</div>
      <JsonBlock value={env.xdevTool ? args : tool.arguments} />
    </>}
    {data !== undefined && <>
      <div className="tc-label">{t("toolCard.data")}</div>
      <JsonBlock value={data} />
    </>}
    {textOutput !== undefined && <>
      <div className="tc-label">{t("toolCard.output")}</div>
      <ScrollPane className="codeblock"><ChunkedText text={textOutput} /></ScrollPane>
    </>}
  </>;
}

function prettyText(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return value;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return value;
  }
}

export function stringLines(value: JsonValue | undefined): string[] | undefined {
  const listed = jsonStringArray(value);
  if (listed) return listed;
  if (typeof value === "string") return value.split("\n");
  return undefined;
}

export function contentLines(value: JsonValue | undefined): string[] | undefined {
  const listed = jsonStringArray(value);
  if (listed) return listed;
  if (typeof value === "string") return prettyText(value).split("\n");
  if (value !== undefined && typeof value === "object") return JSON.stringify(value, null, 2).split("\n");
  return undefined;
}

export function outputText(value: JsonValue | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.map((line) => (Array.isArray(line) ? String(line[0] ?? "") : String(line))).join("\n");
  }
  return JSON.stringify(value, null, 2);
}

export function DiffRowsView({
  rows,
  omitted = 0,
  singleGutter = false,
  skipInline = false,
  language,
}: {
  rows: readonly EditDiffRow[];
  omitted?: number;
  singleGutter?: boolean;
  skipInline?: boolean;
  language?: string | undefined;
}) {
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDivElement>(null);
  const marks = useInlineDiff(rows, live || skipInline);
  const { newLines, oldLines, newIndexMap, oldIndexMap, hasDeletions } = useMemo(() => {
    const nextLines: string[] = [];
    const prevLines: string[] = [];
    const nextMap: number[] = [];
    const prevMap: number[] = [];
    let sawDel = false;
    for (const row of rows) {
      if (row.mark === "-") {
        sawDel = true;
        nextMap.push(-1);
        prevMap.push(prevLines.length);
        prevLines.push(row.text);
      } else if (row.mark === "+") {
        nextMap.push(nextLines.length);
        prevMap.push(-1);
        nextLines.push(row.text);
      } else {
        nextMap.push(nextLines.length);
        prevMap.push(prevLines.length);
        nextLines.push(row.text);
        prevLines.push(row.text);
      }
    }
    return { newLines: nextLines, oldLines: prevLines, newIndexMap: nextMap, oldIndexMap: prevMap, hasDeletions: sawDel };
  }, [rows]);
  const newTokens = useHighlightedLines(language, newLines, { disabled: live, rootRef });
  const oldTokens = useHighlightedLines(hasDeletions ? language : undefined, oldLines, { disabled: live, rootRef });
  return (
    <ScrollPane containerRef={rootRef} className="tc-diff tool-card-scroll" data-tool-scroll="both">
      <ChunkedRows
        count={rows.length}
        chunkClassName="cv-chunk-rows"
        renderRow={(index) => {
          const row = rows[index]!;
          const cls = row.mark === "+" ? "add" : row.mark === "-" ? "del" : "";
          const mark = row.mark === "-" ? "−" : row.mark;
          const tokens = row.mark === "-"
            ? oldTokens?.[oldIndexMap[index] ?? -1]
            : newTokens?.[newIndexMap[index] ?? -1];
          return (
            <div key={index} className={`dl ${cls}`}>
              {singleGutter ? (
                <span className="ln">{row.newLn || row.oldLn}</span>
              ) : (
                <>
                  <span className="ln">{row.oldLn}</span>
                  <span className="ln">{row.newLn}</span>
                </>
              )}
              <span className="dm" aria-hidden="true">{mark}</span>
              <span className="lc">{renderGrepMatches(row.text, marks.get(index), tokens, `diff-inline-${cls}`)}</span>
            </div>
          );
        }}
      />
      {omitted > 0 ? <OmittedRows count={omitted} /> : null}
    </ScrollPane>
  );
}

/** Work Tape projected from the tool's own result details (shell trace, eval status events, change counts). */
export function ToolWorkTape({ env }: ToolBodyProps) {
  return env.workTape ? <WorkTapeDetailsView tape={env.workTape} compact /> : null;
}

export function GrepOutput({ text, search, codeFrame = false }: { text: string; search: GrepSearch | undefined; codeFrame?: boolean }) {
  const ranges = useGrepMatches([text], search, codeFrame);
  return <ScrollPane className="codeblock">{renderGrepMatches(text, ranges[0])}</ScrollPane>;
}

export type ProgressValue = { readonly progress: number; readonly total?: number; readonly message?: string };

/** MCP progress: a bar when the total is known, an indeterminate strip otherwise, plus the phase message. */
export function ProgressBar({ progress, label }: { progress: ProgressValue; label?: string }) {
  const { t } = useI18n();
  const total = progress.total !== undefined && progress.total > 0 ? progress.total : undefined;
  const ratio = total === undefined ? undefined : Math.min(1, Math.max(0, progress.progress / total));
  const figure = total === undefined ? String(progress.progress) : `${progress.progress}/${total}`;
  return (
    <div className="tc-progress">
      <div className="tc-progress-text">
        <span>{[label, progress.message].filter(Boolean).join(" · ") || t("toolCard.progress")}</span>
        <span className="mono">{ratio === undefined ? figure : `${Math.round(ratio * 100)}%`}</span>
      </div>
      <div
        className={`jw-bar-track${ratio === undefined ? " indeterminate" : ""}`}
        role="progressbar"
        aria-label={label ?? t("toolCard.progress")}
        aria-valuemin={0}
        {...(ratio === undefined ? {} : { "aria-valuemax": 100, "aria-valuenow": Math.round(ratio * 100) })}
      >
        <span className="jw-bar-fill" style={ratio === undefined ? undefined : { width: `${ratio * 100}%`, background: "var(--accent)" }} />
      </div>
    </div>
  );
}

export function RestrictedToolBody({ tool }: { tool: ToolView }) {
  const { t } = useI18n();
  return <>
    {tool.progress && tool.status === "running" && <ProgressBar progress={tool.progress} label={tool.toolName} />}
    <p className="tc-note" role="note">{t("tool.unverified")}</p>
  </>;
}
