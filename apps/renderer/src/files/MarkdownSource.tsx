import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Text } from "@codemirror/state";
import { ContentView } from "../content";
import type { FilePanelDescriptor } from "../dock/types";
import { useI18n } from "../i18n";
import { FileDocumentContext } from "./fileLinks";

class PreviewBoundary extends Component<{ children: ReactNode; fallback: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

/** An invisible Markdown preview should never cause an editor transaction to flatten its Text. */
export function MarkdownSource({ draft, descriptor, preview, onEdit }: {
  draft: Text; descriptor: FilePanelDescriptor; preview: boolean; onEdit: () => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [shown, setShown] = useState(draft);
  const text = useMemo(() => shown.toString(), [shown]);
  useEffect(() => {
    if (shown === draft) return;
    const timer = setTimeout(() => setShown(draft), 120);
    return () => clearTimeout(timer);
  }, [draft, shown]);
  return <PreviewBoundary fallback={<div className="file-empty">
    <p>{zh ? "无法显示 Markdown 预览，源码已保留。" : "Markdown preview failed. Your source is preserved."}</p>
    <button className="btn small outline" onClick={onEdit}>{zh ? "查看源码" : "Show source"}</button>
  </div>}>
    {shown !== draft && <span role="status" className="file-preview-pending">{zh ? "正在更新预览…" : "Updating preview…"}</span>}
    <FileDocumentContext.Provider value={{ targetId: descriptor.targetId, workspaceId: descriptor.workspaceId,
      basePath: descriptor.path, preview, ...(descriptor.source ? { source: descriptor.source } : {}) }}>
      <ContentView preset="file-preview" text={text} />
    </FileDocumentContext.Provider>
  </PreviewBoundary>;
}
