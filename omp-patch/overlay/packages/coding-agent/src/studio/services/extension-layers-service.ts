import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getProjectAgentDir, isEnoent, isRecord } from "@oh-my-pi/pi-utils";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { YAML } from "bun";
import type { RawSettings } from "../../config/settings";
import { reconcileYamlConfig } from "../../config/yaml-reconcile";
import { type Extension, isShadowedExtension } from "../../extensibility/inventory/types";
import { cfgDisabledExtensionList, cfgDisabledExtensions, cfgEnabledExtensions } from "../../extensibility/settings";
import { loadAllExtensions } from "../../modes/components/extensions/state-manager";
import type { AgentSession } from "../../session/agent-session";
import { writeFileAtomically } from "../../utils/atomic-file";
import type {
	ExtensionLayerEntry,
	ExtensionLayerOperation,
	ExtensionLayersReadResult,
} from "../generated/contracts/extensions-layer";
import { runtimeText } from "../locale";
import { SessionControlError } from "./session-control-service";

type Scope = "global" | "project";

function member(layer: RawSettings, key: string, id: string): boolean {
	const list = layer[key];
	return Array.isArray(list) && list.includes(id);
}
function layerState(layer: RawSettings, id: string): ExtensionLayerEntry["globalState"] {
	if (member(layer, "enabledExtensions", id)) return "enabled";
	return member(layer, "disabledExtensions", id) ? "disabled" : "default";
}

/** Change both lists under the same lock as Settings' project writer. */
export async function setProjectExtension(cwd: string, id: string, enabled: boolean): Promise<void> {
	const config = path.join(getProjectAgentDir(cwd), "config.yml");
	await fs.mkdir(path.dirname(config), { recursive: true });
	const file = await fs.realpath(config).catch(error => {
		if (!isEnoent(error)) throw error;
		return config;
	});
	await withFileLock(file, async () => {
		const source = await fs.readFile(file, "utf8").catch(error => {
			if (!isEnoent(error)) throw error;
			return "";
		});
		const data: unknown = source.trim() ? YAML.parse(source) : {};
		if (!isRecord(data)) throw new Error(runtimeText("项目配置必须是映射。", "Project config must be a mapping."));
		for (const [key, add] of [
			["disabledExtensions", !enabled],
			["enabledExtensions", enabled],
		] as const) {
			const list = data[key];
			if (list != null && !Array.isArray(list))
				throw new Error(runtimeText("扩展配置必须是列表。", "Extension settings must be lists."));
			if (add) data[key] = [...new Set([...(list ?? []), id])];
			else if (Array.isArray(list) && list.includes(id)) {
				const rest = list.filter(other => other !== id);
				if (rest.length) data[key] = rest;
				else delete data[key];
			}
		}
		const next = reconcileYamlConfig(file, source, data);
		if (next !== source) await writeFileAtomically(file, next);
	});
}

export class StudioExtensionLayers {
	constructor(
		readonly session: AgentSession,
		readonly discover = loadAllExtensions,
	) {}

	async read(scope: Scope): Promise<ExtensionLayersReadResult> {
		const { settings, sessionManager } = this.session;
		const disabled = cfgDisabledExtensions.get(settings);
		const extensions = await this.discover(sessionManager.getCwd(), disabled, this.session.effectiveExtensionRoots);
		const global = settings.getGlobalSettings();
		const project = settings.getProjectSettings();
		const overlay = settings.mirrorState().configOverlay;
		const replacement = settings.listReplacedBy(cfgDisabledExtensionList);
		const overridden =
			settings.hasRuntimeOverride(cfgDisabledExtensionList) || settings.hasRuntimeOverride(cfgEnabledExtensions);
		const items: ExtensionLayerEntry[] = [];
		for (const ext of extensions) {
			// MCP servers are controlled by their native mcp.json entry.
			if (ext.kind === "mcp" || isShadowedExtension(ext)) continue;
			const globalState = layerState(global, ext.id);
			const projectState = layerState(project, ext.id);
			let lockedByLayer: ExtensionLayerEntry["lockedByLayer"];
			let lockReason: ExtensionLayerEntry["lockReason"];
			if (overridden || ext.disabledReason === "provider-disabled") lockedByLayer = "policy";
			else if (replacement === "overlay" || layerState(overlay, ext.id) !== "default") lockedByLayer = "overlay";
			else if (scope === "global" && (projectState !== "default" || replacement === "project")) {
				lockedByLayer = "project";
				lockReason = projectState === "disabled" ? "disabled-by-project" : "enabled-by-project";
			} else if (
				scope === "project" &&
				globalState === "enabled" &&
				cfgEnabledExtensions.get(settings).includes(ext.id)
			) {
				lockedByLayer = "global";
				lockReason = "enabled-by-global";
			}
			items.push({
				id: ext.id,
				name: ext.displayName,
				description: ext.description,
				source: extensionSource(ext),
				enabled: ext.state === "active",
				globalState,
				projectState,
				locked: !!lockedByLayer,
				...(lockedByLayer && { lockedByLayer, lockReason: lockReason ?? "policy-locked" }),
			});
		}
		return { items, activeScope: scope, projectAvailable: !!sessionManager.getCwd() };
	}

	async execute(op: ExtensionLayerOperation) {
		if (op.sessionId !== undefined && op.sessionId !== this.session.sessionId) {
			throw new SessionControlError("COMMAND_BLOCKED", runtimeText("会话已切换。", "The active session changed."));
		}
		const scope = op.scope ?? "global";
		const cwd = this.session.sessionManager.getCwd();
		const sessionId = this.session.sessionId;
		const current = await this.read(scope);
		if (cwd !== this.session.sessionManager.getCwd() || sessionId !== this.session.sessionId) {
			throw new SessionControlError("COMMAND_BLOCKED", runtimeText("会话已切换。", "The active session changed."));
		}
		if (op.kind === "extensions.layers.get") return current;
		const entry = current.items.find(item => item.id === op.id);
		if (!entry)
			throw new SessionControlError("INVALID_ARGUMENT", runtimeText("找不到扩展。", "Extension not found."));
		if (entry.locked)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("此扩展受其他配置层控制。", "Another configuration layer controls this extension."),
			);
		const settings = this.session.settings;
		if (scope === "project") {
			await setProjectExtension(cwd, op.id, op.enabled);
			await settings.reloadFromDisk({ includeParents: true });
		} else {
			cfgEnabledExtensions.setMember(settings, op.id, { member: false });
			cfgDisabledExtensionList.setMember(settings, op.id, { member: !op.enabled });
			await settings.flush();
		}
		const updated = (await this.read(scope)).items.find(item => item.id === op.id);
		if (!updated || updated.enabled !== op.enabled)
			throw new SessionControlError(
				"COMMAND_BLOCKED",
				runtimeText("扩展状态已更改，请刷新。", "Extension state changed. Refresh the list."),
			);
		return { entry: updated, scope };
	}
}

function extensionSource(ext: Extension): ExtensionLayerEntry["source"] {
	if (ext.source.provider === "omp-plugins") return "plugin";
	return ext.source.level === "native" ? "builtin" : ext.source.level;
}
