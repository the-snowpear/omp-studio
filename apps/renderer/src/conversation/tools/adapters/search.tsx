import { useContext, useMemo, useRef } from "react";
import type { JsonValue } from "@omp-studio/client-contract";
import { useToolFileLink } from "../../../files/fileLinks";
import { normalizeHighlightLanguage } from "../../../highlight/languages";
import { usePathLanguage, useHighlightedBatch } from "../../../highlight/toolCodeHighlight";
import { Icon } from "../../../icons";
import { useI18n } from "../../../i18n";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { openableToolFilePath, resolveFileIconMeta } from "../../filePathMeta";
import { type GrepSearch, renderGrepMatches, useGrepMatches } from "../../grepHighlight";
import { ChunkedRows } from "../../textChunks";
import type { ToolBodyProps, ToolRecord } from "../envelope";
import {
  GrepOutput, Kv, MatchHitRow, OmittedRows, ScrollPane, TOOL_ROWS_MAX, ToolCardLive, ToolFileRow, parsePositiveLine, useLocalPage,
} from "../primitives";
import { explicitMatch, searchFiles, searchRows, type SearchFile } from "../searchResults";
import { markedSnippet } from "../searchSnippet";
import { durationText, jsonNumber, jsonStringArray } from "../values";

function MatchTree({ files, display, lang, search, links }: {
  files: SearchFile[]; display?: string | undefined; lang?: string | undefined;
  search?: GrepSearch | undefined; links?: ToolRecord | undefined;
}) {
  const page = useLocalPage(files);
  const languageFromFilePath = usePathLanguage();
  const explicitLang = normalizeHighlightLanguage(lang);
  const { shown, lines, omitted } = useMemo(() => {
    const lines = page.items.flatMap(file => file.rows);
    let base = 0;
    const shown = page.items.flatMap(file => {
      if (base >= TOOL_ROWS_MAX) return [];
      const length = Math.min(file.rows.length, TOOL_ROWS_MAX - base);
      const start = base;
      base += length;
      return [{ file, start, length, language: lang ? explicitLang : languageFromFilePath(file.path) }];
    });
    return { shown, lines: lines.slice(0, base), omitted: lines.length - base };
  }, [page.items, lang, explicitLang, languageFromFilePath]);
  const live = useContext(ToolCardLive);
  const ranges = useGrepMatches(display ? [display] : lines.map(row => row.text), live ? undefined : search, !!display);
  const snippets = useMemo(() => searchRows(lines, ranges, display), [lines, ranges, display]);
  const sources = useMemo(() => shown.flatMap(({ start, length, language }) =>
    snippets.slice(start, start + length).map(({ text }) => ({ language, text }))), [shown, snippets]);
  const rootRef = useRef<HTMLDivElement>(null);
  const highlighted = useHighlightedBatch(sources, { disabled: live, rootRef });
  const probe = shown.length <= 64;
  return <ScrollPane containerRef={rootRef} className="tc-tree tc-matches">
    {shown.map(({ file, start, length }, fileIndex) => {
      const link = jsonString(links?.[file.path]) ?? file.path;
      return <div className="tc-match-file" key={`${file.path}:${fileIndex}`}>
        <ToolFileRow path={file.path} link={link} probe={probe} {...(file.count !== undefined && { suffix: String(file.count) })} />
        <ChunkedRows count={length} renderRow={index => {
          const row = file.rows[index]!, snippet = snippets[start + index]!;
          return <MatchHitRow key={index} filePath={link} line={row.line} text={snippet.text}
            tokens={highlighted[start + index]} matchRanges={snippet.matches} probe={probe} />;
        }} />
      </div>;
    })}
    {omitted > 0 && <OmittedRows count={omitted} />}
    {page.control}
  </ScrollPane>;
}

