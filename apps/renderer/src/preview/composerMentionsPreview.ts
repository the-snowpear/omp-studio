import type { ComposerMentionItem, StudioAgentSnapshot } from "@omp-studio/studio-protocol";
import { findPreviewThread, previewSessionId } from "./fixtures";
export const PREVIEW_COMPOSER_AGENTS = [{
  agentId: "reviewer", generation: 1, displayName: "reviewer", kind: "worker", status: "running",
  updatedAt: "2026-12-08T00:00:00Z", hasLiveSession: true, hasTranscript: true, unreadCount: 0, activeJobIds: [],
}] as unknown as readonly StudioAgentSnapshot[];
export function composerMentionsPreview(zh: boolean): ComposerMentionItem[] {
  const sample = findPreviewThread("t1", zh)?.thread;
  return [
    { id: "reviewer", label: "reviewer", category: "chat", insertText: "agent://reviewer", detail: zh ? "当前项目 · 审查变更" : "Current project · Reviewing changes", status: "running" },
    { id: "peer", label: zh ? "设计系统" : "Design system", category: "chat", insertText: "agent://4216", detail: "design-system", status: "idle" },
    { id: "history", label: sample?.title ?? (zh ? "输入框性能优化" : "Composer performance"), category: "chat", insertText: `session://${previewSessionId("t1")}`, detail: zh ? "历史会话" : "Previous chat" },
    { id: "git-main", label: "main", category: "vcs", insertText: "git://main", detail: zh ? "本地分支" : "Local branch" },
    { id: "git-head", label: zh ? "最近一次提交" : "Latest commit", category: "vcs", insertText: "git://HEAD", detail: "05464225" },
    { id: "browser", label: zh ? "浏览器" : "Browser", category: "int", insertText: "help://eval/browser", detail: zh ? "浏览器自动化" : "Browser automation", capabilityActivation: { kind: "browser" } },
    { id: "computer", label: zh ? "电脑操作" : "Computer use", category: "int", insertText: "help://eval/computer", detail: zh ? "截图、输入和辅助功能" : "Screenshots, input and accessibility", capabilityActivation: { kind: "computer" } },
    { id: "mcp", label: zh ? "组件规范" : "Component guide", category: "int", insertText: "mcp://docs/components", detail: "workspace-docs" },
    { id: "ssh", label: "build-server", category: "ssh", insertText: "ssh://build-server/", detail: "build.internal" },
  ];
}
