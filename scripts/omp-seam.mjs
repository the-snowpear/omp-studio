// Seam layer definition for the OMP vendor fork.
//
// Studio's changes to the pinned upstream tree split into two layers:
//
//   overlay   omp-patch/overlay/**  — files that do not exist upstream at all
//             (`packages/coding-agent/src/studio/**` and the `studio-*` tests).
//             These are plain tracked sources in this repository; they are
//             copied into the vendor tree, never expressed as a patch.
//
//   seam      omp-patch/patches/*.patch — the only edits that touch files
//             upstream owns. Grouped by upstream subsystem so an upstream bump
//             maps to a small, predictable set of patches to refresh.
//
// SEAM_GROUPS is the authoritative mapping. `npm run omp:patches:regen`
// regenerates each patch from the vendor working tree using these path lists,
// and the group order defines the apply order recorded in series.json.
//
// Adding a seam file means adding it to the right group here, then rerunning
// the regen script — never hand-editing a .patch.

export const OVERLAY_DIRECTORY = "omp-patch/overlay";
export const PATCHES_SUBDIRECTORY = "omp-patch/patches";

/**
 * Overlay file whose `PATCHSET_VERSION` the Runtime reports in its Studio
 * Hello. It must equal `series.json` `patchsetVersion`: packaging probes the
 * built binary and refuses to sign an artifact whose reported identity
 * disagrees with the series, so a stale constant otherwise fails only after a
 * full native build.
 */
export const PATCHSET_VERSION_FILE = "packages/coding-agent/src/studio/bridge-server.ts";
export const UPSTREAM_COMMIT_FILES = [
	PATCHSET_VERSION_FILE,
	"packages/coding-agent/src/studio/services/command-manifest-service.ts",
];

export function readUpstreamCommitConstant(source) {
	const match = /^const UPSTREAM_COMMIT = "([a-f0-9]{40})";/mu.exec(source);
	if (!match) throw new Error("Runtime source does not declare a valid UPSTREAM_COMMIT");
	return match[1];
}

/** Upstream paths intentionally left unpatched even when the vendor tree changes them. */
export const SEAM_EXCLUDED = Object.freeze([
	// Fork-local changelog prose conflicts on every upstream release and carries
	// no runtime behaviour. Studio's history lives in this repository instead.
	"packages/coding-agent/CHANGELOG.md",
]);

