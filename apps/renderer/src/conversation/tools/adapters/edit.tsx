import { useMemo } from "react";
import { usePathLanguage } from "../../../highlight/toolCodeHighlight";
import { useI18n } from "../../../i18n";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { toolFilePath } from "../../filePathMeta";
import { exceedsInlineLimit } from "../inlineDiff";
import { astEditDisplayDiffs } from "../astDiff";
import { parseOutputMeta, type ToolBodyProps, type ToolRecord } from "../envelope";
import { editDiffRows, type EditDiffRow } from "../extractChanges";
import { DiffRowsView, FallbackToolBody, JsonBlock, Kv, ScrollPane, ToolFileRow, capRows } from "../primitives";
import { ToolDiagnostics } from "../ToolOutputMetaFooter";

function Diff({ path, rows, singleGutter = true, skipInline = false }: {
  path?: string | undefined; rows: readonly EditDiffRow[]; singleGutter?: boolean; skipInline?: boolean;
}) {
  const languageFromFilePath = usePathLanguage();
  return rows.length ? <DiffRowsView {...capRows(rows)} singleGutter={singleGutter}
    skipInline={skipInline} language={languageFromFilePath(path)} /> : null;
}

function editAttempts(files: ToolRecord[]) {
  const attempts = files.map(fields => {
    const path = jsonString(fields.move ?? fields.path);
    const source = jsonString(fields.sourcePath ?? (fields.move && fields.path));
    const error = jsonString(fields.displayErrorText) || jsonString(fields.errorText);
    return { fields, path, error, source, failed: !!(fields.isError || error), rows: editDiffRows(fields.diff) };
  });
  return { success: attempts.filter(file => !file.failed), failed: attempts.filter(file => file.failed),
    skipInline: exceedsInlineLimit(attempts) };
}

function AppliedAndFailed({ files }: { files: ReturnType<typeof editAttempts> }) {
  const { t } = useI18n();
  const fileView = ({ fields, path, error, source, rows, failed }: typeof files.success[number], index: number) => {
    const diagnostics = parseOutputMeta(fields)?.diagnostics;
    return <section key={`${path}:${index}`} className="tc-edit-file">
      {path && <ToolFileRow path={path} {...(source && source !== path && { suffix: " ← " + source })} />}
      {jsonString(fields.checkoutNotice) && <div className="tc-note">{jsonString(fields.checkoutNotice)}</div>}
      {error && <div className="tc-edit-error">{error}</div>}
      <Diff path={path} rows={rows} singleGutter={!Array.isArray(fields.diff)} skipInline={files.skipInline} />
      {fields.diffOmitted === true && <div className="tc-note">{t("toolCard.omittedDiff")}</div>}
      {!rows.length && !failed && !fields.diffOmitted && <div className="tc-note">{t("toolCard.filesChanged")}</div>}
      {diagnostics && <ToolDiagnostics value={diagnostics} />}
    </section>;
  };
  return <div className="tc-tree tc-edit-multi">
    {files.success.map(fileView)}
    {!!files.failed.length && <section className="tc-edit-failed" aria-label={t("toolCard.failedFiles")}>
      <strong>{t("toolCard.failedFiles")} · {files.failed.length}</strong>
      {files.failed.map(fileView)}
    </section>}
  </div>;
}

/** Attempts belong on the card, including failures. Statistics are calculated
 * independently from actual landed changes in extractChanges.ts. */
export function EditBody({ env }: ToolBodyProps) {
  const { result, args, textOutput, tool } = env;
  const { t } = useI18n();
  const fields = tool.result ? result : args;
  const summary = jsonString(fields.summary ?? args.i);
  const attempts = useMemo(() => Array.isArray(fields.perFileResults)
    ? editAttempts(fields.perFileResults.map(jsonRecord).filter(file => file !== undefined)) : undefined, [fields.perFileResults]);
  const rows = useMemo(() => attempts ? [] : editDiffRows(fields.diff), [attempts, fields.diff]);
  const haveFiles = attempts && (attempts.success.length || attempts.failed.length);
  const path = jsonString(fields.path) ?? toolFilePath(tool);
  const omitted = fields.diffOmitted === true;
  return <>
    {summary && <div className="tc-edit-summary">{summary}</div>}
    {jsonString(fields.checkoutNotice) && <div className="tc-note">{jsonString(fields.checkoutNotice)}</div>}
    {haveFiles ? <AppliedAndFailed files={attempts} /> : rows.length
      ? <Diff path={path} rows={rows} singleGutter={!Array.isArray(fields.diff)} />
      : textOutput ? <ScrollPane className="codeblock">{textOutput}</ScrollPane>
      : !omitted && !attempts ? <FallbackToolBody env={env} /> : null}
    {omitted && <div className="tc-note">{t("toolCard.omittedDiff")}</div>}
  </>;
}

