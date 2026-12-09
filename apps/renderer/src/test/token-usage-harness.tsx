import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { SessionTelemetrySnapshot } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider, PreviewSurface } from "../preview/PreviewContext";
import { previewGenerationSpeed, previewGenerationSpeedAt } from "../preview/generationSpeedPreview";
import { TokenUsagePanel } from "../usage/TokenUsagePanel";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../styles/typography.css";
import "../styles/light.css";
import "../styles/motion.css";

const BASE: SessionTelemetrySnapshot = {
  sessionId: "speed-harness" as SessionTelemetrySnapshot["sessionId"], capturedAt: "2026-11-02T07:20:00Z", context: null,
  tokens: { input: 42000, output: 73000, reasoning: 6000, cacheRead: 96000, cacheWrite: 400, total: 211400, cost: 4.62 },
  lastCompletedTurn: { input: 42100, output: 6800, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 48900, cost: 0.2, durationMs: 102000, completedAt: "2026-11-02T07:20:00Z" },
};
type State = "done" | "live" | "waiting" | "tool" | "empty" | "legacy";
function Harness() {
  const params = new URLSearchParams(location.search);
  const [language, setLanguage] = useState<"zh" | "en">(params.get("lang") === "en" ? "en" : "zh");
  const [preview, setPreview] = useState(params.get("preview") === "1");
  const [state, setState] = useState<State>("done");
  const [seconds, setSeconds] = useState(66);
  const [playing, setPlaying] = useState(false);
  const [closed, setClosed] = useState(false);
  const [action, setAction] = useState("");
  const zh = language === "zh";
  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setSeconds(old => {
      if (old >= 101) { setPlaying(false); setState("done"); return 102; }
      return old + 1;
    }), 250);
    return () => clearInterval(timer);
  }, [playing]);
  const generationSpeed = state === "empty" ? { turns: [] }
    : state === "legacy" ? undefined : state === "done" ? previewGenerationSpeed
    : previewGenerationSpeedAt(state === "waiting" ? 1.5 : state === "tool" ? 27 : seconds);
  const snapshot = { ...BASE, ...(generationSpeed ? { generationSpeed } : {}) };
  return <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><PreviewSurface preview={preview}>
    <main style={{ minHeight: "100vh", padding: 24, background: "var(--bg)", overflow: "auto" }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}>
        <button className="btn small outline" id="language" onClick={() => setLanguage(zh ? "en" : "zh")}>{zh ? "English" : "中文"}</button>
        <button className="btn small outline" id="theme" onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; }}>{zh ? "明暗主题" : "Light / dark"}</button>
        <button className="btn small outline" id="source" onClick={() => setPreview(old => !old)}>{preview ? (zh ? "演示 fixture" : "Preview fixture") : (zh ? "真实读取分支 · 受控数据" : "Real read path · controlled data")}</button>
        <button className="btn small outline" id="motion" onClick={() => { document.documentElement.dataset.perfTier = document.documentElement.dataset.perfTier ? "" : "L1"; }}>{zh ? "减弱动效" : "Reduced motion"}</button>
      </div>
      {!preview && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 20 }}>
        {([["done", "已完成", "Completed"], ["live", "生成中", "Generating"], ["waiting", "等待首字", "Waiting"], ["tool", "工具执行", "Tool"], ["empty", "无数据", "Empty"], ["legacy", "旧端无采样", "Legacy"]] as const).map(([key, cn, en]) => <button className="btn small outline" key={key} data-state={key} onClick={() => { setState(key); setPlaying(false); }}>{zh ? cn : en}</button>)}
        <button className="btn small outline" id="play" onClick={() => { setSeconds(0); setState("live"); setPlaying(true); }}>{zh ? "回放" : "Replay"}</button>
      </div>}
      {closed ? <button className="btn" onClick={() => setClosed(false)}>{zh ? "重新打开" : "Reopen"}</button> : <div className="menu tok-pop" style={{ position: "relative", top: 0, left: 0, maxWidth: "100%", maxHeight: "calc(100vh - 160px)" }}>
        <TokenUsagePanel telemetry={snapshot} view={{ status: "ready", source: "live", telemetry: snapshot }} onClose={() => setClosed(true)} onOpenCounter={() => setAction(zh ? "已打开离线计数" : "Offline counter opened")} />
      </div>}
      <div role="status">{action}</div>
    </main>
  </PreviewSurface></PreviewModeProvider></I18nProvider>;
}
document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";
createRoot(document.getElementById("root")!).render(<Harness />);
