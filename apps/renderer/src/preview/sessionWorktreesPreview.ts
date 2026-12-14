import type { GitBranchRecord, GitWorktreeId } from "@omp-studio/client-contract";
import type { SessionWorktreeRow, WorktreeHookStatus } from "@omp-studio/studio-protocol";
export const previewWorktreeHook = (zh: boolean): WorktreeHookStatus => ({
  state: "succeeded", branch: "wt/queue-recovery", durationMs: 1280, warnings: [],
  refreshed: { skillsCount: 3, commandsCount: 2, addedSkills: [{ name: "project-checks", source: ".agents/skills/project-checks/SKILL.md", description: zh ? "工作区检查" : "Workspace checks", location: "worktree" }], addedCommands: [{ name: "verify", source: ".omp/commands/verify.md", description: zh ? "验证当前修改" : "Verify current changes", location: "worktree" }], removedSkills: [], removedCommands: [] },
});
export const PREVIEW_SESSION_WORKTREES: SessionWorktreeRow[] = [
  { id: "00000000-0000-4000-8000-000000000011", backend: "ovnfs", sourceDirectory: "~/omp-studio", branch: "wt/queue-recovery", directory: "~/omp-studio/queue-recovery", sessionId: "sess-7c2e91", current: false, dirty: false, hasCommits: true, detached: false, missing: false },
  { id: "00000000-0000-4000-8000-000000000012", branch: "wt/browser-observation", directory: "~/omp-studio/browser-observation", sessionId: "sess-4a8f20", current: false, dirty: true, hasCommits: false, detached: false, missing: false },
];

export function previewWorktreeBranches(current: string): GitBranchRecord[] {
  const occupied = PREVIEW_SESSION_WORKTREES[0]!;
  return [
    { name: current, remote: false, current: true, headOid: "b8c71a94b7ebd153174756800d6bba4a98a1d924", ahead: 0, behind: 0 },
    { name: occupied.branch, remote: false, current: false, headOid: "1f8da153236a6920b61d2574365d050936d1059e", ahead: 1, behind: 0, checkedOutWorktreeId: occupied.id as GitWorktreeId },
    { name: "origin/develop", remote: true, current: false, headOid: "a374b65e0f9bf1801aba6eb4c5de4f740a9eb47c", ahead: 0, behind: 0 },
  ];
}