function SearchWarnings({ fields }: { fields: ToolRecord }) {
  const { t } = useI18n();
  const missing = jsonStringArray(fields.missingPaths);
  const binary = jsonStringArray(fields.binaryMatches);
  const errors = jsonStringArray(fields.parseErrors);
  return <>
    {fields.timedOut === true && <div className="tc-warning">{t("toolCard.incompleteScan")}</div>}
    {fields.truncated === true && fields.timedOut !== true && <div className="tc-warning">{t("toolCard.outputGap")}</div>}
    {missing?.length ? <div className="tc-warning">{t("toolCard.missingPaths")} · {missing.join(", ")}</div> : null}
    {binary?.length ? <div className="tc-note">{t("toolCard.binaryMatches")} · {binary.join(", ")}</div> : null}
    {errors?.length ? <details className="tc-diagnostics has-errors">
      <summary>{t("toolCard.parseErrors", { count: jsonNumber(fields.parseErrorsTotal) ?? errors.length })}</summary>
      {errors.map((error, index) => <div key={index}>{error}</div>)}
    </details> : null}
    {jsonString(fields.error) && <div className="tc-warning">{jsonString(fields.error)}</div>}
  </>;
}

export function GrepBody({ env }: ToolBodyProps) {
  const { args, result: fields, textOutput, kind } = env;
  const pattern = jsonString(args.pattern ?? args.pat ?? fields.pattern);
  const search = kind === "grep" && pattern ? { pattern, caseSensitive: args.case !== false } : undefined;
  const display = jsonString(fields.displayContent);
  const matches = fields.fileMatches ?? fields.matches ?? fields.files;
  const files = useMemo(() => searchFiles(display, matches), [display, matches]);
  const raw = (env.isLive || env.hydratedParts?.has("output")) && textOutput !== undefined;
  return <>
    <Kv pairs={[
      ["pattern", pattern], ["lang", args.lang], ["scope", fields.scopePath ?? args.paths ?? args.path ?? args.glob],
      ["matches", fields.matchCount], ["fileCount", fields.fileCount], ["searched", kind === "ast_grep" ? fields.filesSearched : undefined],
    ]} />
    <SearchWarnings fields={fields} />
    {raw ? <GrepOutput text={textOutput} search={search} /> : files.length > 0
      ? <MatchTree files={files} display={display} lang={jsonString(args.lang)} search={search} links={jsonRecord(fields.displayTargets)} />
      : (display || textOutput) && <GrepOutput text={display ?? textOutput!} search={search} codeFrame={!!display} />}
  </>;
}

export function GlobBody({ env }: ToolBodyProps) {
  const { args, result: fields, textOutput } = env;
  const { t } = useI18n();
  const listed = jsonStringArray(fields.files);
  const files = listed ?? [];
  const page = useLocalPage(files);
  return <>
    <Kv pairs={[["pattern", args.pattern ?? args.path], ["files", fields.fileCount ?? listed?.length]]} />
    <SearchWarnings fields={fields} />
    {files.length > 0 && <ScrollPane className="tc-tree">
      <ChunkedRows count={page.items.length} renderRow={index =>
        <ToolFileRow key={index} path={page.items[index]!} allowDirectory probe={page.items.length <= 64} />} />
      {page.control}
    </ScrollPane>}
    {textOutput && (!files.length || env.isLive || env.hydratedParts?.has("output")) && <ScrollPane className="codeblock">{textOutput}</ScrollPane>}
    {!files.length && !textOutput && !fields.timedOut && !env.isError && !env.isLive && listed &&
      <div className="tc-note">{t("toolCard.noFiles")}</div>}
  </>;
}

function FindSnippetLine({
  filePath,
  start,
  end,
  probe,
}: {
  filePath: string | undefined;
  start: JsonValue | undefined;
  end: JsonValue | undefined;
  probe: boolean;
}) {
  const label = `${String(start ?? "")}–${String(end ?? "")}`;
  const lineNumber = parsePositiveLine(jsonNumber(start) ?? jsonString(start));
  const fileLink = useToolFileLink({
    path: openableToolFilePath(filePath, { allowBareName: true }),
    line: lineNumber,
    probe,
    defaultRegion: "right",
  });
  if (!fileLink.openable) return <span className="m-line">{label}</span>;
  return (
    <>
      <button
        type="button"
        className="m-line is-openable"
        data-tip={fileLink.tip}
        onMouseEnter={fileLink.refresh}
        onFocus={fileLink.refresh}
        onContextMenu={fileLink.onContextMenu}
        onClick={() => { void fileLink.activate(); }}
      >
        {label}
      </button>
      {fileLink.menu}
    </>
  );
}

