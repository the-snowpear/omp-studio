import { BrowserReopenBar } from "./shell";
import { ChunkedText } from "../../textChunks";
import { byteSize } from "../ToolOutputMetaFooter";
import {
  CodeLines, JsonBlock, Kv, ScrollPane, ToolMarkdown,
} from "../primitives";
import { Icon } from "../../../icons";
import { type MouseEvent } from "react";
import { SpillLink, hasStudioInternalScheme, isStudioInternalUri } from "../../SpillLink";
import { type ToolBodyProps } from "../envelope";
import { jsonNumber } from "../values";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { useI18n } from "../../../i18n";

export function InspectBody({ env }: ToolBodyProps) {
  const { result, args, textOutput } = env;
  const answer = textOutput ?? jsonString(result.answer ?? result.output);
  return <>
    <Kv pairs={[["mime", result.mimeType ?? result.mime], ["model", result.model]]} />
    {jsonString(args.question) && <div className="tc-summary">{jsonString(args.question)}</div>}
    {answer && <ScrollPane className="tc-answer tc-markdown"><ToolMarkdown text={answer} /></ScrollPane>}
  </>;
}

function Observation({ env }: ToolBodyProps) {
  const { args, result, textOutput } = env;
  const { t } = useI18n();
  const code = jsonString(args.code ?? result.code);
  const value = result.value ?? result.result;
  return <>
    {code && <>
      <div className="tc-label">{t("toolCard.script")}</div>
      <CodeLines lines={code.split("\n")} language="javascript" />
    </>}
    {textOutput && <ScrollPane className="codeblock"><ChunkedText text={textOutput} /></ScrollPane>}
    {value !== undefined && value !== textOutput && <JsonBlock value={value} />}
    {result.error !== undefined && typeof result.error !== "string" && <JsonBlock value={result.error} />}
    {Array.isArray(result.notices) && result.notices.map((notice, index) => <p key={index} className="tc-note">{String(notice)}</p>)}
  </>;
}

export function BrowserBody({ env }: ToolBodyProps) {
  const { result: fields, args } = env;
  const zh = useI18n().resolvedLanguage === "zh";
  const viewport = jsonRecord(fields.viewport);
  return <>
    <BrowserReopenBar />
    {Array.isArray(fields.nativeWindowIds) && fields.nativeWindowIds.length > 0 && <div className="tc-native-windows">
      <Icon name="monitor" extra="sm" />
      <span className="tc-native-windows-copy">
        <strong>{zh ? "唤起了系统原生窗口" : "Opened native system windows"}</strong>
        <small>{zh ? "下拉框、选择器或系统面板不在网页里，可在电脑面板中检查。" : "Pickers, menus or system sheets live outside the page. Inspect them in the Computer panel."}</small>
      </span>
      <span className="tc-native-windows-ids">{fields.nativeWindowIds.map(id => <code key={String(id)}>computer.window({String(id)})</code>)}</span>
    </div>}
    <Kv pairs={[["action", fields.action ?? args.action], ["browser", fields.browser], ["tab", fields.name ?? args.tab],
      ["url", fields.url ?? args.url ?? args.target], ["element", fields.elementHandle ?? fields.handle],
      ["viewport", viewport ? `${viewport.width} × ${viewport.height}` : undefined],
      ["screenshots", Array.isArray(fields.screenshots) ? fields.screenshots.length : undefined]]} />
    <Observation env={env} />
  </>;
}

export function ComputerBody({ env }: ToolBodyProps) {
  const { result, args } = env;
  return <>
    <Kv pairs={[["action", args.action], ["backend", result.backend], ["readOnly", result.readOnly],
      ["capture", result.capturePermission], ["input", result.inputPermission], ["accessibility", result.axPermission],
      ["screenshots", Array.isArray(result.screenshots) ? result.screenshots.length : undefined]]} />
    <Observation env={env} />
  </>;
}

