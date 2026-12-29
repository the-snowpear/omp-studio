/**
 * Composer slash commands. The skill picker is a menu-only shortcut.
 * Catalog covers OMP builtins; execution prefers typed Studio commands,
 * then operator.invoke, then existing UI.
 */

import type { CommandName, ThreadId } from "@omp-studio/client-contract";
import type { CommandSource, OperatorCommandManifest, OperatorCommandManifestEntry, SamplingParameter } from "@omp-studio/studio-protocol";

import { sideQuestionInput, snapshotFromDoc, snapshotIsEmpty } from "./serialize";
import { argumentProblem, parseSlashDraft, slashArguments } from "./slashDraft";
export { parseSlashDraft, type SlashDraft } from "./slashDraft";
import { frecencyScore, readFrecency, sortByFrecency, type FrecencyTable } from "./commandFrecency";
import type { ComposerDoc, ComposerSnapshot } from "./types";

export type SlashGroup = "session" | "mode" | "model" | "context" | "capability" | "workspace" | "collab" | "help";

export type SlashNativeUi =
  | "model-picker"
  | "mode-picker"
  | "mode-toggles"
  | "settings"
  | "model-config"
  | "capabilities-mcp"
  | "capabilities-plugins"
  | "capabilities-slash"
  | "agent-hub"
  | "git-panel"
  | "live-audio"
  | "conversation-copy"
  | "conversation-open"
  | "annotations"
  | "history"
  | "new-chat"
  | "command-palette"
  | "skills-drawer"
  | "session-tree"
  | "user-message-branch"
  | "session-fork"
  | "session-rewind"
  | "context-viewer"
  | "local-files"
  | "scheduled-prompts"
  | "plan-review"
  | "session-move"
  | "local-handoff"
  | "request-debug"
  | "perf-diagnostics";

export type SlashSelect = "run-now" | "complete-args" | "native-ui" | "chip";

export type SlashTyped = {
  readonly name: CommandName;
  readonly fromArgs?: (args: string) => Record<string, unknown>;
};

export type SlashSubcommand = {
  readonly name: string;
  readonly description: string;
  readonly usage?: string;
};

export type StudioSlashCommand = {
  readonly acceptsPrompt?: boolean;
  readonly side?: boolean;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly description: string;
  readonly group: SlashGroup;
  readonly allowArgs: boolean;
  readonly hint?: string;
  readonly subcommands?: readonly SlashSubcommand[];
  readonly availability: "available" | "hidden" | "disabled";
  readonly disabledReason?: string;
  readonly risk: "normal" | "sensitive" | "destructive";
  readonly select: SlashSelect;
  readonly ui?: SlashNativeUi;
  readonly typed?: SlashTyped;
  readonly invokeId?: string;
  /** Runtime manifest source; absent for legacy static entries. */
  readonly source?: CommandSource;
};

export type SlashExecute =
  | { readonly kind: "dose"; readonly recipe: string }
  | { readonly kind: "sampling-status"; readonly parameter: SamplingParameter }
  | { readonly kind: "native-ui"; readonly ui: SlashNativeUi }
  | { readonly kind: "typed"; readonly name: CommandName; readonly input: Record<string, unknown> }
  | { readonly kind: "invoke"; readonly commandId: string; readonly arguments: string }
  | { readonly kind: "error"; readonly error: string }
  | { readonly kind: "none" };

export const SLASH_GROUP_KEY: Record<SlashGroup, string> = {
  session: "composer.slashGroupSession",
  mode: "composer.slashGroupMode",
  model: "composer.slashGroupModel",
  context: "composer.slashGroupContext",
  capability: "composer.slashGroupCapability",
  workspace: "composer.slashGroupWorkspace",
  collab: "composer.slashGroupCollab",
  help: "composer.slashGroupHelp",
};

export const SLASH_GROUP_LABEL: Record<SlashGroup, string> = {
  session: "Session",
  mode: "Mode",
  model: "Model",
  context: "Context",
  capability: "Capability",
  workspace: "Workspace",
  collab: "Collaboration",
  help: "Help",
};

const GROUP_ORDER: readonly SlashGroup[] = ["mode", "model", "session", "context", "capability", "workspace", "collab", "help"];

export const MODE_MUTEX = ["plan", "vibe", "goal", "precise"] as const;

function cmd(
  name: string,
  description: string,
  group: SlashGroup,
  extra: Partial<Omit<StudioSlashCommand, "name" | "description" | "group">> = {},
): StudioSlashCommand {
  return {
    name,
    aliases: extra.aliases ?? [],
    description,
    group,
    allowArgs: extra.allowArgs === true,
    availability: extra.availability ?? "available",
    risk: extra.risk ?? "normal",
    select: extra.select ?? (extra.ui !== undefined ? "native-ui" : extra.allowArgs === true ? "complete-args" : "run-now"),
    ...(extra.hint === undefined ? {} : { hint: extra.hint }),
    ...(extra.subcommands === undefined ? {} : { subcommands: extra.subcommands }),
    ...(extra.disabledReason === undefined ? {} : { disabledReason: extra.disabledReason }),
    ...(extra.ui === undefined ? {} : { ui: extra.ui }),
    ...(extra.typed === undefined ? {} : { typed: extra.typed }),
    ...(extra.invokeId === undefined ? {} : { invokeId: extra.invokeId }),
  };
}

function bareSlashName(name: string): string {
  return name.startsWith("/") ? name.slice(1) : name;
}

function normalizedSlashName(name: string): string {
  return bareSlashName(name).trim().toLowerCase();
}

function manifestMatchesStatic(entry: OperatorCommandManifestEntry, command: StudioSlashCommand): boolean {
  if (command.invokeId === entry.id) return true;
  if (entry.source !== "builtin") return false;
  const manifestNames = [entry.name, ...entry.aliases].map(normalizedSlashName);
  return [command.name, ...command.aliases].some((name) => manifestNames.includes(normalizedSlashName(name)));
}

/** Older Runtimes can still advertise the retired builtin. Keep same-named project commands. */
export function visibleManifestCommands(manifest: OperatorCommandManifest): OperatorCommandManifestEntry[] {
  return manifest.commands.filter(entry => entry.source !== "builtin" || (entry.id !== "builtin.wrapped" && normalizedSlashName(entry.name) !== "wrapped"));
}

export function hasAvailableBuiltin(manifest: OperatorCommandManifest, command: StudioSlashCommand): boolean {
  return visibleManifestCommands(manifest).some(entry => entry.source === "builtin" && entry.availability === "available" && manifestMatchesStatic(entry, command));
}

function manifestGroup(source: CommandSource): SlashGroup {
  if (source === "file-command") return "workspace";
  if (source === "skill" || source === "extension" || source === "prompt-template") return "capability";
  return "help";
}

function manifestAllowsArgs(entry: OperatorCommandManifestEntry): boolean {
  return entry.argumentSchema !== undefined && Object.keys(entry.argumentSchema).length > 0;
}

function hasLocalSlashMapping(metadata: StudioSlashCommand | undefined): boolean {
  return (metadata?.select === "native-ui" && metadata.ui !== undefined) || metadata?.typed !== undefined;
}

function manifestAvailability(entry: OperatorCommandManifestEntry, metadata: StudioSlashCommand | undefined): StudioSlashCommand["availability"] {
  if (entry.presentation === "terminal" && !hasLocalSlashMapping(metadata)) return "disabled";
  return entry.availability === "available" ? "available" : "disabled";
}

function manifestDisabledReason(entry: OperatorCommandManifestEntry, metadata: StudioSlashCommand | undefined, zh: boolean): string | undefined {
  if (entry.presentation === "terminal" && !hasLocalSlashMapping(metadata)) {
    return zh ? "此指令需要终端交互，暂不能在 Studio 中执行" : "This command requires an interactive terminal and cannot run in Studio yet";
  }
  if (entry.availability === "available") return undefined;
  return entry.availability === "blocked"
    ? (zh ? "Runtime 已阻止此指令" : "Blocked by Runtime")
    : (zh ? "Runtime 已禁用此指令" : "Disabled by Runtime");
}

