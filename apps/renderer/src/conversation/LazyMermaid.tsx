import { useEffect, useRef, useState, type RefObject } from "react";
import { useI18n } from "../i18n";
import { registerRendererResource } from "../rendererResources";
import { MERMAID_CONFIG, mermaidBudget, MermaidQueue } from "./mermaidQueue";
import { afterPreviewScroll, usePreviewVisibility } from "../graphics/previewActivity";
import { subscribeSvgTheme } from "../graphics/SvgFigureImage";
import { MermaidFigure } from "../diagrams/MermaidFigure";

let renderId = 0;
export const mermaidQueue = new MermaidQueue({
  hidden: () => typeof document !== "undefined" && document.hidden,
  render: async (code, config, active) => {
    const { default: mermaid } = await import("mermaid");
    await new Promise<void>(resolve => afterPreviewScroll(document.documentElement, resolve));
    if (!active() || !mermaidBudget(code).allowed) return undefined;
    mermaid.initialize(config);
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;left:-100000px;top:0;pointer-events:none";
    document.body.append(container);
    try { return (await mermaid.render(`omp-mermaid-${++renderId}`, code, container)).svg; }
    finally { container.remove(); }
  },
});
const unregister = registerRendererResource("content", () => {
  const stats = mermaidQueue.getDiagnostics();
  return { mermaidEntries: stats.cacheEntries!, mermaidBytes: stats.cacheBytes! };
});
const resume = () => mermaidQueue.pump();
if (typeof document !== "undefined") document.addEventListener("visibilitychange", resume);
const dispose = () => { unregister(); document.removeEventListener("visibilitychange", resume); mermaidQueue.dispose(); };
if (typeof window !== "undefined") window.addEventListener("pagehide", dispose, { once: true });
import.meta.hot?.dispose(() => { window.removeEventListener("pagehide", dispose); dispose(); });

export function useMermaidSvg(code: string, visible: boolean, host: RefObject<HTMLElement | null>, initialSvg?: string) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === "dark");
  const observeTheme = !!code;
  useEffect(() => {
    if (!observeTheme) return;
    const doc = host.current?.ownerDocument ?? document;
    const update = () => setDark(doc.documentElement.dataset.theme === "dark");
    update();
    return subscribeSvgTheme(doc, update);
  }, [host, observeTheme]);
  const [result, setResult] = useState<{ code: string; dark: boolean; svg: string | null } | undefined>(() => initialSvg ? { code, dark, svg: initialSvg } : undefined);
  const current = result?.code === code && result.dark === dark;
  const budget = mermaidBudget(code, zh);
  useEffect(() => {
    if (!visible || !budget.allowed || current) return;
    let alive = true;
    let cancel: (() => void) | undefined;
    let cancelCommit = () => {};
    const request = () => {
      if (cancel !== undefined) return;
      const response = mermaidQueue.request(code, { active: () => alive,
        result: (svg) => {
          const el = host.current;
          if (!el || !alive) return;
          cancelCommit = afterPreviewScroll(el, () => { if (alive) setResult({ code, dark, svg }); });
        } }, dark ? { ...MERMAID_CONFIG, theme: "dark" } : MERMAID_CONFIG);
      if (response.status === "accepted") cancel = response.cancel;
    };
    const offSlot = mermaidQueue.onSlot(request);
    request();
    return () => { alive = false; cancel?.(); cancelCommit(); offSlot(); };
  }, [code, dark, visible, budget.allowed, current]);
  const svg = result?.code === code ? result.svg : undefined;
  return { svg, budget };
}

export function LazyMermaid({ code, onFailure, onSource }: { code: string; onFailure?: (message: string) => void; onSource?: () => void }) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const host = useRef<HTMLDivElement>(null);
  const visible = usePreviewVisibility(host, true);
  const { svg, budget } = useMermaidSvg(code, visible, host);
  useEffect(() => { if (svg === null || !budget.allowed) onFailure?.(budget.reason ?? (zh ? "图表无法渲染" : "Diagram could not be rendered")); }, [svg, budget.allowed, budget.reason, onFailure, zh]);
  if (svg) return <div ref={host}><MermaidFigure code={code} svg={svg} onFailure={onFailure} onSource={onSource} /></div>;
  if (onSource && (svg === null || !budget.allowed)) return null;
  return <div ref={host} className="mermaid-box">
    <span className="mermaid-pending" role={svg === null || !budget.allowed ? "alert" : "status"}>{budget.reason ?? (svg === null ? (zh ? "图表无法渲染，已保留源码" : "Diagram could not be rendered; source retained") : (zh ? "图表等待渲染…" : "Waiting to render diagram…"))}</span>
    <pre className="codeblock md-code-pre"><code>{code}</code></pre>
  </div>;
}
