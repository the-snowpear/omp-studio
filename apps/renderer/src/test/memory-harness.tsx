import { useState } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "../i18n";
import { ProcessMemoryPanel } from "../ProcessMemoryPanel";
import { previewMemoryHistory } from "../preview/memoryPreview";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../styles/motion.css";
import "../styles/diagnostics.css";

// Development-only controlled bridge: exercises the production read branch without Electron.
const params = new URLSearchParams(location.search);
document.documentElement.dataset.perfTier = "L1";
function Harness() {
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  const [dark, setDark] = useState(false);
  const [preview, setPreview] = useState(params.get("preview") === "1");
  const [missing, setMissing] = useState(false);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  window.ompStudioChrome = {
    sampleProcessMemory: async () => {
      const sample = previewMemoryHistory(60, 1, 5000, Date.now())[0]!;
      if (!missing) return sample;
      return { ...sample, totalPrivateWorkingSetKb: undefined,
        rows: sample.rows.map(row => ({ ...row, privateWorkingSetKb: undefined })) };
    },
  } as unknown as NonNullable<typeof window.ompStudioChrome>;
  return <I18nProvider forcedLanguage={language}>
    <main className="dx-page" style={{ maxWidth: 1120, margin: "32px auto", padding: 20 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12, marginBottom: 20 }}>
        <button className="btn outline" onClick={() => setLanguage(value => value === "zh" ? "en" : "zh")}>中文 / English</button>
        <button className="btn outline" onClick={() => setDark(value => !value)}>Light / Dark</button>
        <button className="btn outline" onClick={() => setPreview(value => !value)}>{preview ? "Preview fixture" : "Controlled bridge"}</button>
        <button className="btn outline" onClick={() => setMissing(value => !value)}>{missing ? "Restore private counter" : "Missing private counter"}</button>
      </div>
      <ProcessMemoryPanel enabled preview={preview} demo={preview} />
    </main>
  </I18nProvider>;
}
const root = createRoot(document.getElementById("root")!);
root.render(<Harness />);
import.meta.hot?.dispose(() => {
  root.unmount();
  window.ompStudioChrome = undefined;
});