/**
 * Project the Runtime operator manifest into the slash-command presentation.
 *
 * An omitted manifest is the compatibility path used by preview/legacy callers
 * and returns the existing static catalog. Once a manifest is supplied, it is
 * the complete Runtime set: static entries may only enrich a matching row
 * (native UI, typed mapping, group, and argument hints), never add a command.
 */
export function mergeSlashCatalogWithManifest(manifest: OperatorCommandManifest | undefined, zh: boolean): StudioSlashCommand[] {
  if (manifest === undefined) return visibleSlashCatalog(zh);

  return visibleManifestCommands(manifest).map((entry) => {
    const rawMetadata = entry.argumentSchema?.editor === "annotations" ? ANNOTATE_COMMAND
      : BUILTIN_SLASH_CATALOG.find((command) => manifestMatchesStatic(entry, command));
    const metadata = rawMetadata ? localizeSlashCommand(rawMetadata, zh) : undefined;
    // A desktop panel only accepts the arguments it can route. Terminal-only options cannot be invoked headlessly.
    const schemaAllowsArgs = manifestAllowsArgs(entry) && !(entry.presentation === "terminal" && metadata?.ui);
    const allowArgs = metadata?.allowArgs === true || schemaAllowsArgs;
    const localSelect = metadata?.select === "native-ui" || metadata?.typed !== undefined
      ? metadata.select
      : undefined;
    const select = localSelect ?? (allowArgs ? "complete-args" : "run-now");
    const aliases = [...new Set(entry.aliases.map(bareSlashName).filter((alias) => alias.length > 0))];
    const name = bareSlashName(entry.name);
    const disabledReason = manifestDisabledReason(entry, metadata, zh);
    const schemaHint = allowArgs && typeof entry.argumentSchema?.hint === "string" ? entry.argumentSchema.hint.trim() : "";
    const hint = metadata?.hint ?? (schemaHint || undefined) ?? (allowArgs ? "<arguments>" : undefined);
    return {
      name,
      aliases,
      description: metadata?.typed?.name === "models.doses.set" ? metadata.description : entry.description || metadata?.description || name,
      group: metadata?.group ?? manifestGroup(entry.source),
      allowArgs,
      ...(hint === undefined ? {} : { hint }),
      ...(metadata?.subcommands === undefined ? {} : { subcommands: metadata.subcommands }),
      availability: manifestAvailability(entry, metadata),
      ...(disabledReason === undefined ? {} : { disabledReason }),
      risk: entry.risk,
      select,
      ...(metadata?.ui === undefined ? {} : { ui: metadata.ui }),
      ...(metadata?.typed === undefined ? {} : { typed: metadata.typed }),
      invokeId: entry.id,
      source: entry.source,
      ...(entry.argumentSchema?.richText === true && !entry.side && { acceptsPrompt: true }),
      ...(entry.side ? { side: true } : {}),
    } satisfies StudioSlashCommand;
  });
}

const CHAT_SLASH_COMMANDS = new Set([
  "new", "clear", "compact", "btw", "delete", "drop", "export",
  "model", "switch", "sampling", "dose", "fork", "branch", "rewind",
]);

/** Project commands can share a name with a builtin, e.g. a skill named "model". */
export function isChatSlashCommand(command: StudioSlashCommand): boolean {
  if (command.source === "prompt-template") return true;
  return (command.source === undefined || command.source === "builtin") && CHAT_SLASH_COMMANDS.has(command.name);
}

function onOffStatus(extra: string): readonly SlashSubcommand[] {
  return [
    { name: "on", description: `Enable ${extra}` },
    { name: "off", description: `Disable ${extra}` },
    { name: "status", description: `Show ${extra} status` },
  ];
}

const LOCAL_FILES_COMMAND = cmd("local", "Edit native session files", "context", { ui: "local-files", allowArgs: true, hint: "[file]" });

/** Full OMP builtin catalog for the composer `/` menu. Hidden entries stay resolvable by alias. */
const ANNOTATE_COMMAND = cmd("annotate", "Annotate a diff, reply or file", "session", {
  allowArgs: true, hint: "[code-review|last|file]", ui: "annotations",
});

