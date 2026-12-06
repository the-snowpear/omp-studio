import { sanitizeText } from "@oh-my-pi/pi-utils";
import {
	deleteManagedSkill,
	listManagedSkills,
	MANAGED_SKILLS_PROVIDER_ID,
	type ManagedSkillProvenance,
} from "../../autolearn/managed-skills";
import type { AgentSession } from "../../session/agent-session";
import type {
	ManagedSkillRecord,
	ManagedSkillProvenanceView,
	ManagedSkillsOperation,
} from "../managed-skills-protocol";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

/** No native project/session registry is an authorization authority for Studio navigation. */
function publicProvenance(provenance: ManagedSkillProvenance): ManagedSkillProvenanceView {
	return {
		generator: provenance.generator,
		...(provenance.created && Number.isFinite(Date.parse(provenance.created))
			? { created: new Date(provenance.created).toISOString() }
			: {}),
		updated: Number.isFinite(Date.parse(provenance.updated)) ? new Date(provenance.updated).toISOString() : "",
		projectCount: new Set(provenance.projects).size,
		sessionCount: new Set(provenance.sessions).size,
		sessions: [], // Host enriches from its authorized registry/history, never raw native IDs/paths.
	};
}
export interface ManagedSkillsServiceDeps {
	list?: typeof listManagedSkills;
	delete?: typeof deleteManagedSkill;
}
/** Native managed store operations. Forget removes the file and refreshes live skills/prompt metadata. */
export class StudioManagedSkillsService {
	readonly #list: typeof listManagedSkills;
	readonly #delete: typeof deleteManagedSkill;
	constructor(
		readonly session: AgentSession,
		deps: ManagedSkillsServiceDeps = {},
	) {
		this.#list = deps.list ?? listManagedSkills;
		this.#delete = deps.delete ?? deleteManagedSkill;
	}
	async list(): Promise<{ skills: ManagedSkillRecord[] }> {
		const skills = await this.#list(); // Native listing calls readManagedSkillProvenance on raw frontmatter.
		return {
			skills: skills.map(skill => ({
				name: skill.name,
				description: sanitizeText(skill.description).slice(0, 2000),
				providerId: MANAGED_SKILLS_PROVIDER_ID,
				...(skill.provenance ? { provenance: publicProvenance(skill.provenance) } : {}),
			})),
		};
	}
	async execute(operation: ManagedSkillsOperation): Promise<unknown> {
		if (operation.sessionId !== this.session.sessionId)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("当前会话已更换，请重新加载已学习技能", "The active session changed; reload learned skills"),
			);
		if (operation.kind === "skills.managed.delete") {
			await this.#delete(operation.name);
			await this.session.refreshSkillsAndCommands();
			return { name: operation.name, deleted: true };
		}
		const result = await this.list();
		if (operation.kind === "skills.managed.list") return result;
		const skill = result.skills.find(row => row.name === operation.name);
		if (!skill)
			throw new SessionControlError("INVALID_ARGUMENT", runtimeText("未找到托管技能", "Managed skill not found"));
		return { name: skill.name, ...(skill.provenance ? { provenance: skill.provenance } : {}) };
	}
}
