import type { StudioAgentSnapshot } from "./services/agent-hub-service";
import { AGENT_SUBCOMMAND_KINDS } from "./generated/contracts/agents-jobs";
import { runtimeText } from "./locale";

export { AGENT_SUBCOMMAND_KINDS };

export type AgentSubcommandsOperation =
	| { kind: "agent.stop"; agentId: string; expectedGeneration: number }
	| { kind: "agent.command.invoke"; agentId: string; expectedGeneration: number; command: string; args?: string }
	| { kind: "agent.view.focus"; agentId: string | null };

export interface AgentCommandInvokeResult {
	ok: boolean;
	command: string;
	output?: string;
	message?: string;
	agentInvoked?: boolean;
	snapshot: StudioAgentSnapshot;
}

/** An explicit projection: never forward MeshPeer's filesystem fields. */
export interface StudioAgentPeerSnapshot {
	id: string;
	agentId?: string;
	displayName: string;
	projectLabel: string;
	workspaceLabel?: string;
	scope: "tree" | "external";
	status: string;
}

export interface AgentPeersResult {
	peers: readonly StudioAgentPeerSnapshot[];
	peerMessagingEnabled: boolean;
}

export function isAgentSubcommandsKind(kind: string): kind is AgentSubcommandsOperation["kind"] {
	return (AGENT_SUBCOMMAND_KINDS as readonly string[]).includes(kind);
}

function agentId(value: unknown): void {
	if (typeof value !== "string" || !value.trim() || value.length > 512 || /[\u0000-\u001f]/u.test(value)) {
		throw new Error(runtimeText("代理标识无效", "Invalid agent id"));
	}
}

export function validateAgentSubcommandsOperation(value: unknown): void {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw new Error(runtimeText("代理命令请求无效", "Invalid agent command payload"));
	const row = value as Record<string, unknown>;
	if (typeof row.kind !== "string" || !isAgentSubcommandsKind(row.kind))
		throw new Error(runtimeText("未知的代理命令操作", "Unknown agent command operation"));
	if (row.kind === "agent.view.focus") {
		if (row.agentId !== null) agentId(row.agentId);
		return;
	}
	agentId(row.agentId);
	if (!Number.isSafeInteger(row.expectedGeneration) || (row.expectedGeneration as number) < 1) {
		throw new Error(runtimeText("代理运行代次无效", "Invalid agent generation"));
	}
	if (row.kind === "agent.stop") return;
	if (typeof row.command !== "string" || !/^\/?[a-z][a-z0-9-]*$/u.test(row.command))
		throw new Error(runtimeText("代理命令名称无效", "Invalid agent command name"));
	if (
		row.args !== undefined &&
		(typeof row.args !== "string" || row.args.length > 64 * 1024 || row.args.includes("\0"))
	) {
		throw new Error(runtimeText("代理命令参数无效", "Invalid agent command arguments"));
	}
}