function FindHitItem({
  rel,
  score,
  ranges,
  probe,
}: {
  rel: string | undefined;
  score: string;
  ranges: readonly JsonValue[];
  probe: boolean;
}) {
  const languageFromFilePath = usePathLanguage();
  const page = useLocalPage(ranges, 20);
  const snippets = useMemo(() => page.items.map(range => {
    const item = jsonRecord(range) ?? {};
    const match = explicitMatch(item);
    return markedSnippet(jsonString(item.snippet) ?? "", match ? [match] : []);
  }), [page.items]);
  const live = useContext(ToolCardLive);
  const rootRef = useRef<HTMLDetailsElement>(null);
  const highlighted = useHighlightedBatch(snippets.map(({ text }) => ({ language: languageFromFilePath(rel), text })), { disabled: live, rootRef });
  const meta = rel ? resolveFileIconMeta(rel, { allowBareName: true }) : undefined;
  const fileLink = useToolFileLink({
    path: openableToolFilePath(rel, { allowBareName: true }),
    probe,
    defaultRegion: "right",
  });
  return (
    <details ref={rootRef} className="tc-find-hit">
      <summary
        className="tc-find-sum"
        data-ftype={meta?.ftype ?? undefined}
        data-secret={meta?.secret || undefined}
        onMouseEnter={rel ? fileLink.refresh : undefined}
      >
        {fileLink.openable ? (
          <button
            type="button"
            className="tc-find-file-link"
            data-tip={fileLink.tip}
            aria-busy={fileLink.opening || undefined}
            onFocus={fileLink.refresh}
            onContextMenu={fileLink.onContextMenu}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
              void fileLink.activate();
            }}
          >
            {meta ? <span className="tt-file-icon" aria-hidden="true"><Icon name={meta.icon} extra="sm" /></span> : null}
            <span className="tc-find-path">{rel ?? "—"}</span>
          </button>
        ) : (
          <>
            {meta ? <span className="tt-file-icon" aria-hidden="true"><Icon name={meta.icon} extra="sm" /></span> : null}
            <span className="tc-find-path">{rel ?? "—"}</span>
          </>
        )}
        {score ? <span className="tc-find-score">{score}</span> : null}
        {fileLink.menu}
      </summary>
      {page.items.map((range, rangeIndex) => {
        const item = jsonRecord(range) ?? {};
        const snippet = snippets[rangeIndex]!;
        return (
          <pre key={rangeIndex} className="tc-find-snippet">
            <FindSnippetLine filePath={rel} start={item.start} end={item.end} probe={probe} />
            {renderGrepMatches(snippet.text, snippet.matches, highlighted[rangeIndex])}
          </pre>
        );
      })}
      {page.control}
    </details>
  );
}

export function FindBody({ env }: ToolBodyProps) {
  const { t } = useI18n();
  const { args, result: fields, textOutput } = env;
  const hits = Array.isArray(fields.hits) ? fields.hits : [];
  const page = useLocalPage(hits);
  const lexical = useMemo(() => searchFiles(undefined, fields.lexicalFallback), [fields.lexicalFallback]);
  const timeout = jsonRecord(fields.timeout);
  const coverage = jsonString(fields.coverage);
  return <div className="tc-find">
    <Kv pairs={[["query", fields.query ?? args.query], ["elapsed", durationText(fields.elapsedMs)],
      ["hits", hits.length], ["coverage", coverage && t("toolCard.coverage." + coverage)]]} />
    {timeout && <div className="tc-warning">{t("toolCard.verificationTimeout", {
      verified: Number(timeout.verified), count: Number(timeout.passages),
    })}</div>}
    {page.items.map((value, index) => {
      const hit = jsonRecord(value) ?? {};
      const score = typeof hit.contentScore === "number" ? `${Math.round(hit.contentScore * 100)}%` : "";
      return <FindHitItem key={index} rel={jsonString(hit.rel)} score={score}
        ranges={Array.isArray(hit.ranges) ? hit.ranges : []} probe={page.items.length <= 64} />;
    })}
    {page.control}
    {!!lexical.length && <>
      <div className="tc-note">{t("toolCard.lexical")}</div>
      <MatchTree files={lexical} />
    </>}
    {textOutput && ((!hits.length && !lexical.length) || env.isLive) && <ScrollPane className="codeblock">{textOutput}</ScrollPane>}
  </div>;
}