export const BUILTIN_SLASH_CATALOG: readonly StudioSlashCommand[] = [
  cmd("help", "List available slash commands", "help", { select: "native-ui", ui: "command-palette" }),
  cmd("model", "Switch model for this session", "model", {
    aliases: ["models"], allowArgs: true, hint: "[model]",
    select: "native-ui",
    ui: "model-picker",
    invokeId: "builtin.model",
  }),
  cmd("switch", "Open model picker (temporary)", "model", { select: "native-ui", ui: "model-picker" }),
  cmd("fast", "Toggle service priority tier", "mode", {
    allowArgs: true,
    hint: "[on|off|ultra|status]",
    subcommands: [...onOffStatus("fast mode"), { name: "ultra", description: "Request Ultrafast service" }],
    select: "chip",
    typed: {
      name: "session.fast.set",
      fromArgs: (args) => ({ enabled: args.trim().toLowerCase() !== "off" }),
    },
    invokeId: "builtin.fast",
  }),
  cmd("ultrafast", "Toggle Ultrafast service", "mode", { allowArgs: true, hint: "[on|off]", invokeId: "builtin.ultrafast" }),
  cmd("slow", "Toggle low-priority service", "mode", { allowArgs: true, hint: "[on|off]", invokeId: "builtin.slow" }),
  cmd("skillful", "List skills in the system prompt", "capability", { allowArgs: true, hint: "[on|off|status]", invokeId: "builtin.skillful" }),
  cmd("text-tools", "Manage risky text tool calls for this model", "capability", {
    allowArgs: true, hint: "[status|off|reset|on]", risk: "sensitive", select: "complete-args", invokeId: "builtin.text-tools",
    subcommands: [
      { name: "status", description: "Show this model’s effective permission" },
      { name: "off", description: "Refuse text calls without asking again" },
      { name: "reset", description: "Forget this model’s choice and inherit the user setting" },
      { name: "on", description: "Danger: allow even injected calls across sessions" },
    ],
  }),
  cmd("extended-context", "Toggle extended context", "context", { allowArgs: true, hint: "[on|off|status]", invokeId: "builtin.extended-context" }),
  cmd("effort", "Choose reasoning effort", "model", { allowArgs: true, hint: "[level]", invokeId: "builtin.effort" }),
  cmd("modelpreset", "Manage model presets", "model", { allowArgs: true, hint: "[list|save|switch|delete|clear]", invokeId: "builtin.modelpreset" }),
  cmd("prewalk", "Manage the next model handoff", "mode", {
    allowArgs: true, hint: "[model] | restart [from] [into] | off",
    subcommands: [
      { name: "off", description: "Cancel the pending handoff" },
      { name: "restart", description: "Restart the handoff", usage: "[from] [into]" },
    ],
    typed: { name: "session.prewalk.arm" },
    invokeId: "builtin.prewalk",
  }),
  cmd("prewalk-restart", "Return to default model and re-arm Prewalk", "mode", {
    select: "run-now",
    typed: { name: "session.prewalk.restart" },
  }),
  cmd("plan", "Toggle Plan mode", "mode", {
    allowArgs: true,
    hint: "[prompt]",
    select: "chip",
    typed: { name: "mode.plan.enter", fromArgs: (args) => (args ? { initialPrompt: args } : {}) },
  }),
  cmd("plan-review", "Reopen plan review", "mode", {
    select: "native-ui",
    ui: "plan-review",
    typed: { name: "mode.plan.review.open" },
  }),
  cmd("precise", "Toggle Precise mode", "mode", {
    allowArgs: true, hint: "[prompt]", select: "chip",
    typed: { name: "mode.precise.enter", fromArgs: args => args ? { initialPrompt: args } : {} },
  }),
  cmd("vibe", "Toggle Vibe mode", "mode", {
    allowArgs: true,
    hint: "[prompt]",
    select: "chip",
    typed: { name: "mode.vibe.enter", fromArgs: (args) => (args ? { initialPrompt: args } : {}) },
  }),
  cmd("goal", "Goal mode", "mode", {
    allowArgs: true,
    hint: "[objective]",
    subcommands: [
      { name: "set", description: "Set objective", usage: "<objective>" },
      { name: "show", description: "Show current objective" },
      { name: "pause", description: "Pause objective" },
      { name: "resume", description: "Resume objective" },
      { name: "drop", description: "Drop objective" },
      { name: "budget", description: "Adjust token budget", usage: "<N|off>" },
    ],
    select: "chip",
    typed: { name: "goal.create", fromArgs: (args) => ({ objective: args || "Continue current work" }) },
  }),
  cmd("guided-goal", "Interview before entering goal mode", "mode", {
    select: "run-now",
    allowArgs: true,
    hint: "[rough objective]",
    typed: { name: "goal.guided.start", fromArgs: initial => initial ? { initial } : {} },
  }),
  cmd("loop", "Loop and re-prompt next message", "mode", {
    allowArgs: true,
    hint: "[count|duration] [prompt]",
    select: "chip",
    typed: { name: "loop.enable", fromArgs: (args) => (args ? { prompt: args } : {}) },
  }),
  cmd("schedule", "Schedule a plain-text prompt for later", "session", {
    allowArgs: true, hint: "[<10m|09:00|reset> <prompt> | list | cancel <id|all>]", select: "complete-args", invokeId: "builtin.schedule", typed: { name: "session.schedule.list" },
    subcommands: [{ name: "list", description: "List pending scheduled prompts" }, { name: "cancel", description: "Cancel one or all scheduled prompts", usage: "<id|all>" }],
  }),
  cmd("dose", "Show or set neuron doses for this session and model", "model", {
    allowArgs: true, hint: "[preset*scale | L43N1087+0.2 … | off]", invokeId: "builtin.dose", typed: { name: "models.doses.set" },
  }),
  cmd("sampling", "Session sampling overrides (does not change models.yml)", "model", { allowArgs: true, hint: "[temperature|top_p|top_k] [value|default]", ui: "model-picker", invokeId: "builtin.sampling", typed: { name: "session.sampling.get" } }),
  cmd("queue", "Queue to send after current turn", "session", {
    allowArgs: true,
    hint: "<message>",
    select: "complete-args",
    typed: { name: "queue.enqueue", fromArgs: (args) => ({ text: args }) },
  }),
  cmd("settings", "Open settings", "help", { select: "native-ui", ui: "settings" }),
  cmd("setup", "Open provider configuration", "capability", { aliases: ["providers"], select: "native-ui", ui: "model-config" }),
  cmd("login", "Log in to provider", "capability", { select: "native-ui", ui: "model-config" }),
  cmd("logout", "Log out from provider", "capability", { select: "native-ui", ui: "model-config" }),
  cmd("compact", "Compact current conversation context", "context", {
    allowArgs: true,
    hint: "[soft|remote|snapcompact] [focus]",
    subcommands: [
      { name: "soft", description: "Soft compact", usage: "[focus]" },
      { name: "remote", description: "Remote compact", usage: "[focus]" },
      { name: "snapcompact", description: "Snapshot compact" },
    ],
    select: "complete-args",
    invokeId: "builtin.compact",
  }),
  cmd("shake", "Drop heavy tool results from context", "context", {
    allowArgs: true,
    hint: "[elide|images]",
    subcommands: [
      { name: "elide", description: "Drop tool results and large blocks" },
      { name: "images", description: "Drop image blocks" },
    ],
    select: "complete-args",
    invokeId: "builtin.shake",
  }),
  cmd("fresh", "Reset provider stream, keep local record", "context", { select: "run-now", invokeId: "builtin.fresh" }),
  cmd("clear", "Clear context, keep session", "context", {
    select: "run-now",
    risk: "destructive",
    typed: { name: "session.clearContext" },
  }),
  cmd("delete", "Delete current session and start new", "session", {
    aliases: ["drop"],
    select: "run-now",
    risk: "destructive",
    typed: { name: "session.drop" },
  }),
  cmd("new", "Start a new session", "session", { select: "native-ui", ui: "new-chat" }),
  cmd("rename", "Rename current session", "session", { allowArgs: true, hint: "[title]", select: "complete-args", invokeId: "builtin.rename" }),
  cmd("handoff", "Summarize this session in the background", "session", {
    allowArgs: true,
    hint: "[--local]",
    subcommands: [{ name: "--local", description: "Edit the hand-off brief and continue in a new local session" }],
    select: "run-now",
    typed: { name: "session.handoff" },
  }),
  cmd("resume", "Switch to another session", "session", { select: "native-ui", ui: "history" }),
  cmd("retry", "Retry last failed turn", "session", { select: "run-now", typed: { name: "turn.retry" } }),
  cmd("fork", "Confirm a fork of the current conversation", "session", { select: "native-ui", ui: "session-fork" }),
  cmd("rewind", "Rewind before the latest user message", "session", { select: "native-ui", ui: "session-rewind" }),
  /* Opens the selective-commit panel on a native draft; it never commits or calls a model by itself. */
  cmd("commit", "Pick changes by ownership and commit", "workspace", { allowArgs: true, hint: "[notes]", select: "complete-args", invokeId: "builtin.commit" }),
  cmd("branch", "Create branch from previous message", "session", { select: "native-ui", ui: "user-message-branch" }),
  cmd("tree", "Open session tree", "session", { select: "native-ui", ui: "session-tree" }),
  cmd("session", "Session info / delete / pin account", "session", {
    allowArgs: true,
    hint: "[info|delete|pin [account]|unpin]",
    subcommands: [
      { name: "info", description: "Session info" },
      { name: "delete", description: "Delete current session" },
      { name: "pin", description: "Explicitly pin this session's OAuth account", usage: "[account]" },
      { name: "unpin", description: "Release this session's explicit OAuth account Pin" },
    ],
    select: "complete-args",
    invokeId: "builtin.session",
    risk: "sensitive",
  }),
  cmd("pause", "Pause Runtime", "session", { select: "run-now", typed: { name: "runtime.pause" } }),
  cmd("btw", "Side-channel Q&A and history", "session", { allowArgs: true, hint: "[question]", select: "run-now", typed: { name: "btw.ask", fromArgs: (args) => ({ question: args }) } }),
  cmd("tan", "Background side-channel agent", "session", { allowArgs: true, hint: "<work>", select: "complete-args", typed: { name: "tan.start", fromArgs: (args) => ({ work: args }) } }),
  cmd("omfg", "Generate TTSR rules", "session", { allowArgs: true, hint: "<complaint>", select: "complete-args", typed: { name: "omfg.generate", fromArgs: (args) => ({ complaint: args }) } }),
  cmd("computer", "Session computer-use", "mode", {
    allowArgs: true,
    hint: "[on|off|status]",
    subcommands: onOffStatus("computer use"),
    select: "complete-args",
    invokeId: "builtin.computer",
  }),
  cmd("vision", "Session inspect_image", "mode", {
    allowArgs: true,
    hint: "[on|off|auto|status]",
    subcommands: [
      { name: "on", description: "Always expose inspect_image" },
      { name: "off", description: "Hide inspect_image" },
      { name: "auto", description: "Follow settings" },
      { name: "status", description: "Show status" },
    ],
    select: "complete-args",
    invokeId: "builtin.vision",
  }),
  cmd("advisor", "Second-model advisor", "mode", {
    allowArgs: true,
    hint: "[on|off|status|dump|configure]",
    subcommands: [
      { name: "on", description: "Enable advisor" },
      { name: "off", description: "Disable advisor" },
      { name: "status", description: "Advisor status" },
      { name: "dump", description: "Copy advisor transcript", usage: "[raw]" },
      { name: "configure", description: "Configure advisor" },
    ],
    select: "complete-args",
    invokeId: "builtin.advisor",
  }),
  cmd("mcp", "Manage MCP servers", "capability", {
    select: "native-ui",
    ui: "capabilities-mcp",
    invokeId: "builtin.mcp",
  }),
  cmd("plugins", "List or toggle plugins", "capability", {
    select: "native-ui",
    ui: "capabilities-plugins",
    invokeId: "builtin.plugins",
  }),
  cmd("marketplace", "Plugin marketplace", "capability", { select: "native-ui", ui: "capabilities-plugins", invokeId: "builtin.marketplace" }),
  cmd("reload", "Reload skills, commands and context", "capability", {
    allowArgs: true, aliases: ["refresh"], hint: "[tree] [keep]", invokeId: "builtin.reload",
    subcommands: [
      { name: "tree", description: "Include active subagents", usage: "[keep]" },
      { name: "keep", description: "Preserve the warm prompt cache" },
    ],
  }),
  cmd("extensions", "Extensions console", "capability", { aliases: ["status"], select: "native-ui", ui: "capabilities-slash" }),
  cmd("agents", "Open Agent Hub", "capability", { select: "native-ui", ui: "agent-hub" }),
  cmd("hub", "Open the live Agent Hub", "capability", { aliases: ["subagents"], ui: "agent-hub" }),
  cmd("skills", "Browse and manage skills", "capability", { ui: "skills-drawer" }),
  cmd("git", "Open the Git workbench", "session", { ui: "git-panel" }),
  cmd("tools", "List active tools", "capability", { select: "run-now", invokeId: "builtin.tools" }),
  cmd("jobs", "Background jobs", "capability", { allowArgs: true, hint: "[full|kill <id>|kill all]", invokeId: "builtin.jobs" }),
  cmd("usage", "Provider usage", "help", { allowArgs: true, hint: "[show|reset]", invokeId: "builtin.usage" }),
  cmd("stats", "Open usage dashboard", "help", { select: "run-now", invokeId: "builtin.stats" }),
  LOCAL_FILES_COMMAND,
  cmd("context", "Inspect context body and token estimate", "context", { ui: "context-viewer" }),
  cmd("changelog", "Changelog", "help", { allowArgs: true, hint: "[full|last [N]]", invokeId: "builtin.changelog" }),
  cmd("hotkeys", "Open command palette", "help", { select: "native-ui", ui: "command-palette" }),
  cmd("todo", "Todo list", "session", { allowArgs: true, hint: "<subcommand>", select: "complete-args", invokeId: "builtin.todo" }),
  cmd("memory", "Memory backend", "context", {
    allowArgs: true,
    hint: "<subcommand>",
    subcommands: [
      { name: "view", description: "View injected entries" },
      { name: "stats", description: "Backend stats" },
      { name: "diagnose", description: "Diagnose" },
      { name: "clear", description: "Clear memory" },
      { name: "reset", description: "Alias for clear" },
      { name: "enqueue", description: "Queue consolidation" },
      { name: "rebuild", description: "Alias for enqueue" },
    ],
    select: "complete-args",
    invokeId: "builtin.memory",
    risk: "sensitive",
  }),
  cmd("export", "Export session HTML", "session", { select: "run-now", invokeId: "builtin.export" }),
  cmd("dump", "Export full session transcript", "session", { allowArgs: true, hint: "[all|anon]", invokeId: "builtin.dump" }),
  ANNOTATE_COMMAND,
  cmd("copy", "Copy from the conversation", "session", { allowArgs: true, hint: "[code|cmd|link|local]", ui: "conversation-copy" }),
  cmd("open", "Open the last link in the conversation", "session", { allowArgs: true, hint: "[link]", ui: "conversation-open" }),
  cmd("perf", "Show recent performance samples", "help", { allowArgs: true, hint: "[days]", select: "native-ui", ui: "perf-diagnostics" }),
  cmd("debug", "Inspect the live model request", "help", { allowArgs: true, hint: "request", select: "native-ui", ui: "request-debug" }),
  cmd("secrets", "Remove a numbered session secret", "session", { allowArgs: true, hint: "rm #<n>", select: "complete-args", typed: { name: "secrets.session.remove" } }),
  cmd("security", "Security scan", "capability", { allowArgs: true, hint: "<subcommand>", select: "complete-args", invokeId: "builtin.security" }),
  cmd("ssh", "SSH hosts", "workspace", { allowArgs: true, hint: "<subcommand>", select: "complete-args", invokeId: "builtin.ssh" }),
  cmd("move", "Move session working directory", "workspace", { aliases: ["cd"], allowArgs: true, hint: "[path]", select: "native-ui", ui: "session-move" }),
  cmd("add-dir", "Add workspace root directory", "workspace", { allowArgs: true, hint: "<path>", select: "complete-args", invokeId: "builtin.add-dir" }),
  cmd("remove-dir", "Remove workspace root directory", "workspace", { allowArgs: true, hint: "<path>", select: "complete-args", invokeId: "builtin.remove-dir" }),
  cmd("dirs", "List workspace directories", "workspace", { select: "run-now", invokeId: "builtin.dirs" }),
  cmd("force", "Force specific tool in next turn", "mode", { aliases: ["force:"], allowArgs: true, hint: "<tool-name> [prompt]", select: "complete-args", invokeId: "builtin.force" }),
  cmd("share", "Generate share link", "collab", { select: "run-now", invokeId: "builtin.share" }),
  cmd("collab", "Realtime collaboration", "collab", { allowArgs: true, hint: "[start|view|stop|status]", availability: "disabled", disabledReason: "Collaboration (not implemented yet)", select: "complete-args" }),
  cmd("join", "Join collaboration", "collab", { allowArgs: true, hint: "<link>", availability: "disabled", disabledReason: "Collaboration (not implemented yet)", select: "complete-args" }),
  cmd("leave", "Leave collaboration", "collab", { availability: "disabled", disabledReason: "Collaboration (not implemented yet)", select: "run-now" }),
  cmd("browser", "Browser visibility", "capability", { allowArgs: true, hint: "[headless|visible]", select: "complete-args", invokeId: "builtin.browser" }),
  cmd("live", "Open realtime voice", "collab", { ui: "live-audio" }),
  cmd("quit", "Quit application", "help", { aliases: ["q"], availability: "hidden", select: "run-now" }),
  cmd("exit", "Exit application", "help", { availability: "hidden", select: "run-now" }),
];