export function WebSearchBody({ env }: ToolBodyProps) {
  const { tool } = env;
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const fields = tool.result ? env.result : env.args;
  const data = env.result;
  const response = jsonRecord(data?.response) ?? jsonRecord(fields.response) ?? {};
  const raw = response.sources ?? fields.cites ?? data?.sources;
  const cites = Array.isArray(raw) ? raw : [];
  const failures = Array.isArray(data?.failures) ? data.failures : [];
  const answer = (env.isLive || env.hydratedParts?.has("output") ? env.textOutput : undefined) ??
    jsonString(response.answer ?? fields.answer) ?? env.textOutput ?? jsonString(fields.output);
  const provider = jsonString(fields.provider ?? response.provider ?? env.args.provider);
  const queries = env.args.queries ?? env.args.query ?? fields.queries ?? fields.query;
  const openExternal = (event: MouseEvent<HTMLAnchorElement>, url: string) => {
    if (hasStudioInternalScheme(url)) { event.preventDefault(); return; }
    const chrome = (globalThis as { ompStudioChrome?: { openUrl?: (args: { url: string }) => unknown } }).ompStudioChrome;
    if (chrome?.openUrl === undefined) return;
    event.preventDefault(); chrome.openUrl({ url });
  };
  const normalizeUrl = (value: string): string | undefined => {
    const candidate = /^[a-z][a-z\d+.-]*:/i.test(value) ? value : `https://${value}`;
    try { const url = new URL(candidate); return /^https?:$/.test(url.protocol) ? url.href : undefined; } catch { return undefined; }
  };
  return (
    <>
      <Kv pairs={[["query", Array.isArray(queries) ? queries.join(" · ") : queries], ["provider", provider], ["sources", cites.length]]} />
      {failures.length ? <details className="tc-note"><summary>{zh ? "搜索回退" : "Search fallbacks"} · {failures.length}</summary>{failures.map((item, index) => { const failure = jsonRecord(item); return <p key={index}><strong>{jsonString(failure?.label) ?? jsonString(failure?.provider)}</strong> · {jsonNumber(failure?.status)} {jsonString(failure?.reason)}</p>; })}</details> : null}
      {answer ? <ScrollPane className="tc-answer tc-markdown tool-card-scroll" data-tool-scroll="both"><ToolMarkdown text={answer} /></ScrollPane> : null}
      {cites.length > 0 ? <div className="tc-cites">
        {cites.map((entry, index) => {
          const cite = jsonRecord(entry) ?? {};
          const rawUrl = jsonString(cite.url) ?? (typeof entry === "string" ? entry : undefined);
          if (rawUrl && hasStudioInternalScheme(rawUrl)) {
            return isStudioInternalUri(rawUrl) ? <SpillLink key={index} uri={rawUrl}>{jsonString(cite.title) ?? rawUrl}</SpillLink> : null;
          }
          const url = rawUrl === undefined ? undefined : normalizeUrl(rawUrl);
          if (url === undefined) return null;
          const title = jsonString(cite.title) ?? rawUrl;
          return (
            <a key={index} className="tc-cite" href={url} title={title === url ? url : `${title} · ${url}`} target="_blank" rel="noreferrer noopener" onClick={(event) => openExternal(event, url)}>
              <Icon name="link" extra="sm" /><span className="tc-cite-text"><span className="tc-cite-title">{title}</span><span className="tc-cite-url">{url}</span></span>
            </a>
          );
        })}
      </div> : null}
    </>
  );
}

export function GenerateImageBody({ env }: ToolBodyProps) {
  const { args, result, textOutput } = env;
  const images = Array.isArray(result.media) ? result.media.length : jsonNumber(result.images);
  return <>
    <Kv pairs={[["images", images], ["model", result.model], ["size", result.size ?? args.size]]} />
    <div className="tc-answer">{jsonString(args.prompt ?? args.subject ?? args.target)}</div>
    {textOutput && <div className="tc-note">{textOutput}</div>}
  </>;
}

export function SpeechBody({ env }: ToolBodyProps) {
  const { args, result, textOutput } = env;
  return <>
    <Kv pairs={[["voice", result.voiceId ?? args.voice], ["codec", result.codec], ["backend", result.backend],
      ["size", typeof result.bytes === "number" ? byteSize(result.bytes) : undefined]]} />
    {jsonString(args.text) && <div className="tc-answer">{jsonString(args.text)}</div>}
    {textOutput && <div className="tc-note">{textOutput}</div>}
  </>;
}
