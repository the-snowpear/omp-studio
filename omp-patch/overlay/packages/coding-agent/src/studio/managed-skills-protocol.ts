import { runtimeText } from "./locale";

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
export const MANAGED_SKILLS_KINDS = [
	"skills.managed.list",
	"skills.managed.provenance",
	"skills.managed.delete",
] as const;
export const MANAGED_SKILLS_READ_KINDS = ["skills.managed.list", "skills.managed.provenance"] as const;
export function isManagedSkillsKind(kind: string): kind is ManagedSkillsOperation["kind"] {
	return (MANAGED_SKILLS_KINDS as readonly string[]).includes(kind);
}
export function validateManagedSkillsOperation(value: unknown): asserts value is ManagedSkillsOperation {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error(runtimeText("托管技能操作无效", "Expected managed skills operation"));
	const row = value as Record<string, unknown>;
	if (typeof row.kind !== "string" || !isManagedSkillsKind(row.kind))
		throw new Error(runtimeText("未知的托管技能操作", "Unknown managed skills operation"));
	if (typeof row.sessionId !== "string" || !row.sessionId || row.sessionId.includes("\0"))
		throw new Error(runtimeText("需要会话标识", "Expected session identity"));
	if (
		row.kind !== "skills.managed.list" &&
		(typeof row.name !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(row.name))
	)
		throw new Error(runtimeText("需要有效的托管技能名称", "Expected managed skill name"));
}
