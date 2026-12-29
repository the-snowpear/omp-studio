import { expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import type { ModelDoses } from "@oh-my-pi/pi-ai";
import { CONFIG_DIR_NAME } from "@oh-my-pi/pi-utils";
import "../src/discovery/builtin";
import type { AgentSession } from "../src/session/agent-session";
import { loadModelInstructions, resolveModelInstructions } from "../src/session/model-instructions";
import { executeModelDoses } from "../src/studio/services/model-doses-service";
import { executeModelInstructions } from "../src/studio/services/model-instructions-service";

const sessionId = "studio-test";

test("session doses expand native presets, suspend across model changes and can be cleared even on unsupported models", async () => {
	const model = {
		provider: "stencil",
		id: "meta/muse-glimmer-1.5",
		supportsDoses: true,
		compat: { dosePresets: { cheese: "L43N1087+1", bard: "L21N10730-1" } },
	};
	let saved: ModelDoses | undefined;
	const resume = (current: object) =>
		({
			sessionId,
			model: current,
			get doses() {
				return saved;
			},
			async setDoses(doses?: ModelDoses) {
				saved = doses;
			},
		}) as unknown as AgentSession;
	const get = { kind: "models.doses.get", sessionId } as const;
	const set = { kind: "models.doses.set", sessionId, selector: `stencil/${model.id}` } as const;
	const session = resume(model);
	expect((await executeModelDoses(session, get)).presets).toEqual(model.compat.dosePresets);
	await executeModelDoses(session, { ...set, recipe: "Cheese*0.5 L1 N2 -3, bard*-2" });
	expect((await executeModelDoses(resume(model), get)).saved).toEqual({
		active: true,
		modelId: model.id,
		recipe: "L43N1087+0.5 L1N2-3 L21N10730+2",
	});
	const other = resume({ provider: "other", id: "model" });
	expect((await executeModelDoses(other, get)).saved?.active).toBe(false);
	await expect(executeModelDoses(other, { ...set, recipe: "cheese" })).rejects.toMatchObject({
		code: "COMMAND_BLOCKED",
	});
	await expect(executeModelDoses(other, { ...set, selector: "other/model", recipe: "L1N2+3" })).rejects.toMatchObject({
		code: "CAPABILITY_UNAVAILABLE",
	});
	await executeModelDoses(other, { ...set, selector: "other/model", recipe: null });
	expect((await executeModelDoses(session, get)).saved).toBeUndefined();
});

test("native Markdown discovery honors project shadowing, slashful model ids, exclusions and guarded edits", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "studio-instructions-"));
	const cwd = path.join(root, "project"),
		agentDir = path.join(root, "agent");
	const model = { provider: "openrouter", id: "openai/gpt-4o" };
	let folds = 0;
	const session = {
		sessionId,
		model,
		retryFallbackPrimary: () => undefined,
		sessionManager: { getCwd: () => cwd },
		settings: { getAgentDir: () => agentDir },
		async forceHeadFold() {
			folds++;
		},
	} as unknown as AgentSession;
	const list = { sessionId, kind: "models.instructions.list" } as const;
	const write = { sessionId, kind: "models.instructions.write", name: "style.md", version: null } as const;
	const content = '---\nmodels: "openrouter/*"\nat: append\n---\nAnswer concisely.';
	try {
		await fs.mkdir(cwd);
		await loadModelInstructions(cwd, agentDir);
		const user = await executeModelInstructions(session, { ...write, scope: "user", content });
		expect(resolveModelInstructions(await loadModelInstructions(cwd, agentDir), model)).toEqual([
			{ at: "append", text: "Answer concisely." },
		]);
		const excluded = content.replace("at: append", 'exclude: "openai/*"');
		await executeModelInstructions(session, { ...write, scope: "project", content: excluded });
		expect(await executeModelInstructions(session, list)).toMatchObject({
			files: [
				{ scope: "user", state: "shadowed" },
				{ scope: "project", state: "unmatched" },
			],
		});
		expect(resolveModelInstructions(await loadModelInstructions(cwd, agentDir), model)).toEqual([]);
		const target = path.join(cwd, CONFIG_DIR_NAME, "model-instructions", write.name);
		const read = { sessionId, kind: "models.instructions.read", scope: "project", name: write.name } as const;
		const opened = await executeModelInstructions(session, read);
		if (!("content" in opened) || !("version" in user)) throw new Error("Expected a file and version");
		expect(opened.content).toBe(excluded);
		await expect(
			executeModelInstructions(session, { ...write, scope: "project", version: user.version, content }),
		).rejects.toMatchObject({ code: "COMMAND_BLOCKED" });
		await expect(
			executeModelInstructions(session, {
				...write,
				scope: "project",
				version: opened.version,
				content: "No frontmatter",
			}),
		).rejects.toMatchObject({ code: "INVALID_ARGUMENT" });
		expect(await fs.readFile(target, "utf8")).toBe(excluded);
		await executeModelInstructions(session, { ...write, scope: "project", version: opened.version, content });
		expect(await executeModelInstructions(session, list)).toMatchObject({
			files: [{ state: "shadowed" }, { state: "matched" }],
		});
		expect(folds).toBe(3);
	} finally {
		await fs.rm(root, { recursive: true, force: true });
	}
});
