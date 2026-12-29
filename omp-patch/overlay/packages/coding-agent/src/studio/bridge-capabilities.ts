import * as crypto from "node:crypto";
import { COMPUTER_WORKSPACE_QUERY_KINDS } from "./computer-workspace-protocol";
import { CONTEXT_VIEW_KINDS } from "./context-view-protocol";
import { MODEL_SERVICES_COMMAND_KINDS } from "./model-services-protocol";
import { UPGRADE_OPERATION_KINDS } from "./runtime-upgrade-protocol";
import { RUNTIME_VIEW_KINDS } from "./generated/contracts/runtime-views";
import { WORKBENCH_OPERATION_KINDS } from "./workbench-protocol";

export function capabilityVersion(id: string): number {
	if (id === "live.audio.prepare") return 2;
	if (id === "turn.submit") return 4;
	// A working question can override the session's default steering target once.
	if (id === "btw.aside") return 2;
	return id === "runtime.views.workbenchRead" || id === "composer.image.stage" || id.startsWith("dictation.") ? 2 : 1;
}

export const STUDIO_IMPLEMENTED_CAPABILITIES = [
	"timeTravel.capture",
	"bridge.replyParts",
	"session.rewind.fineGrained",
	"session.handoff.local",
	...COMPUTER_WORKSPACE_QUERY_KINDS,
	...CONTEXT_VIEW_KINDS,
	...RUNTIME_VIEW_KINDS,
	...MODEL_SERVICES_COMMAND_KINDS,
	"settings.approval",
	"composer.predictions",
	"composer.audio",
	...WORKBENCH_OPERATION_KINDS.filter(kind => kind !== "live.audio.start"),
	...UPGRADE_OPERATION_KINDS,
	"session.import.agy",
	"runtime.pause",
	"runtime.resume",
	"runtime.snapshot",
	"session.owner.update",
	"runtime.settings.get",
	"runtime.settings.set",
	"runtime.shutdown",
	"live.start",
	"live.stop",
	"queue.enqueue",
	"session.clearContext",
	"session.drop",
	"turn.retry",
	"core.continue",
	"session.execute",
	"turn.submit",
	"core.prompt",
	"core.steer",
	"core.followUp",
	"core.abort",
	"loop.enable",
	"loop.pause",
	"loop.disable",
	"session.fast.set",
	"session.prewalk.arm",
	"session.prewalk.disarm",
	"session.prewalk.restart",
	"mode.plan.enter",
	"mode.plan.exit",
	"mode.plan.review.open",
	"mode.plan.review.saveAndQuit",
	"mode.plan.review.respond",
	"mode.precise.enter",
	"mode.vibe.enter",
	"mode.precise.exit",
	"mode.vibe.exit",
	"goal.create",
	"goal.replace",
	"goal.show",
	"goal.setBudget",
	"goal.pause",
	"goal.resume",
	"goal.drop",
	"goal.guided.start",
	"btw.ask",
	"btw.aside",
	"btw.abort",
	"btw.branch",
	"tan.start",
	"tan.live",
	"omfg.generate",
	"omfg.amend",
	"omfg.commit",
	"agent.list",
	"agent.get",
	"agent.spawn",
	"agent.send",
	"agent.kill",
	"agent.revive",
	"agent.release",
	"agent.transcript.read",
	"agent.conversation.read",
	"agent.subscribe",
	"job.list",
	"job.get",
	"job.cancel",
	"job.subscribe",
	"session.tree.get",
	"session.tree.navigate",
	"session.fork",
	"session.fork.nonDestructive",
	"session.rewind",
	"session.rewind.execute",
	"session.rewind.undo",
	"session.handoff",
	"session.model.set",
	"session.thinking.set",
	"session.taskModel.set",
	"session.history",
	"session.transcript.read",
	"session.transcript.readBlock",
	"operator.manifest.get",
	"operator.invoke",
	"permissions.mode.set",
	"interaction.respond",
	"tui.transfer",
	"remoteUi.standard",
	"remoteUi.leaseGeneration",
	"studio.locale",
	"studio.modelGateway",
	"studio.forkGrants",
	"tui.manualCompatibility",
] as const;

/** Shared by the hello manifest and packaging's static expected identity. */
export const STUDIO_LIMITED_CAPABILITIES: Readonly<Record<string, { limitations: readonly string[] }>> = {
	"diagnostics.debug.capture": {
		limitations: ["Requires the private artifact channel. CPU profiling depends on the Runtime inspector."],
	},
	"live.start": {
		limitations: ["Requires a frontend-owned authenticated audio device and media sideband"],
	},
	"live.stop": {
		limitations: ["Live start is unavailable until a frontend media sideband is attached"],
	},
	"loop.enable": {
		limitations: ["Token limits are unsupported; use turns or minutes"],
	},
};

export function stableImplementedManifestHash(kind: "capabilities" | "commands"): string {
	const content =
		kind === "capabilities"
			? STUDIO_IMPLEMENTED_CAPABILITIES.map(id => ({
					id,
					version: capabilityVersion(id),
					grade: STUDIO_LIMITED_CAPABILITIES[id] === undefined ? "stable" : "limited",
					limitations: STUDIO_LIMITED_CAPABILITIES[id]?.limitations ?? [],
				}))
			: STUDIO_IMPLEMENTED_CAPABILITIES;
	return `sha256:${crypto
		.createHash("sha256")
		.update(`${kind}:${JSON.stringify(content)}`)
		.digest("hex")}`;
}
