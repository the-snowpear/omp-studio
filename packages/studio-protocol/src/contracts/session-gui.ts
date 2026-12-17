import { AGENT_BTW_KINDS, type AgentBtwOperation, type AgentBtwResultMap } from "./agent-btw.js";
import { type ResourceOperation, type ResourcePage } from "./resources.js";
export type SessionTier = "standard" | "slow" | "priority" | "ultrafast";
export interface SessionTierState {
  selector: string; configured: string; effective: SessionTier;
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
 "resource.read":ResourcePage;
 "session.tier.get": SessionTierState;
 "session.tier.set": SessionTierState;
 "session.skills.list": { skills: RuntimeSkillIdentity[]; warnings: string[] };
}
export const SESSION_GUI_KINDS = ["resource.read",...AGENT_BTW_KINDS, "session.tier.get", "session.tier.set", "session.skills.list"] as const;
export const SESSION_GUI_READ_KINDS = ["resource.read","agent.btw.read", "session.tier.get", "session.skills.list"] as const;
export function isSessionGuiKind(kind: string): kind is SessionGuiOperation["kind"] { return (SESSION_GUI_KINDS as readonly string[]).includes(kind); }