type SlashZhOverride = {
  readonly hint?: string;
  readonly description?: string;
  readonly disabledReason?: string;
  readonly subcommands?: Record<string, string>;
};

const SLASH_ZH_OVERRIDES: Record<string, SlashZhOverride> = {
  help: { description: "列出可用指令" },
  model: { description: "切换本会话模型" },
  switch: { description: "打开模型选择（临时）" },
  fast: { description: "切换优先服务档位", subcommands: { on: "开启加速", off: "关闭加速", ultra: "请求 Ultrafast 档位", status: "查看加速状态" } },
  ultrafast: { description: "切换 Ultrafast 加速" },
  slow: { description: "切换低优先级服务" },
  skillful: { description: "在系统提示中列出技能" },
  "text-tools": { description: "管理当前模型的高风险文本工具调用", subcommands: {
    status: "查看当前模型的实际权限", off: "拒绝文本调用，不再询问", reset: "忘记此模型的选择，恢复继承用户设置", on: "危险：所有会话都将允许，包括被注入的调用",
  } },
  "extended-context": { description: "切换扩展上下文" },
  effort: { description: "选择推理强度", hint: "[档位]" },
  modelpreset: { description: "管理模型预设" },
  prewalk: { description: "管理下一次模型交接", hint: "[模型] | restart [来源] [目标] | off", subcommands: { off: "取消待执行的交接", restart: "重新准备交接" } },
  "prewalk-restart": { description: "返回默认模型并重新准备 Prewalk" },
  plan: { description: "切换 Plan 模式" },
  "plan-review": { description: "重新打开计划评审" },
  vibe: { description: "切换 Vibe 模式" },
  precise: { description: "切换 Precise 精确模式" },
  goal: {
    description: "目标模式",
    subcommands: {
      set: "设置目标",
      show: "查看当前目标",
      pause: "暂停目标",
      resume: "恢复目标",
      drop: "丢弃目标",
      budget: "调整 token 预算",
    },
  },
  "guided-goal": { description: "访谈后进入目标模式" },
  loop: { description: "循环重提下一条消息" },
  schedule: { description: "定时发送纯文本提示词", subcommands: { list: "查看待发送的定时提示词", cancel: "取消单条或全部定时提示词" } },
  dose: { description: "查看或设置当前会话与模型的神经元剂量", hint: "[预设*倍率 | L43N1087+0.2 … | off]" },
  sampling: { description: "会话采样覆盖（不修改 models.yml）" },
  queue: { description: "排队到本轮结束后发送" },
  settings: { description: "打开设置" },
  setup: { description: "打开供应商配置" },
  login: { description: "登录供应商" },
  logout: { description: "登出供应商" },
  compact: {
    description: "压缩当前会话上下文",
    subcommands: {
      soft: "软压缩",
      remote: "远程压缩",
      snapcompact: "快照压缩",
    },
  },
  shake: {
    description: "丢掉沉重的工具结果",
    subcommands: {
      elide: "去掉工具结果和大块",
      images: "去掉图片块",
    },
  },
  fresh: { description: "重置供应商流，保留本地记录" },
  clear: { description: "清空上下文，保留会话" },
  delete: { description: "删除当前会话并开新会话" },
  new: { description: "开始新会话" },
  rename: { description: "重命名当前会话" },
  handoff: { description: "在后台生成当前会话的交接摘要", subcommands: { "--local": "编辑交接摘要，在新的本地会话继续" } },
  resume: { description: "切换到另一会话" },
  retry: { description: "重试上一轮失败" },
  fork: { description: "确认分叉当前完整对话" },
  rewind: { description: "回退到最近一条用户消息之前" },
  branch: { description: "从最近一条用户消息前分叉" },
  tree: { description: "打开会话树" },
  session: {
    description: "会话信息 / 删除 / 固定账号",
    subcommands: {
      info: "会话信息",
      delete: "删除当前会话",
      pin: "显式固定本会话的 OAuth 账户",
      unpin: "取消本会话的显式 OAuth 账户 Pin",
    },
  },
  pause: { description: "暂停 Runtime" },
  btw: { description: "旁路问答与历史" },
  tan: { description: "后台旁路代理" },
  omfg: { description: "生成 TTSR 规则" },
  computer: { description: "本会话 computer-use" },
  vision: {
    description: "本会话 inspect_image",
    subcommands: {
      on: "始终暴露 inspect_image",
      off: "隐藏 inspect_image",
      auto: "跟随设置",
      status: "查看状态",
    },
  },
  advisor: {
    description: "第二模型顾问",
    subcommands: {
      on: "启用顾问",
      off: "关闭顾问",
      status: "顾问状态",
      dump: "复制顾问记录",
      configure: "配置顾问",
    },
  },
  mcp: { description: "管理 MCP 服务器" },
  plugins: { description: "列出或开关插件" },
  marketplace: { description: "插件市场" },
  reload: { description: "重新加载技能、命令和上下文", subcommands: { tree: "包括活动子代理", keep: "保留已有提示缓存" } },
  extensions: { description: "扩展控制台" },
  agents: { description: "打开 Agent Hub" },
  hub: { description: "打开实时 Agent Hub" },
  git: { description: "打开 Git 工作台" },
  skills: { description: "浏览和管理技能" },
  tools: { description: "列出活动工具" },
  jobs: { description: "后台任务" },
  usage: { description: "供应商用量" },
  stats: { description: "打开用量看板" },
  local: { description: "编辑原生会话文件" },
  context: { description: "检查上下文正文与 token 估算" },
  changelog: { description: "更新说明" },
  hotkeys: { description: "打开命令面板" },
  todo: { description: "待办列表" },
  memory: {
    description: "记忆后端",
    subcommands: {
      view: "查看注入内容",
      stats: "后端统计",
      diagnose: "诊断",
      clear: "清空记忆",
      reset: "clear 的别名",
      enqueue: "排队整理",
      rebuild: "enqueue 的别名",
    },
  },
  export: { description: "导出会话 HTML" },
  dump: { description: "导出完整记录" },
  annotate: { description: "标注差异、回复或文件" },
  copy: { description: "从对话复制" },
  open: { description: "打开对话中的最后一个链接" },
  debug: { description: "查看实时模型请求" },
  secrets: { description: "移除当前会话中的编号秘密" },
  security: { description: "安全扫描" },
  ssh: { description: "SSH 主机" },
  move: { description: "移动会话工作目录（别名 /cd）" },
  perf: { description: "查看最近几天的性能采样" },
  "add-dir": { description: "加入工作区根目录" },
  "remove-dir": { description: "移除工作区根目录" },
  dirs: { description: "列出工作区目录" },
  force: { description: "下一轮强制使用指定工具" },
  share: { description: "生成分享链接" },
  collab: { description: "实时协作", disabledReason: "协作（暂未实现）" },
  join: { description: "加入协作", disabledReason: "协作（暂未实现）" },
  leave: { description: "离开协作", disabledReason: "协作（暂未实现）" },
  browser: { description: "浏览器可见性" },
  live: { description: "实时语音" },
  quit: { description: "退出应用" },
  exit: { description: "退出应用" },
};

