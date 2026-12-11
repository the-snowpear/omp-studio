import { test, expect } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { AgentStorage } from "../src/session/agent-storage";
import { Settings } from "../src/config/settings";
import type { Extension } from "../src/extensibility/inventory/types";
import type { AgentSession } from "../src/session/agent-session";
import { StudioExtensionLayers } from "../src/studio/services/extension-layers-service";

test("a project can re-enable a globally disabled extension without changing its siblings or global config", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-extension-layers-"));
	const agentDir = path.join(root, "agent");
	const cwd = path.join(root, "project");
	const projectDir = path.join(cwd, ".omp");
	await fs.mkdir(agentDir, { recursive: true });
	await fs.mkdir(projectDir, { recursive: true });
	const id = "skill:demo";
	const globalConfig = "disabledExtensions: [skill:demo, skill:other]\n";
	const projectFile = path.join(projectDir, "config.yml");
	try {
		await fs.writeFile(path.join(agentDir, "config.yml"), globalConfig);
		await fs.writeFile(projectFile, "# keep project preferences\ndisabledExtensions: [skill:local]\n");
		const settings = await Settings.loadIsolated({ cwd, agentDir });
		const session = { settings, sessionId: "active", sessionManager: { getCwd: () => cwd } } as AgentSession;
		const service = new StudioExtensionLayers(session, async (_cwd, disabled) => [
			{
				id,
				name: "demo",
				displayName: "Demo",
				kind: "skill",
				path: cwd,
				raw: {},
				source: { provider: "native", providerName: "Native", level: "user" },
				state: disabled?.includes(id) ? "disabled" : "active",
			} satisfies Extension,
		]);
		expect((await service.read("project")).items[0]).toMatchObject({
			enabled: false,
			locked: false,
			globalState: "disabled",
		});
		await service.execute({ kind: "extensions.layers.set", id, enabled: true, scope: "project" });
		expect((await service.read("global")).items[0]).toMatchObject({
			enabled: true,
			lockedByLayer: "project",
			lockReason: "enabled-by-project",
		});
		await expect(
			service.execute({ kind: "extensions.layers.set", id, enabled: false, scope: "global" }),
		).rejects.toThrow();
		expect(await fs.readFile(path.join(agentDir, "config.yml"), "utf8")).toBe(globalConfig);
		const written = await fs.readFile(projectFile, "utf8");
		expect(written).toContain("# keep project preferences");
		expect(Bun.YAML.parse(written)).toEqual({ disabledExtensions: ["skill:local"], enabledExtensions: [id] });
		await service.execute({ kind: "extensions.layers.set", id, enabled: false, scope: "project" });
		expect((await service.read("project")).items[0]?.enabled).toBe(false);
	} finally {
		AgentStorage.close();
		await fs.rm(root, { recursive: true, force: true, maxRetries: 4 });
	}
});