export function AstEditBody({ env }: ToolBodyProps) {
  const { args, result: fields, textOutput } = env;
  const { t } = useI18n();
  const display = jsonString(fields.displayContent);
  const patches = useMemo(() => {
    const byPath = new Map<string, { rows: readonly EditDiffRow[]; count?: number }>();
    if (display) for (const [path, rows] of astEditDisplayDiffs(display)) byPath.set(path, { rows });
    if (Array.isArray(fields.fileReplacements)) for (const entry of fields.fileReplacements) {
      const record = jsonRecord(entry);
      const path = jsonString(record?.path)?.replaceAll("\\", "/");
      if (path && typeof record?.count === "number") byPath.set(path, { rows: byPath.get(path)?.rows ?? [], count: record.count });
    }
    const files = [...byPath].map(([path, file]) => ({ path, ...file }));
    return { files, skipInline: exceedsInlineLimit(files) };
  }, [display, fields.fileReplacements]);
  const errors = Array.isArray(fields.parseErrors) ? fields.parseErrors : [];
  return <>
    {fields.applied === false && <span className="chip amber xs" data-tip={t("toolCard.previewOnly")}>{t("toolCard.preview")}</span>}
    <Kv pairs={[["pattern", args.pat ?? args.pattern], ["rewrite", args.rewrite ?? args.replacement],
      ["replacements", fields.totalReplacements], ["files", fields.filesTouched], ["searched", fields.filesSearched]]} />
    {patches.files.length > 0 && <div className="tc-tree tc-edit-multi">{patches.files.map(({ path, ...file }) =>
      <section className="tc-edit-file" key={path}>
        <ToolFileRow path={path} {...(file.count !== undefined && { suffix: t("toolCard.replaceCount", { count: file.count }) })} />
        <Diff path={path} rows={file.rows} skipInline={patches.skipInline} />
      </section>)}</div>}
    {display && !patches.files.some(file => file.rows.length) && <ScrollPane className="codeblock">{display}</ScrollPane>}
    {!display && textOutput && <ScrollPane className="codeblock">{textOutput}</ScrollPane>}
    {errors.length > 0 && <details className="tc-diagnostics has-errors">
      <summary>{t("toolCard.parseErrors", { count: Number(fields.parseErrorsTotal ?? errors.length) })}</summary>
      {errors.map((error, index) => <div key={index}>{String(error)}</div>)}
    </details>}
  </>;
}

export function ResolveBody({ env }: ToolBodyProps) {
  const { args, result, textOutput } = env;
  const { t } = useI18n();
  const action = jsonString(result.action ?? args.action);
  const accept = action === "apply" || action === "accept";
  const source = jsonRecord(result.sourceResultDetails);
  const kind = jsonString(result.sourceToolName);
  const hasAction = accept || action === "discard" || env.kind === "reject";
  const nested = source && { ...env, args: {}, result: source, textOutput: undefined };
  return <>
    <div className={`tc-resolve ${hasAction ? accept ? "ok" : "no" : ""}`}>
      {hasAction && <span className={`chip ${accept ? "green" : "red"} xs`}>{t(accept ? "tool.applied" : "tool.discarded")}</span>}
      {kind && <code>{kind}</code>}
      <span>{[jsonString(result.label), jsonString(result.reason ?? args.reason ?? args.target)].filter(Boolean).join(" · ")}</span>
    </div>
    {nested && (kind === "ast_edit" ? <AstEditBody env={nested} /> : kind === "edit"
      ? <EditBody env={nested} /> : <JsonBlock value={nested.result} />)}
    {textOutput && <ScrollPane className="codeblock">{textOutput}</ScrollPane>}
  </>;
}