function localizeSlashCommand(command: StudioSlashCommand, zh: boolean): StudioSlashCommand {
  if (!zh) return command;
  const override = SLASH_ZH_OVERRIDES[command.name];
  if (!override) return command;
  return {
    ...command,
    ...(override.hint === undefined ? {} : { hint: override.hint }),
    ...(override.description === undefined ? {} : { description: override.description }),
    ...(override.disabledReason === undefined || command.disabledReason === undefined
      ? {}
      : { disabledReason: override.disabledReason }),
    ...(command.subcommands && override.subcommands
      ? {
          subcommands: command.subcommands.map((sub) => {
            const subDesc = override.subcommands?.[sub.name];
            return subDesc === undefined ? sub : { ...sub, description: subDesc };
          }),
        }
      : {}),
  };
}

const CATALOG_BY_NAME = new Map<string, StudioSlashCommand>();
for (const command of BUILTIN_SLASH_CATALOG) {
  CATALOG_BY_NAME.set(command.name, command);
  for (const alias of command.aliases) CATALOG_BY_NAME.set(alias, command);
}

/**
 * Slash menu follows typed `/…` at the start of the draft.
 * Skill capsules serialize as `/skill:name` and must not open the command menu.
 * Mode capsules serialize empty, so they are skipped.
 */
export function typedSlashSource(doc: ComposerDoc): string {
  let text = "";
  for (const node of doc.nodes) {
    if (node.type === "chip") {
      if (node.chip.kind === "mode") continue;
      break;
    }
    text += node.value;
  }
  return text;
}

