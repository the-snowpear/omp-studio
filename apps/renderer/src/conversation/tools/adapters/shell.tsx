import { CopyControl } from "../../../content/blocks/CopyControl";
import { ActionsSteps } from "../../ActionsSteps";
import { useInlineDocument } from "../../../content/TranscriptContent";
import { bashCommand, cardDocument } from "../cardText";
import { byteSize } from "../ToolOutputMetaFooter";
import { type ToolBodyProps, toolActionsView } from "../envelope";
import { OpenCardDocument, ToolButton } from "../CardActions";
import { ChunkedRows, ChunkedText } from "../../textChunks";
import {
  CodeLines, DiffRowsView, JsonBlock, Kv, MediaList, OmittedRows, ProgressBar, type ProgressValue, ScrollPane, TOOL_ROWS_MAX, ToolCardLive, ToolFileRow, ToolWorkTape, TruncationMark, capRows, contentLines, displayValue, parsePositiveLine,
} from "../primitives";
import { Icon } from "../../../icons";
import { type JsonValue } from "@omp-studio/client-contract";
import { ContentView } from "../../../content";
import { ShellView } from "../../ShellView";
import { type ToolView, jsonRecord, jsonString } from "../../conversationViewModel";
import { bashDisplay } from "../../bashDisplay";
import { exceedsInlineLimit } from "../inlineDiff";
import { commandFileChanges, editDiffRows } from "../extractChanges";
import { durationText, jsonNumber } from "../values";
import { openableToolFilePath, resolveFileIconMeta } from "../../filePathMeta";
import { hasComputerMedia } from "../../toolMedia";
import { normalizeHighlightLanguage } from "../../../highlight/languages";
import { usePathLanguage, renderHighlightTokens, useCodeHighlight, useHighlightedBatch } from "../../../highlight/toolCodeHighlight";
import { useBrowserReveal } from "../../../browser/browserRevealContext";
import { useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../../../i18n";
import { useToolFileLink } from "../../../files/fileLinks";

function CommandChanges({ tool }: { tool: ToolView }) {
  const languageFromFilePath = usePathLanguage();
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const { changes, skipInline } = useMemo(() => {
    const changes = commandFileChanges(tool).map(change => ({ ...change, rows: editDiffRows(change.fields.diff) }));
    return { changes, skipInline: exceedsInlineLimit(changes) };
  }, [tool]);
  if (changes.length === 0) return null;
  return <section className="tc-tree tc-edit-multi" aria-label={zh ? "已落盘的文件变更" : "Applied file changes"}>
    {changes.some(change => change.partial) ? <p className="tc-note" role="note">{zh ? "命令未完整完成；以下文件变更已落盘。" : "The command did not finish successfully; these file changes were applied."}</p> : null}
    {changes.map((change, index) => {
      const rows = capRows(change.rows);
      const label = change.operation === "move" ? (zh ? "已移动" : "Moved") : change.operation === "create" ? (zh ? "新建" : "Created") : change.operation === "delete" ? (zh ? "删除" : "Deleted") : (zh ? "修改" : "Modified");
      const code = contentLines(change.args.content);
      return <div className="tc-edit-file" key={`${change.path}:${index}`} data-tool-call-id={change.toolCallId} data-parent-tool-call-id={change.parentToolCallId}>
        {change.sourcePath && <code className="tc-note">{change.sourcePath} →</code>}
        <ToolFileRow path={change.path} suffix={label} probe={change.operation !== "delete"} />
        {change.kind === "write" && code ? <CodeLines lines={code} language={languageFromFilePath(change.path)} /> : null}
        {rows.rows.length > 0 ? <DiffRowsView rows={rows.rows} omitted={rows.omitted} skipInline={skipInline} singleGutter language={languageFromFilePath(change.path)} /> : null}
        {change.fields.diffOmitted === true ? <p className="tc-note">{zh ? "文件已更改，差异预览已省略。" : "The file changed; its diff preview was omitted."}</p> : null}
      </div>;
    })}
  </section>;
}

function OutputGap({ tool, truncated }: { tool: ToolView; truncated: boolean }) {
  const { t } = useI18n();
  const open = useContext(OpenCardDocument);
  const gap = tool.outputGap;
  if (!gap && !truncated) return null;
  return <div className="tc-head-elided">
    {truncated && <TruncationMark />}
    {gap?.elidedHeadBytes ? <span>{t("toolCard.headGap", { size: byteSize(gap.elidedHeadBytes) })}</span> : null}
    {gap?.elidedMiddleBytes ? <span>{t("toolCard.middleGap", { size: byteSize(gap.elidedMiddleBytes) })}</span> : null}
    {!gap?.elidedHeadBytes && !gap?.elidedMiddleBytes && <span>{t("toolCard.outputGap")}</span>}
    {open && <ToolButton icon="external" label={t("content.openDocument")} onClick={open} />}
  </div>;
}

/** Limit only the sticky preview. Even a long script must leave room for
 * results. Both explicit actions keep the original whitespace and newlines. */
function ShellCommand({ env, command }: ToolBodyProps & { command: string }) {
  const { t } = useI18n();
  const { openInline, window } = useInlineDocument();
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDivElement>(null);
  const code = useRef<HTMLElement>(null);
  const [clipped, setClipped] = useState(false);
  const shell = env.xdevTool === "powershell" || env.tool.toolName === "powershell" ? "powershell" : "bash";
  const tokens = useCodeHighlight(shell, command, { disabled: live, rootRef });
  useLayoutEffect(() => {
    const node = code.current!;
    const measure = () => setClipped(node.scrollHeight > node.clientHeight + 1);
    measure();
    const Observer = node.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (!Observer) return;
    const observer = new Observer(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [command]);
  return <div className="tc-sticky-cmd" ref={rootRef}>
    <div className="c-cmd"><span className="c-prompt" aria-hidden="true">$ </span>
      <code ref={code} className={clipped ? "is-clipped" : undefined}>{tokens?.length ? renderHighlightTokens(tokens) : command}</code>
    </div>
    {clipped && <ToolButton icon="external" label={t("toolCard.commandWindow")}
      onClick={() => openInline(cardDocument(env, command))} />}
    <CopyControl value={command} label={t("content.copyCommand")} />
    {window}
  </div>;
}

export function BashBody({ env }: ToolBodyProps) {
  const { tool, result, args } = env;
  const cmd = bashCommand(args) ?? jsonString(args.target) ?? "";
  const output = env.textOutput ?? result.output ?? (!tool.result ? args.output : undefined);
  const { blocks, truncated } = useMemo(() => bashDisplay(output), [output]);
  return <>
    {cmd && <ShellCommand env={env} command={cmd} />}
    <Kv pairs={[["cwd", result.cwd ?? args.cwd]]} />
    <OutputGap tool={tool} truncated={truncated} />
    {blocks.length > 0 && <ScrollPane className="codeblock tc-shell-output">
      {blocks.map((block, index) => <div key={index} className={block.cls || undefined}>
        <ChunkedText text={block.text || "\u00a0"} />
      </div>)}
    </ScrollPane>}
    <div className="tc-shell-tools">
      <ToolWorkTape env={env} />
      <ShellView itemId={tool.itemId} toolCallId={tool.toolCallId} running={tool.status === "running"} maxRows={TOOL_ROWS_MAX} />
    </div>
    <CommandChanges tool={tool} />
  </>;
}

export function DebugBody({ env }: ToolBodyProps) {
  const { result, args, textOutput } = env;
  const snapshot = jsonRecord(result.snapshot);
  const path = jsonString(jsonRecord(snapshot?.source)?.path);
  const location = [path, snapshot?.line, snapshot?.column].filter(value => value !== undefined).join(":");
  return <>
    <Kv pairs={[["action", result.action ?? args.action], ["success", result.success], ["program", snapshot?.program ?? args.program],
      ["id", snapshot?.id], ["backend", snapshot?.adapter], ["status", snapshot?.status], ["cwd", snapshot?.cwd],
      ["reason", snapshot?.stopReason], ["source", location], ["frame", snapshot?.frameName], ["exit", snapshot?.exitCode],
      ["address", snapshot?.instructionPointerReference], ["configuration", snapshot?.needsConfigurationDone]]} />
    {jsonString(result.snapshot) && <div className="tc-summary">{jsonString(result.snapshot)}</div>}
    {textOutput && <ScrollPane className="codeblock"><ChunkedText text={textOutput} /></ScrollPane>}
  </>;
}

/** Newest `mcp_progress` status event per call id (upstream updates them in place). */
function mcpProgressEvents(value: JsonValue | undefined): Array<{ key: string; tool?: string; progress: ProgressValue }> {
  if (!Array.isArray(value)) return [];
  const byId = new Map<string, { key: string; tool?: string; progress: ProgressValue }>();
  value.forEach((entry, index) => {
    const event = jsonRecord(entry);
    if (!event || event.op !== "mcp_progress") return;
    const progress = jsonNumber(event.progress);
    if (progress === undefined) return;
    const key = jsonString(event.id) ?? `progress-${index}`;
    const total = jsonNumber(event.total);
    const message = jsonString(event.message);
    const tool = jsonString(event.tool);
    byId.set(key, { key, ...(tool ? { tool } : {}), progress: { progress, ...(total === undefined ? {} : { total }), ...(message ? { message } : {}) } });
  });
  return [...byId.values()];
}

function EvalViewBlock({ view }: { view: JsonValue }) {
  const record = jsonRecord(view);
  if (record?.kind === "table" && Array.isArray(record.columns) && Array.isArray(record.rows)) {
    const columns = record.columns.map((column) => {
      const item = jsonRecord(column) ?? {};
      return { head: jsonString(item.head) ?? "", numeric: item.numeric === true };
    });
    const rows = capRows(record.rows.filter(Array.isArray) as JsonValue[][]);
    return (
      <div className="ev-view-wrap">
        <table className="ev-view-table">
          <thead><tr>{columns.map((column, index) => <th key={index} className={column.numeric ? "num" : undefined}>{column.head}</th>)}</tr></thead>
          <tbody>
            {rows.rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, index) => <td key={index} className={column.numeric ? "num" : undefined}>{displayValue(row[index]) ?? ""}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
        {rows.omitted > 0 ? <OmittedRows count={rows.omitted} /> : null}
      </div>
    );
  }
  if (record?.kind === "json" && "value" in record) return <JsonBlock value={record.value ?? null} />;
  if (record?.kind === "markdown" && typeof record.text === "string") return <div className="tc-markdown"><ContentView preset="tool-output" text={record.text} /></div>;
  return null;
}

/**
 * A cell's printed text with its pretty views (upstream `EvalViewEntry`) shown
 * in place of the spans they stand for; an entry whose text is no longer in the
 * output (truncated) is skipped.
 */
function EvalOutput({ output, views }: { output: string; views: readonly JsonValue[] }) {
  const parts: Array<{ text: string } | { view: JsonValue }> = [];
  let rest = output;
  for (const entry of views) {
    const record = jsonRecord(entry);
    const text = jsonString(record?.text);
    if (!record || !text || record.view === undefined) continue;
    const at = rest.indexOf(text);
    if (at < 0) continue;
    if (at > 0) parts.push({ text: rest.slice(0, at) });
    parts.push({ view: record.view });
    rest = rest.slice(at + text.length);
  }
  if (rest.trim().length > 0) parts.push({ text: rest });
  return (
    <>
      {parts.map((part, index) => "view" in part
        ? <EvalViewBlock key={index} view={part.view} />
        : part.text.trim().length > 0 ? <ScrollPane key={index} className="codeblock"><div className="c-ok">{part.text.replace(/^\n+|\n+$/g, "")}</div></ScrollPane> : null)}
    </>
  );
}

export function BrowserReopenBar() {
  const browserReveal = useBrowserReveal();
  const zh = useI18n().resolvedLanguage === "zh";
  if (!browserReveal || browserReveal.pageCount <= 0) return null;
  const label = browserReveal.activeTitle || browserReveal.activeUrl || (zh ? "实时浏览器" : "Live browser");
  return (
    <div className="tc-browser-reopen" role="status">
      <Icon name="globe" extra="sm" />
      <span title={browserReveal.activeUrl ?? label}>{label}</span>
      <button type="button" className="btn small outline" onClick={browserReveal.open}>
        {browserReveal.visible
          ? (zh ? "定位浏览器" : "Focus browser")
          : (zh ? "打开实时浏览器" : "Open live browser")}
      </button>
    </div>
  );
}

function evalUsesBrowser(fields: Record<string, JsonValue>, cells: readonly JsonValue[]): boolean {
  const pattern = /\bbrowser\b|\bpage\.(?:goto|click|screenshot|evaluate|content|locator|waitFor|title|url)\b|\bopenTab\b/i;
  for (const entry of cells) {
    const cell = jsonRecord(entry);
    const code = jsonString(cell?.code);
    if (code && pattern.test(code)) return true;
  }
  const code = jsonString(fields.code);
  return !!code && pattern.test(code);
}

export function EvalBody({ env }: ToolBodyProps) {
  const { tool } = env;
  const fields = tool.result ? env.result : env.args;
  const { resolvedLanguage } = useI18n();
  const cells = Array.isArray(fields.cells) ? fields.cells : [];
  const showBrowserReopen = tool.status === "running" || evalUsesBrowser(fields, cells);
  const language = jsonString(fields.language ?? env.args.language ?? env.args.lang);
  const actions = toolActionsView(tool);
  const code = jsonString(env.args.code);
  const input = Array.isArray(env.args.cells) ? env.args.cells : [];
  const codeCells = cells.length ? cells : input.length ? input : code ? [{ code }] : [];
  const events = mcpProgressEvents(fields.statusEvents);
  return (
    <div className="tc-eval">
      {showBrowserReopen ? <BrowserReopenBar /> : null}
      <Kv pairs={[["status", fields.status], ["id", fields.id], ["language", language]]} />
      {jsonString(fields.notice) && <p className="tc-note">{jsonString(fields.notice)}</p>}
      {actions && <ActionsSteps view={actions} zh={resolvedLanguage === "zh"} />}
      {events.map(event => <ProgressBar key={event.key} progress={event.progress} {...(event.tool && { label: event.tool })} />)}
      <ToolWorkTape env={env} />
      <CommandChanges tool={tool} />
      {!hasComputerMedia(tool) ? <MediaList value={fields.media ?? fields.image ?? fields.images ?? fields.screenshot ?? (fields.screenshotData !== undefined ? { data: fields.screenshotData, mimeType: fields.mimeType } : undefined)} alt={resolvedLanguage === "zh" ? "评估结果" : "Evaluation result"} /> : null}
      {codeCells.map((entry, index) => {
        const cell = jsonRecord(entry) ?? {};
        const code = jsonString(cell.code) ?? jsonString(entry) ?? "";
        const stdout = jsonString(cell.stdout) ?? jsonString(cell.output);
        const stderr = jsonString(cell.stderr);
        const views = Array.isArray(cell.views) ? cell.views : [];
        const progress = mcpProgressEvents(cell.statusEvents);
        const restarted = Array.isArray(cell.statusEvents) && cell.statusEvents.some(event => jsonRecord(event)?.op === "kernel_restart");
        const cellLang = jsonString(cell.language ?? cell.lang) ?? language;
        return (
          <div key={index} className="ev-cell">
            <div className="tc-label">{jsonString(cell.title) ?? cellLang ?? (resolvedLanguage === "zh" ? "代码" : "Code")}</div>
            <CodeLines lines={code.split("\n")} language={normalizeHighlightLanguage(cellLang)} />
            {restarted ? <p className="tc-note" role="status">{resolvedLanguage === "zh" ? "内核已重启，先前的变量、导入和定义已丢失。请重新执行初始化代码。" : "The kernel restarted. Earlier variables, imports and definitions were lost; run the setup cells again."}</p> : null}
            {progress.length ? (
              <div className="ev-status" role="status">
                {progress.map((event) => (
                  <ProgressBar key={event.key} progress={event.progress} {...(event.tool ? { label: event.tool } : {})} />
                ))}
              </div>
            ) : null}
            {stdout && views.length ? <EvalOutput output={stdout} views={views} /> : stdout ? <ScrollPane className="codeblock"><div className="c-ok">{stdout}</div></ScrollPane> : null}
            {stderr ? <ScrollPane className="codeblock"><div className="c-err">{stderr}</div></ScrollPane> : null}
            <div className="tc-foot">
              {jsonString(cell.status) ? <span className="chip gray xs">{jsonString(cell.status)}</span> : null}
              {jsonNumber(cell.exitCode) !== undefined ? <span className="chip green xs">exit {jsonNumber(cell.exitCode)}</span> : null}
              {durationText(cell.durationMs) ? <span className="tc-dur">{durationText(cell.durationMs)}</span> : null}
            </div>
          </div>
        );
      })}
      {env.textOutput && (env.isLive || !cells.length) && <ScrollPane className="codeblock"><ChunkedText text={env.textOutput} /></ScrollPane>}
    </div>
  );
}

function LspDiagnosticRow({
  sev,
  sevLabel,
  file,
  lineText,
  text,
  tokens,
  probe,
}: {
  sev: string;
  sevLabel: string;
  file: string | undefined;
  lineText: string;
  text: string;
  tokens: ReturnType<typeof useHighlightedBatch>[number];
  probe: boolean;
}) {
  const meta = file ? resolveFileIconMeta(file, { allowBareName: true }) : undefined;
  const lineNumber = parsePositiveLine(lineText);
  const fileLink = useToolFileLink({
    path: openableToolFilePath(file, { allowBareName: true }),
    line: lineNumber,
    probe,
    defaultRegion: "right",
  });
  return (
    <div
      className={`lsp-row ${sev}`}
      data-ftype={meta?.ftype ?? undefined}
      data-secret={meta?.secret || undefined}
      onMouseEnter={file ? fileLink.refresh : undefined}
    >
      <span className="lsp-sev">{sevLabel}</span>
      {fileLink.openable ? (
        <button
          type="button"
          className="lsp-file-link"
          data-tip={fileLink.tip}
          aria-busy={fileLink.opening || undefined}
          onFocus={fileLink.refresh}
          onContextMenu={fileLink.onContextMenu}
          onClick={() => { void fileLink.activate(); }}
        >
          {meta ? (
            <span className="tt-file-icon" aria-hidden="true">
              <Icon name={meta.icon} extra="sm" />
            </span>
          ) : null}
          <span className="m-file">{file}</span>
          {lineText ? <span className="m-line">{lineText}</span> : null}
        </button>
      ) : (
        <>
          {meta ? (
            <span className="tt-file-icon" aria-hidden="true">
              <Icon name={meta.icon} extra="sm" />
            </span>
          ) : null}
          <span className="m-file">{file}</span>
          <span className="m-line">{lineText}</span>
        </>
      )}
      <span className="m-text">{tokens && tokens.length > 0 ? renderHighlightTokens(tokens) : text}</span>
      {fileLink.menu}
    </div>
  );
}

export function LspBody({ env }: ToolBodyProps) {
  const languageFromFilePath = usePathLanguage();
  const { tool } = env;
  const fields = tool.result ? env.result : env.args;
  const rows = Array.isArray(fields.diagnostics) ? fields.diagnostics : Array.isArray(fields.refs) ? fields.refs : [];
  const cappedRows = capRows(rows);
  const batchEntries = useMemo(
    () =>
      cappedRows.rows.map((raw) => {
        const row = jsonRecord(raw) ?? {};
        const isRef = jsonString(row.sev) === undefined && jsonString(row.msg) === undefined;
        return {
          language: isRef ? languageFromFilePath(jsonString(row.file)) : undefined,
          text: jsonString(row.msg) ?? jsonString(row.text) ?? "",
        };
      }),
    [cappedRows.rows, languageFromFilePath],
  );
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDivElement>(null);
  const highlighted = useHighlightedBatch(batchEntries, { disabled: live, rootRef });
  const probe = cappedRows.rows.length <= 64;
  return (
    <>
      <Kv pairs={[["server", fields.serverName], ["action", fields.action ?? env.args.action], ["success", fields.success]]} />
      {fields.request !== undefined && <JsonBlock value={fields.request} />}
      <div ref={rootRef} className="tc-lsp">
        <ChunkedRows
          count={cappedRows.rows.length}
          renderRow={(index) => {
            const row = jsonRecord(cappedRows.rows[index]) ?? {};
            const sev = jsonString(row.sev) ?? "info";
            const file = jsonString(row.file);
            const lineText = String(jsonNumber(row.line) ?? jsonString(row.line) ?? "");
            const text = jsonString(row.msg) ?? jsonString(row.text) ?? "";
            const tokens = highlighted[index];
            return (
              <LspDiagnosticRow
                key={index}
                sev={sev}
                sevLabel={jsonString(row.sev) ?? "ref"}
                file={file}
                lineText={lineText}
                text={text}
                tokens={tokens}
                probe={probe}
              />
            );
          }}
        />
        {cappedRows.omitted > 0 ? <OmittedRows count={cappedRows.omitted} /> : null}
      </div>
      {env.textOutput && <ScrollPane className="codeblock"><ChunkedText text={env.textOutput} /></ScrollPane>}
    </>
  );
}
