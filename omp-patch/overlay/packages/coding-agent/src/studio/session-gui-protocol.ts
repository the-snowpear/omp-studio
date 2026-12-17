import {
	AGENT_BTW_KINDS,
	isAgentBtwKind,
	validateAgentBtwOperation,
	type AgentBtwOperation,
	type AgentBtwResultMap,
} from "./agent-btw-protocol";
import { validateResourceOperation, type ResourceOperation, type ResourcePage } from "./resources-protocol";
export type SessionTier = "standard" | "slow" | "priority" | "ultrafast";
export interface SessionTierState {
	selector: string;
	configured: string;
	effective: SessionTier;
	choices: Array<{ id: SessionTier; available: boolean; reason?: string }>;
	usageStatus?: string;
}
export interface RuntimeSkillIdentity {
	id: string;
	name: string;
	description: string;
	namespace?: string;
	source: string;
	scope?: "workspace" | "global" | "builtin" | "runtime";
	conflict: boolean;
	path?: string;
	learned?: true;
}
export type SessionGuiOperation =
	| ResourceOperation
	| AgentBtwOperation
	| { kind: "session.tier.get"; sessionId: string }
	| { kind: "session.tier.set"; sessionId: string; selector: string; tier: SessionTier }
	| { kind: "session.skills.list"; sessionId: string };
export interface SessionGuiResultMap extends AgentBtwResultMap {
	"resource.read": ResourcePage;
	"session.tier.get": SessionTierState;
	"session.tier.set": SessionTierState;
	"session.skills.list": { skills: RuntimeSkillIdentity[]; warnings: string[] };
}
export const SESSION_GUI_KINDS = [
	"resource.read",
	...AGENT_BTW_KINDS,
	"session.tier.get",
	"session.tier.set",
	"session.skills.list",
] as const;
export const SESSION_GUI_READ_KINDS = [
	"resource.read",
	"agent.btw.read",
	"session.tier.get",
	"session.skills.list",
] as const;
export function isSessionGuiKind(kind: string): kind is SessionGuiOperation["kind"] {
	return (SESSION_GUI_KINDS as readonly string[]).includes(kind);
}
function object(value: unknown): Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid session GUI object");
	return value as Record<string, unknown>;
}
function text(value: unknown, max = 4096, empty = false): void {
	if (typeof value !== "string" || (!empty && !value.length) || value.length > max || value.includes("\0"))
		throw Error("Invalid session GUI text");
}
function tier(value: unknown): void {
	if (!["standard", "slow", "priority", "ultrafast"].includes(value as string)) throw Error("Invalid session tier");
}
export function validateSessionGuiOperation(value: unknown): asserts value is SessionGuiOperation {
	if ((value as { kind?: string })?.kind === "resource.read") {
		validateResourceOperation(value);
		return;
	}
	if (isAgentBtwKind((value as { kind?: string })?.kind ?? "")) {
		validateAgentBtwOperation(value);
		return;
	}
	const kind = (value as { kind?: unknown })?.kind;
	if (typeof kind !== "string" || !isSessionGuiKind(kind)) throw Error("Invalid session GUI operation");
	const row = object(value);
	text(row.sessionId, 512);
	if (kind === "session.tier.set") {
		text(row.selector);
		tier(row.tier);
	}
}
