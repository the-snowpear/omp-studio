import { useI18n } from "../../../i18n";
import { jsonRecord, jsonString } from "../../conversationViewModel";
import { jsonStringArray } from "../values";
import type { ToolBodyProps } from "../envelope";
import { JsonBlock, Kv, ScrollPane, ToolMarkdown } from "../primitives";

export function RetainBody({ env }: ToolBodyProps) {
  const { result, args, textOutput } = env;
  const items = Array.isArray(args.items) ? args.items : [];
  return <>
    <Kv pairs={[["stored", result.count ?? result.stored ?? args.stored]]} />
    {items.length > 0 && <ul className="tc-mem">{items.map((item, i) => {
      const entry = jsonRecord(item);
      const text = jsonString(item) ?? jsonString(entry?.text ?? entry?.content ?? entry?.fact);
      return <li key={i}>{text ?? <JsonBlock value={item} />}</li>;
    })}</ul>}
    {textOutput && <ToolMarkdown text={textOutput} />}
  </>;
}

export function RecallBody({ env }: ToolBodyProps) {
  const { resolvedLanguage } = useI18n();
  const { result, args, textOutput } = env;
  const excerpts = jsonStringArray(result.excerpts ?? args.excerpts) ?? [];
  const text = textOutput || jsonString(result.answer ?? args.answer);
  return <>
    <Kv pairs={[["query", args.query ?? result.query], ["matches", result.count ?? args.count ?? (!text && !excerpts.length && !env.isLive && !env.isError ? 0 : undefined)]]} />
    {text ? <ScrollPane className="tc-answer tc-markdown tool-card-scroll" data-tool-scroll="both"><ToolMarkdown text={text} /></ScrollPane>
      : excerpts.length ? <div className="tc-mem">{excerpts.map((item, index) => <div key={index} className="mem-ex">{item}</div>)}</div>
      : !env.isLive && !env.isError && !result.count && !args.count && <div className="tc-note">{resolvedLanguage === "zh" ? "没有匹配项" : "No matches"}</div>}
  </>;
}

export function MemoryChangeBody({ env }: ToolBodyProps) {
  const { kind, args, result, textOutput } = env;
  const skill = jsonRecord(args.skill);
  const text = jsonString(kind === "learn" ? args.memory : args.content);
  return <>
    <Kv pairs={[["op", result.action ?? args.op ?? skill?.action], ["id", args.id], ["scope", args.scope ?? result.bank],
      ["skill", result.skill ?? skill?.name], ["status", result.status], ["replacementId", args.replacement_id],
      ["importance", args.importance]]} />
    {text && <ScrollPane className="tc-answer tc-markdown"><ToolMarkdown text={text} /></ScrollPane>}
    {jsonString(args.context) && <div className="tc-summary">{jsonString(args.context)}</div>}
    {textOutput && <ScrollPane className="tc-answer tc-markdown"><ToolMarkdown text={textOutput} /></ScrollPane>}
  </>;
}