export const SEAM_GROUPS = Object.freeze([
	{
		file: "0001-studio-cli-entry.patch",
		title: "Studio host CLI entry, flags, and process classification",
		paths: [
			"packages/coding-agent/src/cli.ts",
			"packages/coding-agent/src/daemon/client.ts",
			"packages/coding-agent/src/cli/args.ts",
			"packages/coding-agent/src/cli/flag-tables.ts",
			// `OMP_STATS_NO_OPEN`: Studio frames the dashboard, so no external browser.
			"packages/coding-agent/src/cli/stats-cli.ts",
			"packages/coding-agent/test/stats-cli.test.ts",
			"packages/coding-agent/src/commands/launch-help.ts",
			"packages/coding-agent/src/config/settings.ts",
			"packages/coding-agent/src/config/registry.ts",
			"packages/coding-agent/test/config/settings-registry.test.ts",
			"packages/coding-agent/src/config/models-config-schema-bundle.ts",
			"packages/coding-agent/src/thread/services/settings.ts",
			"packages/coding-agent/src/main.ts",
			"packages/coding-agent/test/main-host-classification.test.ts",
		],
	},
	{
		file: "0002-studio-session-runtime.patch",
		title: "Session runtime hooks: origin, prewalk, model control, retry abort",
		paths: [
			"packages/coding-agent/src/plan-mode/approved-plan.ts",
			"packages/coding-agent/src/session/context-usage.ts",
			"packages/coding-agent/src/session/prompt-cache-status.ts",
			"packages/coding-agent/src/registry/agent-registry.ts",
			"packages/coding-agent/src/irc/mesh.ts",
			"packages/coding-agent/src/irc/mesh-link.ts",
			"packages/coding-agent/src/registry/persisted-scan.ts",
			"packages/coding-agent/src/session/agent-session-types.ts",
			"packages/coding-agent/src/session/agent-session-events.ts",
			"packages/coding-agent/src/session/loop-end-wire.ts",
			"packages/coding-agent/src/session/agent-session-handle.ts",
			"packages/coding-agent/src/session/request-trace.ts",
			"packages/coding-agent/src/session/session-advisors.ts",
			"packages/coding-agent/src/debug/raw-sse-buffer.ts",
			"packages/coding-agent/src/perf/report.ts",
			"packages/coding-agent/src/perf/aggregate.ts",
			"packages/coding-agent/src/slash-commands/subagent-commands.ts",
			"packages/agent/src/agent.ts",
			"packages/agent/src/compaction/openai.ts",
			"packages/agent/src/agent-loop.ts",
			"packages/agent/src/types.ts",
			"packages/coding-agent/src/thread/session-publisher.ts",
			"packages/coding-agent/src/thread/session-mirror.ts",
			"packages/coding-agent/src/thread/remote-agent-session.ts",
			"packages/coding-agent/src/thread/services/index.ts",
			"packages/coding-agent/src/session/agent-session.ts",
			"packages/coding-agent/src/session/transcript/tool-execution.ts",
			"packages/coding-agent/src/session/exit-diagnostics.ts",
			"packages/coding-agent/src/secrets/session-secrets.ts",
			"packages/coding-agent/src/live/controller.ts",
			"packages/coding-agent/src/live/transport.ts",
			"packages/coding-agent/src/live/voice-transport.ts",
			"packages/coding-agent/src/session/model-controls.ts",
			"packages/coding-agent/src/session/model-compaction-threshold.ts",
			"packages/coding-agent/src/session/queued-messages.ts",
			"packages/coding-agent/src/session/session-maintenance.ts",
			"packages/coding-agent/src/session/project-move.ts",
			"packages/coding-agent/src/session/session-move-notice.ts",
			"packages/coding-agent/src/session/foreign-session-import.ts",
			"packages/coding-agent/src/session/agy-session-store.ts",
			"packages/coding-agent/src/autocomplete/mentions/engine.ts",
			"packages/coding-agent/src/autocomplete/mentions/sources/integrations.ts",
			"packages/coding-agent/test/project-move.test.ts",
			"packages/coding-agent/src/session/context-usage-runtime.ts",
			"packages/coding-agent/src/session/context-view.ts",
			"packages/coding-agent/src/session/context-view-model.ts",
			"packages/coding-agent/src/session/prewalk.ts",
			"packages/coding-agent/src/session/session-entries.ts",
			"packages/coding-agent/src/utils/file-mentions.ts",
			"packages/coding-agent/src/autocomplete/mentions/sources/files.ts",
			"packages/ai/src/providers/anthropic.ts",
			"packages/ai/test/anthropic-fable-request-shaping.test.ts",
			"packages/ai/test/anthropic-server-compaction.test.ts",
			"packages/ai/src/providers/openai-responses.ts",
			"packages/coding-agent/src/session/session-manager.ts",
			"packages/coding-agent/src/session/session-worktree.ts",
			"packages/coding-agent/src/session/session-db-purge.ts",
			"packages/coding-agent/src/session/history-storage.ts",
			"packages/coding-agent/src/session/session-transfer.ts",
			"packages/coding-agent/src/archive/archive.ts",
			"packages/coding-agent/src/cli/gc-cli.ts",
			"packages/coding-agent/src/cli/usage-cli.ts",
			"packages/coding-agent/src/predict/client.ts",
			"packages/coding-agent/src/predict/protocol.ts",
			"packages/coding-agent/src/daemon/modules/predict.ts",
			"packages/coding-agent/src/predict/foreign-history.ts",
			"packages/coding-agent/src/session/turn-recovery.ts",
			"packages/coding-agent/src/session/text-tool-call-consent.ts",
			"packages/coding-agent/test/agent-session-empty-stop-guard.test.ts",
			"packages/coding-agent/test/task/parked-subagent-shell-release.test.ts",
			"packages/coding-agent/test/acp-lazy-startup.test.ts",
			"packages/coding-agent/test/archive-prelude.test.ts",
			"packages/coding-agent/test/session/recap-journal-storage.test.ts",
			"packages/coding-agent/test/main-cross-project-resume.test.ts",
			"packages/coding-agent/test/helpers/sdk-lean-session.ts",
			"packages/coding-agent/test/helpers/agent-session-9.ts",
			"packages/coding-agent/src/task/executor.ts",
			"packages/coding-agent/test/task/executor-steps.test.ts",
			"packages/coding-agent/src/task/task-details.ts",
			"packages/coding-agent/src/ratchet/prelude-definition.ts",
			"packages/coding-agent/src/if-bench/runner.ts",
			"packages/coding-agent/src/wm-bench/runner.ts",
			"packages/coding-agent/src/size-bench/runner.ts",
			"packages/coding-agent/src/config/model-registry.ts",
			"packages/ai/src/utils/proxy.ts",
			"packages/ai/src/utils/transport-fetch.ts",
			"packages/ai/src/auth-broker/discover.ts",
			"packages/ai/src/auth-broker/hybrid-store.ts",
			"packages/ai/src/auth/pool.ts",
			"packages/ai/src/auth/sqlite-credential-store.ts",
			"packages/ai/src/auth/store.ts",
			"packages/ai/src/auth/types.ts",
			"packages/ai/src/registry/engine/device-code.ts",
			"packages/ai/src/registry/oauth/github-copilot.ts",
			"packages/ai/src/registry/oauth/kilo.ts",
			"packages/ai/src/registry/oauth/kiro.ts",
			"packages/ai/src/registry/oauth/openai-codex.ts",
			"packages/ai/src/registry/oauth/types.ts",
			"packages/ai/test/github-copilot-login.test.ts",
			"packages/ai/test/kilo-login.test.ts",
			"packages/ai/test/kiro-auth.test.ts",
			"packages/ai/test/registry/oauth/muse-code.test.ts",
			"packages/ai/test/registry/oauth/openai-codex.test.ts",
			"packages/ai/test/registry/oauth/xai-oauth.test.ts",
			"packages/ai/src/types.ts",
			"packages/ai/src/utils/http-inspector.ts",
			"packages/ai/src/providers/google-interactions.ts",
			"packages/coding-agent/test/gc-cli.test.ts",
			"packages/coding-agent/src/task/worktree.ts",
			"packages/coding-agent/src/task/isolation-runner.ts",
		],
	},
	{
		file: "0003-studio-modes-and-pause.patch",
		title: "Interactive mode, pause screen, mode slash commands, job manager",
		paths: [
			"packages/coding-agent/test/rpc-queued-message.test.ts",
			"packages/coding-agent/test/fixtures/queued-message-rpc-agent.ts",
			"packages/coding-agent/src/async/job-manager.ts",
			"packages/coding-agent/src/job-widgets/registry.ts",
			"packages/coding-agent/src/job-widgets/types.ts",
			"packages/coding-agent/src/thread/services/async-jobs.ts",
			"packages/coding-agent/src/thread/services/async-jobs-protocol.ts",
			"packages/coding-agent/test/fixtures/runtime-service-worker.ts",
			"packages/coding-agent/test/thread/runtime-service.test.ts",
			"packages/coding-agent/src/thread/services/async-jobs-remote.ts",
			"packages/coding-agent/src/modes/view-model/overlays/pause-screen.ts",
			"packages/coding-agent/src/modes/view-model/status-line/host.ts",
			"packages/coding-agent/src/ui/overlays/panels/pause-screen.tsx",
			"packages/coding-agent/src/ui/transcript/figures/svg.ts",
			"packages/coding-agent/src/modes/controllers/composer-prediction-controller.ts",
			"packages/coding-agent/src/modes/controllers/command-controller.ts",
			"packages/coding-agent/src/modes/controllers/tan-command-controller.ts",
			"packages/coding-agent/src/modes/settings.ts",
			"packages/coding-agent/src/modes/interactive-mode.ts",
			"packages/coding-agent/src/modes/rpc/rpc-mode.ts",
			"packages/coding-agent/src/modes/types.ts",
			"packages/coding-agent/src/slash-commands/builtin-modes.ts",
			"packages/coding-agent/src/slash-commands/builtin-control.ts",
			"packages/coding-agent/src/slash-commands/builtin-commit.ts",
			"packages/coding-agent/src/commit/selective/draft.ts",
			"packages/coding-agent/src/commit/selective/journal.ts",
			"packages/coding-agent/src/commit/selective/apply.ts",
			"packages/coding-agent/src/commit/selective/prelude-definition.ts",
			"packages/coding-agent/test/commit-selective-flow.test.ts",
			"packages/coding-agent/test/helpers/tcodingagen19.ts",
			"packages/coding-agent/test/interactive-mode-loop.test.ts",
			"packages/coding-agent/test/modes/components/pause-screen.test.ts",
			"packages/coding-agent/test/modes/foreign-config-migration.test.ts",
		],
	},
	{
		file: "0004-studio-extensibility.patch",
		title: "Extension UI transport, SDK surface, and tool context plumbing",
		paths: [
			".omp/tests/tui.test.ts",
			"packages/ai/test/auth-storage-quarantine-salvage.test.ts",
			"packages/natives/test/commit-git-config-global.test.ts",
			"packages/natives/test/loader-candidates.test.ts",
			"packages/coding-agent/test/mcp-connection-status-events.test.ts",
			"packages/coding-agent/test/mcp-manager-initial-connection-cleanup.test.ts",
			"packages/coding-agent/test/tools/browser-schema.test.ts",
			"packages/coding-agent/test/eval/completion-bridge.test.ts",
			"packages/coding-agent/src/eval/js/process-entry.ts",
			"packages/coding-agent/src/subprocess/worker-client.ts",
			"packages/utils/test/migrate-prompt.test.ts",
			"packages/stats/src/rollup.ts",
			"packages/stats/src/db.ts",
			"packages/stats/src/frustration.ts",
			"packages/coding-agent/src/ida/worker.py",
			"packages/coding-agent/src/ghidra/worker.py",
			"packages/coding-agent/src/binja/worker.py",
			"packages/coding-agent/src/disasm/backend.ts",
			"packages/coding-agent/src/disasm/supervisor.ts",
			"packages/coding-agent/src/disasm/protocol.ts",
			"packages/stats/test/helpers/temp-agent.ts",
			"packages/coding-agent/src/downloads/activity.ts",
			"packages/coding-agent/test/downloads/activity.test.ts",
			"packages/coding-agent/src/extensibility/skill-descriptions.ts",
			"packages/coding-agent/test/skill-descriptions-xdg.test.ts",
			"packages/coding-agent/src/extensibility/extensions/types.ts",
			"packages/coding-agent/src/extensibility/extensions/runner.ts",
			"packages/coding-agent/src/extensibility/extensions/agent-run.ts",
			"packages/coding-agent/src/extensibility/extensions/async-jobs.ts",
			"packages/coding-agent/src/extensibility/extensions/wrapper.ts",
			"packages/coding-agent/src/sdk.ts",
			"packages/ai/src/providers/antigravity-cli/host.ts",
			"packages/ai/src/providers/transform-messages.ts",
			"packages/coding-agent/src/secrets/detect.ts",
			"packages/coding-agent/src/secrets/id.ts",
			"packages/coding-agent/src/secrets/patterns.ts",
			"packages/ai/src/providers/antigravity-cli/binary.ts",
			"packages/coding-agent/src/system-prompt.ts",
			"packages/coding-agent/test/system-prompt-template.test.ts",
			"packages/coding-agent/src/session/session-tools.ts",
			"packages/coding-agent/src/launch/services.ts",
			"packages/coding-agent/src/daemon/protocol.ts",
			"packages/coding-agent/src/daemon/daemon-types.ts",
			"packages/coding-agent/src/daemon/server.ts",
			"packages/coding-agent/src/daemon/units.ts",
			"packages/coding-agent/src/tools/bash.ts",
			"packages/coding-agent/test/bash-failure-result.test.ts",
			"packages/coding-agent/test/fixtures/bash-autobg-exit-probe.ts",
			"packages/coding-agent/src/tools/bash-interactive.ts",
			"packages/coding-agent/src/tools/bash-pty-selection.ts",
			"packages/coding-agent/src/tools/browser/relay/chrome/secure-store.ts",
			"packages/coding-agent/src/tools/browser/relay/installs.ts",
			"packages/coding-agent/src/tools/browser/relay/native-host-manifest.ts",
			"packages/coding-agent/test/tools/browser-relay-chrome-prefs.test.ts",
			"packages/coding-agent/src/prompts/tools/bash.md",
			"packages/coding-agent/src/eval/judgment-batch-bridge.ts",
			"packages/coding-agent/src/cli/bench-cli.ts",
			"packages/coding-agent/src/cli/bench-runtime.ts",
			"packages/coding-agent/src/tools/image-gen.ts",
			"packages/coding-agent/src/stt/stt-controller.ts",
			"packages/coding-agent/src/stt/submit-trigger.ts",
			"packages/coding-agent/src/stt/models.ts",
			"packages/coding-agent/test/stt-submit-trigger.test.ts",
			"packages/coding-agent/test/stt-preflight.test.ts",
			"packages/coding-agent/test/stt-cloud.test.ts",
			"packages/coding-agent/src/skillshare/client.ts",
			"packages/coding-agent/src/tools/context.ts",
			"packages/coding-agent/src/stt/downloader.ts",
			"packages/coding-agent/src/internal-urls/cfg-protocol.ts",
			"packages/coding-agent/src/edit/index.ts",
			"packages/coding-agent/test/edit-tool-details.test.ts",
			"packages/coding-agent/src/tools/ask.ts",
			"packages/coding-agent/src/tools/html-form/parse.ts",
			"packages/coding-agent/src/tools/html-form/data.ts",
			"packages/coding-agent/src/tools/browser/actions.ts",
			"packages/coding-agent/src/tools/browser/select-kind.ts",
			"packages/coding-agent/src/tools/browser/tab-supervisor.ts",
			"packages/coding-agent/src/tools/browser/registry.ts",
			"packages/coding-agent/src/tools/browser/tab-protocol.ts",
			"packages/coding-agent/src/tools/browser/tab-worker.ts",
			"packages/coding-agent/src/tools/browser/native-windows.ts",
			"packages/coding-agent/src/tools/browser/webkit/host.ts",
			"packages/coding-agent/src/tools/browser/tern/wire.ts",
			"packages/coding-agent/src/tools/browser/tern/tern-tab.ts",
			"packages/coding-agent/src/tools/browser/relay/kind.ts",
			"packages/coding-agent/src/tools/browser/relay/protocol.ts",
			"packages/coding-agent/src/tools/browser/relay/server.ts",
			"packages/coding-agent/test/tools/browser-relay-server.test.ts",
			"packages/coding-agent/src/tools/browser/relay/bridge.ts",
			"packages/coding-agent/src/tools/browser/relay/chrome/install.ts",
			"packages/coding-agent/src/tools/registry.ts",
			"packages/coding-agent/test/tools/gh.test.ts",
			"packages/coding-agent/src/tools/eval.ts",
			"packages/coding-agent/src/tools/details/eval.ts",
			"packages/coding-agent/src/eval/backend.ts",
			"packages/coding-agent/src/eval/preludes.ts",
			"packages/coding-agent/src/mcp/eval-namespaces.ts",
			"packages/coding-agent/src/eval/executor-base.ts",
			"packages/coding-agent/src/eval/js/index.ts",
			"packages/coding-agent/src/eval/js/executor.ts",
			"packages/coding-agent/src/eval/js/context-manager.ts",
			"packages/coding-agent/test/eval/kernel-restart-notice.test.ts",
			"packages/coding-agent/src/eval/js/tool-bridge.ts",
			"packages/coding-agent/src/eval/py/index.ts",
			"packages/coding-agent/src/eval/py/executor.ts",
			"packages/coding-agent/src/eval/py/tool-bridge.ts",
			"packages/coding-agent/src/tools/computer.ts",
			"packages/coding-agent/src/tools/computer/owner-state.ts",
			"packages/coding-agent/src/tools/computer/protocol.ts",
			"packages/coding-agent/src/tools/computer/supervisor.ts",
			"packages/coding-agent/src/tools/computer/worker.ts",
			"crates/natives/src/desktop/mod.rs",
			"crates/natives/src/desktop/observation.rs",
			"crates/natives/src/desktop/system_audio.rs",
			"crates/natives/src/desktop/types.rs",
			"crates/natives/src/desktop/ax.rs",
			"crates/natives/src/desktop/frame.rs",
			"packages/natives/native/index.d.ts",
			"crates/vcs/src/git/mutate.rs",
			"crates/vcs/src/types.rs",
			"crates/natives/src/vcs.rs",
			"bazel/toolchains/darwin/sdk.bzl",
			"packages/coding-agent/test/extensions-runner.test.ts",
		],
	},
]);

