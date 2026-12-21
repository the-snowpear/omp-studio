import { useI18n } from "../../../i18n";
import { usePathLanguage } from "../../../highlight/toolCodeHighlight";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { toolFilePath } from "../../filePathMeta";
import { type ToolBodyProps } from "../envelope";
import { CodeLines, Kv, ScrollPane, ToolFileRow, ToolMarkdown, TruncationMark, contentLines, stringLines } from "../primitives";
import { byteSize } from "../ToolOutputMetaFooter";
import { jsonNumber, jsonStringArray } from "../values";

export function ReadBody({ env }: ToolBodyProps) {
  const languageFromFilePath = usePathLanguage();
  const { result, args, tool, textOutput } = env;
  const { t } = useI18n();
  const fields = tool.result ? result : args;
  const display = jsonRecord(fields.displayContent);
  const summary = jsonRecord(fields.summary);
  const useOutput = (env.isLive || env.hydratedParts?.has("output")) && textOutput !== undefined;
  const lines = useOutput ? textOutput.split("\n") : stringLines(display?.text) ?? stringLines(fields.preview) ?? stringLines(textOutput);
  const start = jsonNumber(display?.startLine ?? args.offset ?? args.startLine ?? fields.offset ?? fields.startLine) ?? 1;
  const targets = jsonStringArray(fields.displayReadTargets);
  const links = Array.isArray(fields.displayReadTargetLinks) ? fields.displayReadTargetLinks : [];
  const url = fields.kind === "url";
  const markdown = fields.contentType === "text/markdown" ||
    (fields.contentType === undefined && /^skill:\/\/[^/:]+\/?$/iu.test(jsonString(args.path) ?? ""));
  return <>
    <Kv pairs={[
      ["lines", summary?.lines ?? fields.totalLines ?? fields.lines], ["elidedSpans", summary?.elidedSpans],
      ["elidedLines", summary?.elidedLines], ["encoding", fields.encoding],
      ["size", typeof fields.fileSize === "number" ? byteSize(fields.fileSize) : fields.size],
      ["query", args.q ?? args.question], ["conflicts", fields.conflictCount || undefined],
    ]} />
    {url && <Kv pairs={[["url", fields.finalUrl ?? fields.url], ["method", fields.method], ["mime", fields.contentType]]} />}
    {targets?.length ? <div className="tc-tree">{targets.map((path, index) =>
      <ToolFileRow key={index} path={path} link={links[index] === null ? null : jsonString(links[index])} probe={targets.length <= 64} />)}
    </div> : null}
    {jsonStringArray(fields.notes)?.map((note, index) => <div key={index} className="tc-note">{note}</div>)}
    {jsonString(fields.summary) && <div className="tc-summary">{jsonString(fields.summary)}</div>}
    {lines && (markdown ? <ScrollPane className="tc-markdown"><ToolMarkdown text={lines.join("\n")} /></ScrollPane>
      : <CodeLines lines={lines} start={start} lineNumbers={!useOutput && Array.isArray(display?.lineNumbers) ? display.lineNumbers : undefined}
        language={languageFromFilePath(toolFilePath(tool))} />)}
    {fields.truncated === true && !env.outputMeta?.truncation && <TruncationMark />}
    {fields.conflictCount ? <div className="tc-warning">{t("toolCard.unresolved")}</div> : null}
  </>;
}

export function DocumentationBody({ env }: ToolBodyProps) {
  const text = env.textOutput ?? jsonString(env.result.output) ?? stringLines(env.result.preview)?.join("\n") ?? "";
  return <>
    <Kv pairs={[["path", env.args.path ?? env.args.target]]} />
    <ScrollPane className="tc-markdown tool-card-scroll" data-tool-scroll="both">
      <ToolMarkdown text={text} />
    </ScrollPane>
  </>;
}

export function ConfigBody({ env }: ToolBodyProps) {
  const { t } = useI18n();
  const cfg = jsonRecord(env.result.cfg);
  const outcome = jsonString(cfg?.outcome);
  return <>
    {outcome && <span className="chip gray xs">{t("toolCard.config" + outcome)}</span>}
    <Kv pairs={[["key", cfg?.path ?? env.args.path], ["count", cfg?.count], ["modified", cfg?.modified],
      ["previous", cfg?.previous], ["value", cfg?.value], ["effective", cfg?.effective], ["persist", cfg?.save]]} />
    {env.textOutput && <ScrollPane className="tc-markdown"><ToolMarkdown text={env.textOutput} /></ScrollPane>}
  </>;
}

export function WriteBody({ env }: ToolBodyProps) {
  const languageFromFilePath = usePathLanguage();
  const { result, args, tool, textOutput } = env;
  const { t } = useI18n();
  const preview = stringLines(result.preview) ?? contentLines(args.content ?? result.content);
  const lines = jsonNumber(result.lines) ?? preview?.length;
  return <>
    <Kv pairs={[["lines", lines], ["encoding", result.encoding]]} />
    {preview && <CodeLines lines={preview} language={languageFromFilePath(toolFilePath(tool))} />}
    {(result.madeExecutable ?? result.executable) === true && <div className="tc-note">{t("toolCard.executable")}</div>}
    {textOutput && <div className="tc-summary">{textOutput}</div>}
  </>;
}
