import { memo, useState, useEffect, useRef, type ReactNode } from "react";
import { CommandBlock, commandShell } from "../../conversation/CommandBlock";
import { LazyMermaid } from "../../conversation/LazyMermaid";
import { GraphicPreview } from "../../graphics/GraphicPreview";
import { SvgFigureImage } from "../../graphics/SvgFigureImage";
import { graphicFormat } from "../../graphics/graphic-types";
import { HighlightedCode } from "../../highlight/HighlightedCode";
import { computeHighlight } from "../../highlight/compute";
import { HIGHLIGHT_MAX_UNITS } from "../../highlight/protocol";
import { renderHighlightTokens } from "../../highlight/renderTokens";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { performanceOptions } from "../../performanceOptions";
import type { ContentPolicy } from "../types";

function CodeFrame({ language, text, children, streaming, terminal }: { language: string; text: string; children: ReactNode; streaming: boolean; terminal: boolean }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current !== null) clearTimeout(timer.current); }, []);
  if (terminal && commandShell(language)) return <CommandBlock language={language} text={text} streaming={streaming}>{children}</CommandBlock>;
  return <div className="md-code">
    <div className="md-code-head">
      <span className="md-code-lang">{language || "text"}</span>
      {streaming ? <span className="md-code-hint">{zh ? "流式输出中" : "Streaming"}</span> : <button type="button" className="md-code-copy" aria-label={copied ? (zh ? "已复制" : "Copied") : (zh ? "复制代码" : "Copy code")} data-tip={copied ? (zh ? "已复制" : "Copied") : (zh ? "复制代码" : "Copy code")} onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          if (timer.current !== null) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), 1500);
        }).catch(() => {});
      }}><Icon name={copied ? "check" : "copy"} /></button>}
    </div>
    <pre className="codeblock md-code-pre">{children}</pre>
  </div>;
}

export const CodeBlockView = memo(function CodeBlockView({ language, code, streaming, policy }: {
  language: string; code: string; meta: string; streaming: boolean; policy: ContentPolicy;
}) {
  const text = code.replace(/\n$/, "");
  if (!policy.interactive) return <pre className="codeblock md-code-pre"><code>{code}</code></pre>;
  if (language === "svg" && streaming) return <SvgFigureImage source={text} alt="SVG" streaming />;
  if (language === "mermaid" && !streaming) return <LazyMermaid code={text} />;
  if (!streaming && graphicFormat("graphic." + language)) return <GraphicPreview name={"graphic." + language} text={text} />;
  let child: ReactNode = <code className={language ? "language-" + language : undefined}>{code}</code>;
  if (!streaming && language && code.length <= HIGHLIGHT_MAX_UNITS) {
    if (performanceOptions.highlightWorker) child = <HighlightedCode language={language} code={code} />;
    else {
      try { child = <code className={"hljs language-" + language}>{renderHighlightTokens(computeHighlight(language, code))}</code>; }
      catch { /* Never lose source text for an unknown grammar. */ }
    }
  }
  return <CodeFrame language={language} text={text} streaming={streaming} terminal={policy.terminal}>{child}</CodeFrame>;
});