export function seamPatchNames() {
	return SEAM_GROUPS.map(group => group.file);
}

export function seamPathOwner(filePath) {
	return SEAM_GROUPS.find(group => group.paths.includes(filePath));
}

const PATCHSET_VERSION_PATTERN = /^const PATCHSET_VERSION = "([^"]+)";$/mu;

/**
 * Placeholder substituted for the version literal when hashing the overlay.
 *
 * The literal is derived *from* the overlay digest, so hashing it verbatim
 * would be circular: writing the newly derived version back into the file
 * would change the digest and demand another bump, forever. Provenance does
 * not lose the version — the artifact manifest records `runtimeVersion`, and
 * packaging probes the built binary to confirm it reports exactly that.
 */
const PATCHSET_VERSION_PLACEHOLDER = 'const PATCHSET_VERSION = "<derived-from-series>";';

/** The `PATCHSET_VERSION` literal declared in an overlay `bridge-server.ts`. */
export function readPatchsetVersionConstant(source) {
	const match = PATCHSET_VERSION_PATTERN.exec(source);
	if (match === null) {
		throw new Error(`${PATCHSET_VERSION_FILE} does not declare a PATCHSET_VERSION constant`);
	}
	return match[1];
}

/** Same source with the version literal replaced; unchanged when already equal. */
export function withPatchsetVersionConstant(source, patchsetVersion) {
	readPatchsetVersionConstant(source);
	return source.replace(PATCHSET_VERSION_PATTERN, `const PATCHSET_VERSION = "${patchsetVersion}";`);
}

/** Version-independent view of an overlay file, for digesting. */
export function digestibleOverlaySource(overlayRelativePath, source) {
	if (overlayRelativePath !== PATCHSET_VERSION_FILE) return source;
	return source.replace(PATCHSET_VERSION_PATTERN, PATCHSET_VERSION_PLACEHOLDER);
}
