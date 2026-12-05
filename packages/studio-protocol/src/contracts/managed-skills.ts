/** Public provenance contains only Studio-authorized identities, never native paths. */
export interface ManagedSkillProvenanceView {
  generator: "learn" | "manage_skill";
  created?: string;
  updated: string;
  projectCount: number;
  sessionCount: number;
  sessions: Array<{ workspaceId: string; sessionId: string; label?: string }>;
}
export interface ManagedSkillRecord {
  name: string;
  description: string;
  providerId: "omp-managed";
  provenance?: ManagedSkillProvenanceView;
}
export type ManagedSkillsOperation =
  | { kind: "skills.managed.list"; sessionId: string }
  | { kind: "skills.managed.provenance"; sessionId: string; name: string }
  | { kind: "skills.managed.delete"; sessionId: string; name: string };
export interface ManagedSkillsResultMap {
  "skills.managed.list": { skills: ManagedSkillRecord[] };
  "skills.managed.provenance": { name: string; provenance?: ManagedSkillProvenanceView };
  "skills.managed.delete": { name: string; deleted: true };
}
export const MANAGED_SKILLS_KINDS = ["skills.managed.list", "skills.managed.provenance", "skills.managed.delete"] as const;
export const MANAGED_SKILLS_READ_KINDS = ["skills.managed.list", "skills.managed.provenance"] as const;
export function isManagedSkillsKind(kind: string): kind is ManagedSkillsOperation["kind"] {
  return (MANAGED_SKILLS_KINDS as readonly string[]).includes(kind);
}
