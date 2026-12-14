import { isAgentViewSession, type AgentViewSession } from "../../session/agent-session-handle";
import { AgentRegistry, type AgentRef } from "../../registry/agent-registry";
import type { AgentSession } from "../../session/agent-session";
/** Agent identities proven by the registry's parent chain, including parked descendants. */
function ownedRefs(session: AgentSession): AgentRef[] {
	const registry = AgentRegistry.global();
	const sessionId = session.sessionManager?.getSessionId() ?? session.sessionId;
	const main = registry.list().find(ref => ref.session?.sessionManager.getSessionId() === sessionId);
	if (!main) return [];
	return registry.list().filter(candidate => {
		const seen = new Set<string>();
		let ref = candidate;
		for (;;) {
			if (ref.id === main.id) return true;
			if (seen.has(ref.id)) return false;
			seen.add(ref.id);
			const parent = ref.parentId ? registry.get(ref.parentId) : undefined;
			if (!parent) return false;
			ref = parent;
		}
	});
}
/** This session's own agent and every descendant the registry knows, live or parked. */
export function ownedStudioAgentRefs(session: AgentSession): AgentRef[] {
	return ownedRefs(session);
}
export function ownedStudioSessionAgent(session: AgentSession, sessionId: string): AgentRef | undefined {
	return ownedRefs(session).find(ref => ref.session?.sessionManager.getSessionId() === sessionId);
}
export function ownedStudioAgent(session: AgentSession, agentId: string): AgentRef | undefined {
	return ownedRefs(session).find(ref => ref.id === agentId);
}
/** Live descendants plus the current main session; no foreign session can be controlled. */
export function ownedStudioSessions(session: AgentSession): AgentViewSession[] {
	const sessions = new Map<string, AgentViewSession>([[session.sessionId, session]]);
	for (const ref of ownedRefs(session))
		if (ref.session && isAgentViewSession(ref.session))
			sessions.set(ref.session.sessionManager.getSessionId(), ref.session);
	return [...sessions.values()];
}