export function lookupSlashCommand(name: string, catalog: readonly StudioSlashCommand[] | undefined, zh: boolean): StudioSlashCommand | undefined {
  const key = normalizedSlashName(name);
  if (catalog === undefined) {
    const found = CATALOG_BY_NAME.get(key);
    return found ? localizeSlashCommand(found, zh) : undefined;
  }
  const found = catalog.find((command) => [command.name, ...command.aliases].some((candidate) => normalizedSlashName(candidate) === key));
  return found ? localizeSlashCommand(found, zh) : undefined;
}

export function visibleSlashCatalog(zh: boolean): StudioSlashCommand[] {
  return BUILTIN_SLASH_CATALOG.filter((command) => command.availability !== "hidden").map((command) => localizeSlashCommand(command, zh));
}

export function isSessionModeCommand(command: StudioSlashCommand): boolean {
  return command.select === "chip" && (MODE_MUTEX as readonly string[]).includes(command.name);
}

/** A cold draft can offer mode entry before it has Runtime evidence. A real manifest, even an empty one, wins. */
export function composerSlashCatalog(manifest: OperatorCommandManifest | undefined, zh: boolean, draftCanStart?: boolean, modern = false): StudioSlashCommand[] {
  if (manifest === undefined && draftCanStart === undefined) return visibleSlashCatalog(zh);
  const noEvidence = manifest === undefined || (manifest.upstreamCommit === "" && manifest.commands.length === 0);
  const projected = draftCanStart !== undefined && noEvidence
    ? visibleSlashCatalog(zh).filter(command => (command.select === "native-ui" && !command.typed) || (draftCanStart && isSessionModeCommand(command)))
    : mergeSlashCatalogWithManifest(manifest, zh);
  const local = [LOCAL_FILES_COMMAND, ...BUILTIN_SLASH_CATALOG.filter(command => ["fork", "branch", "rewind"].includes(command.name) || modern && ["tree", "perf", "debug", "move", "secrets", "handoff", "tan"].includes(command.name))];
  const names = new Set(local.map(command => command.name));
  return [...local.map(command => localizeSlashCommand(command, zh)), ...projected.filter(command => !names.has(normalizedSlashName(command.name)))];
}

/** Never include this local shortcut in the command dispatch catalog. */
export function withSkillPicker(catalog: readonly StudioSlashCommand[] | undefined, zh: boolean): StudioSlashCommand[] {
  const commands = (catalog ?? visibleSlashCatalog(zh)).filter(item => item.source !== "skill" && item.name !== "skill:");
  return [cmd("skill:", zh ? "技能 · 添加或移除草稿中的技能" : "Skills · Add or remove skills in this draft", "capability"), ...commands];
}

function scoreCommand(command: StudioSlashCommand, needle: string): number {
  if (command.name === needle) return 0;
  if (command.aliases.some((alias) => alias === needle)) return 1;
  if (command.name.startsWith(needle)) return 2;
  if (command.aliases.some((alias) => alias.startsWith(needle))) return 3;
  if (command.name.includes(needle)) return 4;
  if (command.description.toLowerCase().includes(needle)) return 5;
  return 9;
}

export function filterSlashCommands(query: string, catalog: readonly StudioSlashCommand[] | undefined, zh: boolean, frecency: FrecencyTable = readFrecency(), now = Date.now()): StudioSlashCommand[] {
  const needle = query.trim().toLowerCase();
  const pool = (catalog ?? visibleSlashCatalog(zh)).filter((command) => command.availability !== "hidden");
  const used = (command: StudioSlashCommand) => frecencyScore(frecency[command.name.toLowerCase()], now);
  if (!needle) {
    const grouped = [...pool].sort((left, right) => {
      const group = GROUP_ORDER.indexOf(left.group) - GROUP_ORDER.indexOf(right.group);
      if (group !== 0) return group;
      return pool.indexOf(left) - pool.indexOf(right);
    });
    // The few commands used most lately lead the empty menu; everything else keeps its group order.
    const recent = sortByFrecency(grouped.filter((command) => used(command) > 0.05), (command) => command.name, frecency, now).slice(0, 5);
    return [...recent, ...grouped.filter((command) => !recent.includes(command))];
  }
  return pool
    .map((command) => ({ command, score: scoreCommand(command, needle), used: used(command) }))
    .filter((entry) => entry.score < 9)
    .sort((left, right) => left.score - right.score || right.used - left.used || left.command.name.localeCompare(right.command.name))
    .map((entry) => entry.command);
}

function resolveModeControl(command: StudioSlashCommand, args: string, zh: boolean): SlashExecute {
  const trimmed = args.trim();
  const verb = trimmed.split(/\s+/u)[0]?.toLowerCase() ?? "";
  const tail = trimmed.slice(verb.length).trim();
  if (tail && verb !== "set" && verb !== "budget") {
    const control = `/${command.name} ${verb}`;
    return { kind: "error", error: zh ? `${control} 不接受更多参数。请把任务内容单独发送。` : `${control} takes no further arguments. Send the task separately.` };
  }
  if (command.name === "fast") {
    if (verb === "on") return { kind: "typed", name: "session.fast.set", input: { enabled: true } };
    if (verb === "off") return { kind: "typed", name: "session.fast.set", input: { enabled: false } };
    if (verb === "status") return { kind: "typed", name: "session.speed.get", input: {} };
  }
  if (command.name === "goal") {
    if (verb === "show") return { kind: "typed", name: "goal.show", input: {} };
    if (verb === "pause") return { kind: "typed", name: "goal.pause", input: {} };
    if (verb === "resume") return { kind: "typed", name: "goal.resume", input: {} };
    if (verb === "drop") return { kind: "typed", name: "goal.drop", input: {} };
    if (verb === "set") {
      if (!tail) return { kind: "error", error: zh ? "用法 /goal set <目标>" : "Usage /goal set <objective>" };
      return { kind: "typed", name: "goal.create", input: { objective: tail } };
    }
    if (verb === "budget") {
      if (tail.toLowerCase() === "off") return { kind: "typed", name: "goal.setBudget", input: {} };
      const tokens = Number(tail);
      if (!/^\d+$/u.test(tail) || !Number.isSafeInteger(tokens) || tokens < 1) {
        return { kind: "error", error: zh ? "用法 /goal budget <数量|off>" : "Usage /goal budget <tokens|off>" };
      }
      return { kind: "typed", name: "goal.setBudget", input: { tokenBudget: tokens } };
    }
  }
  if (command.invokeId) return { kind: "invoke", commandId: command.invokeId, arguments: trimmed };
  return { kind: "none" };
}

