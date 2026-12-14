import { memo, useState } from "react";
import { CommandBlock, commandShell } from "../../conversation/CommandBlock";
import { graphicFormat } from "../../graphics/graphic-types";
import { HighlightedCode } from "../../highlight/HighlightedCode";
import { normalizeHighlightLanguage } from "../../highlight/languages";
import { HIGHLIGHT_MAX_UNITS } from "../../highlight/protocol";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { performanceOptions } from "../../performanceOptions";
import type { ContentPolicy } from "../types";
import { CopyControl } from "./CopyControl";
import { MediaBlockView } from "./MediaBlockView";

const FOLD_LINES = 40;
function filename(meta: string) {
  const field = /(?:^|\s)(?:file(?:name)?|title|path)=(?:"([^"]+)"|'([^']+)'|([^\s]+))/i.exec(meta);
  return field?.[1] ?? field?.[2] ?? field?.[3] ?? (/^\S+\.\w+$/.test(meta) ? meta : undefined);
}

export const CodeBlockView = memo(function CodeBlockView({ language, code, meta, streaming, policy }: {
  language: string; code: string; meta: string; streaming: boolean; policy: ContentPolicy;
}) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const text = code.replace(/\n$/, "");
  const name = filename(meta);
  if (!policy.interactive) return <pre className="codeblock md-code-pre"><code>{code}</code></pre>;
  const languageId = language.toLowerCase();
  const terminal = policy.terminal && commandShell(languageId);
  const lines = text.split("\n").length;
  const fold = !streaming && lines > FOLD_LINES;
  const grammar = normalizeHighlightLanguage(languageId);
  const wrapTip = t(wrap ? "content.noWrap" : "content.wrap");
  const foldTip = expanded ? t("content.fold") : t("content.unfold", { count: lines });
  const frame = <div className={"md-code code-block" + (terminal ? " md-command" : "") + (wrap ? " is-wrapped" : "") + (fold && !expanded ? " is-folded" : "")}
    data-shell={terminal ? languageId : undefined}>
    <div className="md-code-head">
      <span className="md-code-lang">{language || "text"}</span>
      {name && <span className="md-code-file" title={name}>{name}</span>}
      <div className="md-code-tools">
        {streaming && <span className="md-code-hint">{t("content.streaming")}</span>}
        {terminal && <CommandBlock language={languageId} text={text} streaming={streaming} />}
        {fold && <button type="button" aria-label={foldTip} aria-expanded={expanded} data-tip={foldTip}
          className="icon-btn" onClick={() => setExpanded(!expanded)}><Icon name={expanded ? "chevron-u" : "chevron-d"} extra="sm" /></button>}
        <button type="button" className="icon-btn" aria-label={wrapTip} data-tip={wrapTip} aria-pressed={wrap}
          onClick={() => setWrap(!wrap)}><Icon name="wrap" extra="sm" /></button>
        <CopyControl value={text} label={t(terminal ? "content.copyCommand" : "content.copyCode")} disabled={streaming} />
      </div>
    </div>
    <pre className="codeblock md-code-pre">
      {grammar && performanceOptions.highlightWorker && code.length <= HIGHLIGHT_MAX_UNITS
        ? <HighlightedCode language={grammar} code={code} streaming={streaming} />
        : <code className={language ? "language-" + language : undefined}>{code}</code>}
    </pre>
    {fold && !expanded && <button type="button" className="md-show-lines" onClick={() => setExpanded(true)}>
      <Icon name="chevron-d" extra="sm" />{foldTip}
    </button>}
  </div>;
  const kind = graphicFormat("graphic." + languageId);
  if (!kind || (streaming && kind !== "svg")) return frame;
  return <MediaBlockView kind={kind} code={text} streaming={streaming} frame={frame} />;
});
