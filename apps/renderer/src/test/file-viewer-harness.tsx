/** Exercise production viewers and dock hosts with the isolated preview fixtures. */
import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { StudioClient } from "@omp-studio/client-contract";
import { DockProvider } from "../dock/DockContext";
import { DockFloatingLayer, DockGroupRegion } from "../dock/DockRegions";
import { DockStore } from "../dock/store";
import { WORKBENCH_PANELS } from "../panels/registry";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import { I18nProvider, useI18n } from "../i18n";
import { FileDockInstances } from "../files/FileDockInstances";
import { useOpenFile } from "../files/fileLinks";
import { FileCloseDialog } from "../files/FileCloseDialog";
import { protectSelection } from "../composer/fileContext";
import type { FileViewerActions } from "../files/fileActions";
import { FileViewerSettings, OfficeComponentSettings } from "../files/FileViewerSettings";
import { ContentView } from "../content";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../styles/workbench.css";
import "../styles/typography.css";
import "../styles/tabs.css";
import "../App.css";
import "../dock/dock.css";
import "../dock/menus.css";
import "../dock/integration.css";
const client = { command: () => { throw new Error("Preview must not write to Host"); }, query: () => { throw new Error("Preview must not read Host"); } } as unknown as StudioClient;
const store = new DockStore(null); store.switchScope({ target: "local", project: "files-qa", session: "file-chat-a" }, true);
function Harness({ onToggleLanguage }: { onToggleLanguage: () => void }) {
  const open = useOpenFile(), [settings, setSettings] = useState(false), [context, setContext] = useState("");
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  // Stands in for the workbench Composer so 添加到对话 can be exercised without a Host.
  const actions: FileViewerActions = {
    openers: [{ id: "vscode", name: "VS Code" }], runShell: () => {},
    destination: () => ({ owner: "file-chat-a", title: zh ? "演示对话" : "Demo conversation", targetId: null, workspaceId: "files-qa" }),
    addContext: async (input, current) => {
      if (current && !current()) return "cancelled";
      if (input.kind === "selection") {
        const result = await protectSelection(input, zh, current ?? (() => true), undefined, undefined);
        if (typeof result === "string") return result;
        setContext(result.content.join(""));
      } else setContext(`@${input.path}${input.lines ? ` L${input.lines[0]}-L${input.lines[1]}` : ""}`);
      return "inserted";
    },
  };
  return <div data-dock-workbench style={{ minHeight: "100vh", background: "var(--bg)", color: "var(--text)", padding: 20 }}>
    <header style={{ display: "flex", gap: 12, alignItems: "center" }}><strong>{zh ? "文件窗口验收" : "File viewer acceptance"}</strong><button className="btn outline" onClick={() => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; }}>{zh ? "切换主题" : "Toggle theme"}</button><button className="btn outline" onClick={onToggleLanguage}>{zh ? "English" : "中文"}</button><button className="btn outline" onClick={() => setSettings(value => !value)}>{zh ? "设置" : "Settings"}</button></header>
    <nav style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "18px 0" }}>{["README.md", "src/main.ts", "hello.lua", "app.cc", "solve.m", "main.zig", "Widget.svelte", "CMakeLists.txt", "build.sh", "partial.ts", "oversize.patch", "slow-save.ts", "lost-receipt.ts", "package.json", "report.pdf", "image.svg", "usage.csv", "report.xlsx", "sound.wav", "clip.webm", "report.docx", "slides.pptx"].map(path => <button className="btn small outline" key={path} onClick={() => open({ path, workspaceId: "files-qa" })}>{path}</button>)}</nav>
    <ContentView preset="file-preview" text={'[打开代码](src/main.ts:2) 和行内文件路径 `README.md`。'} />
    <p data-testid="composer-context">Composer: {context || (zh ? "（空）" : "(empty)")}</p>
    {settings ? <div style={{ maxWidth: 900 }}><FileViewerSettings /><OfficeComponentSettings /></div> : null}
    <aside style={{ position: "absolute", right: 0, top: 150, width: 440, height: "calc(100vh - 150px)" }}><DockGroupRegion region="right" visible /></aside>
    <FileDockInstances workspaceId="files-qa" targetId={null} onSettings={() => setSettings(true)} actions={actions} />
    <DockFloatingLayer /><FileCloseDialog />
  </div>;
}
function LocalizedHarness() {
  const [language, setLanguage] = useState<"zh" | "en">("zh");
  return <PreviewModeProvider switchEnabled><I18nProvider forcedLanguage={language}><ExecutionTargets client={client}>{() => <DockProvider definitions={WORKBENCH_PANELS} store={store}><Harness onToggleLanguage={() => setLanguage(current => current === "zh" ? "en" : "zh")} /></DockProvider>}</ExecutionTargets></I18nProvider></PreviewModeProvider>;
}

document.documentElement.dataset.theme = "light";
createRoot(document.getElementById("root")!).render(<LocalizedHarness />);