export function resolveSlashExecute(command: StudioSlashCommand, args: string, zh: boolean): SlashExecute {
  const trimmed = args.trim();
  if (command.availability === "hidden" || command.availability === "disabled") return { kind: "none" };
  if (command.typed?.name === "secrets.session.remove") {
    const match = /^rm\s+#?(\d+)$/u.exec(trimmed);
    return match ? { kind: "typed", name: command.typed.name, input: { ref: Number(match[1]) } }
      : { kind: "error", error: zh ? "用法 /secrets rm #编号" : "Usage /secrets rm #number" };
  }
  if (command.ui === "conversation-copy" || command.ui === "conversation-open") {
    const copy = command.ui === "conversation-copy";
    const allowed = copy ? ["code", "cmd", "command", "link", "url", "local"] : ["link", "url"];
    if (trimmed && !allowed.includes(trimmed.toLowerCase())) {
      return { kind: "error", error: `${zh ? "用法" : "Usage"} /${command.name} ${command.hint}` };
    }
    return { kind: "native-ui", ui: command.ui };
  }
  if (command.ui === "annotations") return { kind: "native-ui", ui: command.ui };
  if (command.typed?.name === "session.prewalk.arm") {
    if (trimmed.toLowerCase() === "off") return { kind: "typed", name: "session.prewalk.disarm", input: {} };
    if (trimmed.toLowerCase() === "restart") return { kind: "typed", name: "session.prewalk.restart", input: {} };
    // Argument-bearing forms use the native selector and restart parser.
    if (trimmed && command.invokeId) return { kind: "invoke", commandId: command.invokeId, arguments: trimmed };
  }
  if (command.name === "schedule" && command.typed?.name === "session.schedule.list") {
    const [when = ""] = trimmed.split(/\s+/u, 1);
    const rest = trimmed.slice(when.length).trim();
    const verb = when.toLowerCase();
    if (!verb || verb === "list") return { kind: "native-ui", ui: "scheduled-prompts" };
    if (verb === "cancel") {
      if (rest === "all") return { kind: "typed", name: "session.schedule.cancelAll", input: {} };
      const id = Number(/^#?(\d+)$/u.exec(rest)?.[1]);
      if (!Number.isSafeInteger(id) || id < 1) return {
        kind: "error",
        error: zh ? "用法 /schedule cancel <定时 ID|all>" : "Usage /schedule cancel <id|all>",
      };
      return { kind: "typed", name: "session.schedule.cancel", input: { id } };
    }
    if (!rest) return { kind: "error", error: zh ? "用法 /schedule <时间> <提示词>" : "Usage /schedule <when> <prompt>" };
    return { kind: "typed", name: "session.schedule.add", input: { when, text: rest } };
  }
  if (command.typed?.name === "models.doses.set") return { kind: "dose", recipe: trimmed };
  if (command.name === "sampling" && command.typed?.name === "session.sampling.get" && trimmed) {
    const [key, value, extra] = trimmed.split(/\s+/u, 3);
    const parameter = key === "top_p" ? "topP" : key === "top_k" ? "topK" : key;
    if (extra || (parameter !== "temperature" && parameter !== "topP" && parameter !== "topK")) {
      return { kind: "error", error: `${zh ? "用法" : "Usage"} /sampling [temperature|top_p|top_k] [value|default]` };
    }
    if (value === undefined) return { kind: "sampling-status", parameter };
    const parsed = /^(?:default|reset)$/iu.test(value) ? null : Number(value);
    if (parsed !== null && (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/iu.test(value) || !Number.isFinite(parsed))) return {
      kind: "error",
      error: zh ? "/sampling 需要有限数值，或 default / reset" : "/sampling requires a finite number, or default / reset",
    };
    return { kind: "typed", name: "session.sampling.set", input: { parameter, value: parsed } };
  }
  if (command.select === "chip" && isModeControlArgs(command, trimmed)) {
    return resolveModeControl(command, trimmed, zh);
  }
  if (command.select === "chip" && command.typed) {
    return { kind: "typed", name: command.typed.name, input: command.typed.fromArgs?.(trimmed) ?? {} };
  }
  if (trimmed && command.typed?.fromArgs) {
    return { kind: "typed", name: command.typed.name, input: command.typed.fromArgs(trimmed) };
  }
  if (trimmed && command.invokeId) {
    return { kind: "invoke", commandId: command.invokeId, arguments: trimmed };
  }
  if (!trimmed && command.select === "native-ui" && command.ui) {
    return { kind: "native-ui", ui: command.ui };
  }
  if (!trimmed && command.ui && command.select !== "run-now" && command.select !== "chip") {
    return { kind: "native-ui", ui: command.ui };
  }
  // Bare `run-now` commands with an args mapper still execute: /btw with no
  // question opens history, which `fromArgs("")` encodes.
  if (command.typed && (trimmed || command.typed.fromArgs === undefined || command.select === "run-now")) {
    return { kind: "typed", name: command.typed.name, input: command.typed.fromArgs?.(trimmed) ?? {} };
  }
  if (command.invokeId) {
    return { kind: "invoke", commandId: command.invokeId, arguments: trimmed };
  }
  if (command.ui) return { kind: "native-ui", ui: command.ui };
  return { kind: "none" };
}

/**
 * Host `session.drop` is catalog-scoped and needs the current threadId.
 * Runtime `session.drop` is invoked by that Host command, not by the slash
 * catalog sending an empty P4 payload.
 */
export function bindSlashTypedCommand(
  execute: Extract<SlashExecute, { kind: "typed" }>,
  context: { readonly threadId?: ThreadId },
  zh: boolean,
): { readonly ok: true; readonly name: CommandName; readonly input: Record<string, unknown> } | { readonly ok: false; readonly error: string } {
  if (execute.name === "session.drop") {
    const threadId = context.threadId;
    if (threadId === undefined || threadId.length === 0) {
      return {
        ok: false,
        error: zh ? "没有当前会话，无法执行 /delete" : "No active session; cannot run /delete",
      };
    }
    return { ok: true, name: "session.drop", input: { threadId } };
  }
  return { ok: true, name: execute.name, input: execute.input };
}

export function slashNeedsArgs(command: StudioSlashCommand, args: string): boolean {
  if (!command.allowArgs || command.select !== "complete-args" || args.trim().length > 0) return false;
  // Bare execution is available when every hinted argument is optional.
  // Runtime hints may describe required input in plain words (e.g. Session title).
  return (command.hint?.replace(/\[[^\]]*\]/gu, "").trim().length ?? 0) > 0;
}

export function isDestructiveMemoryClear(command: StudioSlashCommand, args: string): boolean {
  if (command.name !== "memory") return false;
  const verb = args.trim().split(/\s+/u)[0]?.toLowerCase();
  return verb === "clear" || verb === "reset";
}

export function modeChipConflictsWith(name: string, existing: string): boolean {
  if (name === existing) return true;
  const mutex: readonly string[] = MODE_MUTEX;
  return mutex.includes(name) && mutex.includes(existing);
}

export function isModeControlArgs(command: StudioSlashCommand, args: string): boolean {
  const verb = args.trim().split(/\s+/u)[0]?.toLowerCase() ?? "";
  if (verb.length === 0) return false;
  if (command.name === "fast") return ["on", "off", "ultra", "status"].includes(verb);
  if (command.name === "goal") {
    return verb === "set" || verb === "show" || verb === "pause" || verb === "resume" || verb === "drop" || verb === "budget";
  }
  return false;
}

export type SlashApply = {
  readonly command: StudioSlashCommand;
  readonly args: string;
};

export type SlashSendPlan =
  | { readonly kind: "blocked"; readonly reason: string }
  | { readonly kind: "prompt"; readonly snapshot: ComposerSnapshot }
  | { readonly kind: "follow-up"; readonly snapshot: ComposerSnapshot }
  | { readonly kind: "execute"; readonly command: StudioSlashCommand; readonly args: string; readonly prompt?: ComposerSnapshot; readonly images?: ComposerSnapshot["images"] }
  | {
      readonly kind: "apply-then-prompt";
      readonly setGoal?: true;
      readonly apply: readonly SlashApply[];
      readonly snapshot: ComposerSnapshot;
    };

