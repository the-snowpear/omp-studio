import { expect, mock, test } from "bun:test";
import { getAgentDir, setAgentDir } from "@oh-my-pi/pi-utils/dirs";
import { TempDir } from "@oh-my-pi/pi-utils";
import { listManagedSkills, writeManagedSkill } from "../src/autolearn/managed-skills";
import type { AgentSession } from "../src/session/agent-session";
import { StudioManagedSkillsService } from "../src/studio/services/managed-skills-service";

test("lists native learned skills, omits private provenance, and refreshes after explicit deletion", async () => {
	using tmp = TempDir.createSync("@studio-managed-skills-");
	const originalAgentDir = getAgentDir();
	setAgentDir(tmp.join("agent"));
	try {
		const { path } = await writeManagedSkill({
			action: "create",
			name: "review-notes",
			description: "Review change notes",
			body: "Read the changes before writing notes.",
			origin: { generator: "learn", sessionId: "private-session-id", project: tmp.join("private-project") },
		});
		const refreshSkillsAndCommands = mock(async () => {});
		const sessionId = "studio-session";
		const service = new StudioManagedSkillsService({
			sessionId,
			refreshSkillsAndCommands,
		} as unknown as AgentSession);
		const listed = await service.list();
		expect(listed).toMatchObject({
			skills: [
				{
					name: "review-notes",
					providerId: "omp-managed",
					provenance: { generator: "learn", projectCount: 1, sessionCount: 1, sessions: [] },
				},
			],
		});
		expect(JSON.stringify(listed)).not.toContain("private-");
		const name = "review-notes";
		await expect(service.execute({ kind: "skills.managed.provenance", name, sessionId })).resolves.toEqual({
			name,
			provenance: listed.skills[0]?.provenance,
		});
		expect(await Bun.file(path).exists()).toBe(true);
		await expect(service.execute({ kind: "skills.managed.delete", name, sessionId })).resolves.toEqual({
			name,
			deleted: true,
		});
		expect(refreshSkillsAndCommands).toHaveBeenCalledTimes(1);
		expect(await listManagedSkills()).toEqual([]);
		expect(await Bun.file(path).exists()).toBe(false);
	} finally {
		setAgentDir(originalAgentDir);
	}
});
