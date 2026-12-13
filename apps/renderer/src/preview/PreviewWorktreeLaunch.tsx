import { useEffect, useState } from "react";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import { useI18n } from "../i18n";
import { WorktreeLaunchCard, type WorktreeLaunchState } from "../workspaces/WorktreeLaunchCard";
import { usePreviewMode } from "./PreviewContext";
import { PREVIEW_SESSION_WORKTREES } from "./sessionWorktreesPreview";

const phases = ["preparing", "checking-out", "running-hook", "refreshing", "registering", "opening-session", "ready"] as const;
export function PreviewWorktreeLaunch({ intent }: { intent: Extract<DraftSessionPreset["worktree"], { mode: "create" }> }) {
  const { marks } = usePreviewMode();
  const zh = useI18n().resolvedLanguage === "zh";
  const [state, setState] = useState<WorktreeLaunchState>();
  const phase = state?.phase;
  useEffect(() => {
    if (!phase || phase === "ready") return;
    const timer = setTimeout(() => setState(previous => {
      if (!previous) return;
      const next = phases[previous.phases.length]!;
      return { ...previous, phase: next, phases: [...previous.phases, next] };
    }), 1000);
    return () => clearTimeout(timer);
  }, [phase]);
  if (!state) return <button type="button" className="btn ghost small" onClick={() => {
    const fixture = PREVIEW_SESSION_WORKTREES[0]!;
    setState({ phase: "preparing", phases: ["preparing"], startedAt: Date.now(), base: intent.base,
      branch: intent.branch ?? fixture.branch, sourceBranch: "main", project: "omp-studio", directory: fixture.directory, keepChanges: intent.keepChanges });
  }}>{marks ? (zh ? "演示工作树准备过程" : "Preview worktree setup") : (zh ? "准备工作树" : "Prepare worktree")}</button>;
  return <WorktreeLaunchCard state={state} onCancel={() => setState(undefined)} onContinueHere={() => setState(undefined)} />;
}