export function splitModeChips(snapshot: ComposerSnapshot): {
  readonly names: readonly string[];
  readonly snapshot: ComposerSnapshot;
} {
  const names: string[] = [];
  const nodes = snapshot.doc.nodes.filter((node) => {
    if (node.type !== "chip" || node.chip.kind !== "mode") return true;
    names.push(node.chip.name ?? node.chip.label.replace(/^\//u, ""));
    return false;
  });
  return { names, snapshot: snapshotFromDoc({ nodes }) };
}

function resolveModeApplies(names: readonly string[]): string[] {
  let mutex: string | undefined;
  const solos: string[] = [];
  for (const name of names) {
    if ((MODE_MUTEX as readonly string[]).includes(name)) mutex = name;
    else if (!solos.includes(name)) solos.push(name);
  }
  return mutex === undefined ? solos : [...solos, mutex];
}

/**
 * Drop the leading `/{token}` (and one separator) from the first text node.
 * Capsules stay in place so `@path` / `[图N]` are not serialized twice.
 */
export function stripLeadingSlashCommand(snapshot: ComposerSnapshot, commandToken: string): ComposerSnapshot {
  const prefix = `/${commandToken}`;
  const nodes: ComposerSnapshot["doc"]["nodes"][number][] = [];
  let stripped = false;
  for (const node of snapshot.doc.nodes) {
    if (!stripped && node.type === "text") {
      const index = node.value.indexOf(prefix);
      if (index !== -1) {
        const rest = node.value.slice(index + prefix.length).replace(/^:?[ \t]*/u, "");
        stripped = true;
        if (rest.length > 0) nodes.push({ type: "text", value: rest });
        continue;
      }
    }
    nodes.push(node);
  }
  return snapshotFromDoc({ nodes });
}

function modeApply(command: StudioSlashCommand, objective: string): SlashApply {
  return { command, args: command.name === "goal" ? objective : "" };
}

/** /goal set is a task. Strip just the authored verb so uploads and rich text travel in the same turn. */
function goalTask(command: StudioSlashCommand, prompt: ComposerSnapshot): SlashSendPlan | undefined {
  if (command.name !== "goal") return;
  const [first, ...rest] = prompt.doc.nodes;
  if (first?.type !== "text") return;
  const prefix = /^\s*set(?:\s+|$)/iu.exec(first.value);
  if (!prefix) return;
  const value = first.value.slice(prefix[0].length);
  const snapshot = snapshotFromDoc({ nodes: value ? [{ type: "text", value }, ...rest] : rest });
  if (snapshotIsEmpty(snapshot)) return;
  return { kind: "apply-then-prompt", setGoal: true, apply: [modeApply(command, snapshot.text.trim())], snapshot };
}

/** Decide whether sending a composer snapshot runs a builtin, applies a mode then prompts, or goes to the LLM. */
export function planComposerSend(snapshot: ComposerSnapshot, catalog: readonly StudioSlashCommand[] | undefined, zh: boolean, draftCanStart?: boolean): SlashSendPlan {
  if (snapshot.doc.literal) return { kind: "prompt", snapshot };
  const peeled = splitModeChips(snapshot);
  const trimmed = peeled.snapshot.text.trim();
  // Only authored text can introduce a command. A serialized attachment is opaque.
  const authored = typedSlashSource(peeled.snapshot.doc);
  const draft = parseSlashDraft(authored, catalog ?? BUILTIN_SLASH_CATALOG);
  if (draft && !draft.name) return { kind: "blocked", reason: zh ? "请选择指令。" : "Choose a command." };
  const resolve = (name: string) => {
    const row = lookupSlashCommand(name, catalog, zh);
    if (row?.availability === "disabled") return row;
    if (row?.availability === "available" && !(draftCanStart === false && isSessionModeCommand(row))) return row;
    // In a cold draft, keep a known but unavailable command out of the prompt.
    if (draftCanStart === undefined) return;
    const intent = row ?? lookupSlashCommand(name, undefined, zh);
    if (intent && intent.availability !== "hidden") return { ...intent, availability: "disabled" as const };
  };
  const chipApplies: SlashApply[] = [];
  for (const name of resolveModeApplies(peeled.names)) {
    const chip = resolve(name);
    if (!chip) continue;
    if (chip.availability === "disabled") return { kind: "execute", command: chip, args: "" };
    if (!draft && (chip.name === "prewalk" || isModeControlArgs(chip, authored))) {
      const task = goalTask(chip, peeled.snapshot);
      if (task && peeled.names.length === 1) return task;
      if (peeled.names.length > 1 || peeled.snapshot.doc.nodes.some(node => node.type === "chip")) {
        return { kind: "blocked", reason: zh
          ? "请单独发送控制指令，先移除其他模式或附件。"
          : "Run this control separately. Remove other modes or attachments first." };
      }
      return { kind: "execute", command: chip, args: trimmed };
    }
    chipApplies.push(modeApply(chip, draft ? "" : trimmed));
  }
  const command = draft?.name ? resolve(draft.name) : undefined;
  if (draft && !command) {
    const known = lookupSlashCommand(draft.name, undefined, zh);
    const id = "/" + draft.name;
    return { kind: "blocked", reason: known
      ? (zh ? id + " 在当前会话中不可用。" : id + " is unavailable in this session.")
      : (zh ? "未找到指令 " + id : "Unknown command " + id) };
  }
  if (command && draft) {
    if (command.availability === "disabled") return {
      kind: "blocked",
      reason: command.disabledReason ?? (zh ? `/${draft.name} 在当前会话中不可用。` : `/${draft.name} is unavailable in this session.`),
    };
    const args = slashArguments(peeled.snapshot.text, draft.end);
    const problem = argumentProblem(command, args, zh);
    if (problem) return { kind: "blocked", reason: problem };
    const references = peeled.snapshot.doc.nodes.filter(node => node.type === "chip");
    if (command.ui === "annotations" || command.acceptsPrompt) {
      return { kind: "execute", command, args, prompt: stripLeadingSlashCommand(peeled.snapshot, draft.name) };
    }
    const control = isModeControlArgs(command, draft.args);
    if (control && command.name === "goal") {
      const task = goalTask(command, stripLeadingSlashCommand(peeled.snapshot, draft.name));
      if (task) return task;
    }
    const consumesPrompt = command.select === "chip" && !control;
    if (references.length && (command.typed?.name === "btw.ask" || command.side)) {
      const question = sideQuestionInput(peeled.snapshot.doc, zh);
      if ("error" in question) return { kind: "blocked", reason: question.error };
      return { kind: "execute", command, args: slashArguments(question.text, draft.end), images: question.images };
    }
    if (references.length && command.typed?.name === "queue.enqueue") {
      return { kind: "follow-up", snapshot: stripLeadingSlashCommand(peeled.snapshot, draft.name) };
    }
    if (references.length && !consumesPrompt) {
      return { kind: "blocked", reason: zh ? "请先移除附件，再执行此指令。" : "Remove attachments to run this command." };
    }
    if (command.select === "chip") {
      if (control) {
        return { kind: "execute", command, args };
      }
      const next = stripLeadingSlashCommand(peeled.snapshot, draft.name);
      const apply = [...chipApplies.filter(item => item.command.name !== command.name), modeApply(command, next.text.trim())];
      if (snapshotIsEmpty(next)) return { kind: "execute", command, args: "" };
      return { kind: "apply-then-prompt", apply, snapshot: next };
    }

    return { kind: "execute", command, args };
  }

  if (chipApplies.length > 0) {
    if (snapshotIsEmpty(peeled.snapshot)) {
      const last = chipApplies[chipApplies.length - 1];
      if (last && chipApplies.length === 1) return { kind: "execute", command: last.command, args: "" };
    }
    return { kind: "apply-then-prompt", apply: chipApplies, snapshot: peeled.snapshot };
  }

  return { kind: "prompt", snapshot: peeled.snapshot };
}

/**
 * `/btw`, `/settings`, `/compact` and other slash-only sends. These must not
 * wait on `promptChannelReady`: preview mode has no live prompt channel, and
 * BTW is a side channel that has to run while the main turn is streaming.
 */
export function composerSlashExecute(
  snapshot: ComposerSnapshot,
  catalog: readonly StudioSlashCommand[] | undefined,
  zh: boolean,
  draftCanStart?: boolean,
): Extract<SlashSendPlan, { kind: "execute" }> | undefined {
  const plan = planComposerSend(snapshot, catalog, zh, draftCanStart);
  return plan.kind === "execute" ? plan : undefined;
}
