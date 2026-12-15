import { describe, expect, it, vi } from "vitest";
import { executeSlashCommand, type SlashExecution } from "./executeSlash";
import type { OperatorCommandManifest, OperatorCommandManifestEntry } from "@omp-studio/studio-protocol";
import {
  composerSlashCatalog,
  composerSlashExecute,
  isChatSlashCommand,
  mergeSlashCatalogWithManifest,
  planComposerSend,
  resolveSlashExecute,
  visibleSlashCatalog,
} from "./commands";
import { snapshotFromDoc, snapshotFromText } from "./serialize";

function entry(overrides: Partial<OperatorCommandManifestEntry> = {}): OperatorCommandManifestEntry {
  return {
    id: "builtin.test",
    name: "test",
    aliases: [],
    description: "test command",
    source: "builtin",
    implementation: "shared-service",
    interactionKinds: [],
    presentation: "native",
    availability: "available",
    risk: "normal",
    effect: "read",
    contractTestId: "test.contract",
    ...overrides,
  };
}

function manifest(commands: OperatorCommandManifestEntry[]): OperatorCommandManifest {
  return {
    generatedAt: "2026-08-23T00:00:00.000Z",
    upstreamCommit: "test",
    hash: "test",
    commands,
    unclassifiedBuiltins: [],
  };
}

describe("mergeSlashCatalogWithManifest", () => {
  it("protects unsupported attachments while keeping an image in a queue follow-up", () => {
    const withImage = (command: string) => snapshotFromDoc({ nodes: [
      { type: "text", value: "/" + command + " inspect " },
      { type: "chip", chip: { kind: "image", label: "1", id: "picture", image: { type: "image", mimeType: "image/png", data: "YWJj" } } },
    ] });
    expect(planComposerSend(withImage("compact"), undefined, false).kind).toBe("blocked");
    expect(planComposerSend(withImage("queue"), undefined, false)).toMatchObject({
      kind: "follow-up", snapshot: { images: [{ data: "YWJj" }] },
    });
  });

  it("keeps the complete guided objective on the typed route even with a terminal manifest entry", () => {
    const catalog = composerSlashCatalog(manifest([entry({ id: "builtin.guided-goal", name: "guided-goal",
      presentation: "terminal", argumentSchema: { type: "string", hint: "[rough objective]" } })]), true);
    const plan = composerSlashExecute(snapshotFromText("/guided-goal 登录\n保留兼容性"), catalog, true)!;
    expect(resolveSlashExecute(plan.command, plan.args, true)).toEqual({
      kind: "typed", name: "goal.guided.start", input: { initial: "登录\n保留兼容性" },
    });
  });

  it("resolves a registered namespace before parsing arguments", () => {
    const catalog = composerSlashCatalog(manifest([entry({ id: "template.email", name: "template:email",
      source: "prompt-template", argumentSchema: { type: "string" } })]), true);
    expect(planComposerSend(snapshotFromText("/template:email one\ntwo"), catalog, true)).toMatchObject({
      kind: "execute", command: { invokeId: "template.email" }, args: "one\ntwo",
    });
  });

  it.each(["/comapct", "/clear please", "/model one\ntwo", "/settings\nkeep this text"])("preserves %s for correction", text => {
    expect(planComposerSend(snapshotFromText(text), undefined, true).kind).toBe("blocked");
  });

  it.each(["/usr/local/bin", "/etc/hosts", "https://host/clear", "explain /clear", "text\n/compact focus", "/skill:review"])(
    "leaves quoted commands, paths and skills alone: %s", text => {
      expect(planComposerSend(snapshotFromText(text), undefined, false)).toMatchObject({ kind: "prompt", snapshot: { text } });
    });
  it("uses the static catalog only when the manifest is unavailable", () => {
    const fallback = mergeSlashCatalogWithManifest(undefined, true);
    expect(fallback.some((command) => command.name === "compact")).toBe(true);
    expect(fallback.length).toBe(visibleSlashCatalog(true).length);

    const runtime = mergeSlashCatalogWithManifest(manifest([entry({ id: "skill.only", name: "only", source: "skill" })]), true);
    expect(runtime.map((command) => command.name)).toEqual(["only"]);
    expect(runtime.some((command) => command.name === "compact")).toBe(false);
  });

  it("routes schedule and sampling through typed operations even when the native command requires a terminal", () => {
    const [schedule, sampling] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.schedule", name: "schedule", presentation: "terminal" }),
      entry({ id: "builtin.sampling", name: "sampling", presentation: "terminal" }),
    ]), true);
    expect(schedule?.availability).toBe("available");
    expect(resolveSlashExecute(schedule!, "10m /a plain-text prompt", true)).toEqual({ kind: "typed", name: "session.schedule.add", input: { when: "10m", text: "/a plain-text prompt" } });
    expect(resolveSlashExecute(schedule!, "", true)).toEqual({ kind: "native-ui", ui: "scheduled-prompts" });
    expect(resolveSlashExecute(schedule!, "list", true)).toEqual({ kind: "native-ui", ui: "scheduled-prompts" });
    expect(resolveSlashExecute(schedule!, "cancel #7", true)).toEqual({ kind: "typed", name: "session.schedule.cancel", input: { id: 7 } });
    expect(resolveSlashExecute(schedule!, "cancel all", true)).toEqual({ kind: "typed", name: "session.schedule.cancelAll", input: {} });
    expect(resolveSlashExecute(sampling!, "top_p default", true)).toEqual({ kind: "typed", name: "session.sampling.set", input: { parameter: "topP", value: null } });
    expect(resolveSlashExecute(sampling!, "temperature 0.4", true)).toEqual({ kind: "typed", name: "session.sampling.set", input: { parameter: "temperature", value: 0.4 } });
    expect(resolveSlashExecute(sampling!, "", true)).toEqual({ kind: "native-ui", ui: "model-picker" });
    expect(visibleSlashCatalog(true).find(row => row.name === "schedule")?.description).toBe("定时发送纯文本提示词");
    expect(visibleSlashCatalog(false).find(row => row.name === "schedule")?.description).toBe("Schedule a plain-text prompt for later");
  });

  it.each([
    ["schedule", "09:00 preserve plain text", "session.schedule.add", { when: "09:00", text: "preserve plain text" }],
    ["sampling", "temperature 0.4", "session.sampling.set", { parameter: "temperature", value: 0.4 }],
  ] as const)("binds /%s to the caller's session without bootstrap or operator slash invocation", async (name, args, operation, input) => {
    const row = visibleSlashCatalog(false).find(row => row.name === name)!;
    const bootstrap = vi.fn(async () => ({ snapshot: { sessionId: "other-session" } }));
    const command = vi.fn();
    const onTyped = vi.fn(async () => true);
    const context = { client: { bootstrap, command }, preview: false, sessionId: "caller-session", zh: false, onTyped } as unknown as SlashExecution;
    expect(await executeSlashCommand(row, args, context)).toBe(true);
    expect(onTyped).toHaveBeenCalledWith(expect.objectContaining({ name: operation, input: { ...input, sessionId: "caller-session" } }));
    expect(bootstrap).not.toHaveBeenCalled();
    expect(command).not.toHaveBeenCalled();
    const prepareSession = vi.fn(async () => "created-session");
    expect(await executeSlashCommand(row, args, { ...context, sessionId: undefined, prepareSession })).toBe(true);
    expect(onTyped).toHaveBeenLastCalledWith(expect.objectContaining({ name: operation, input: { ...input, sessionId: "created-session" } }));
    expect(prepareSession).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["sampling", "abc"],
    ["sampling", "temperature abc"],
    ["sampling", "top_p Infinity"],
    ["sampling", "temperature 1e309"],
    ["schedule", "cancel foo"],
    ["schedule", "cancel Infinity"],
    ["schedule", "cancel #"],
    ["schedule", "cancel 0"],
    ["schedule", "cancel -1"],
    ["schedule", "cancel 1.5"],
    ["schedule", "cancel 9007199254740992"],
  ])("reports a binding error for /%s %s without sending a reset or cancellation", async (name, args) => {
    const row = visibleSlashCatalog(false).find(row => row.name === name)!;
    const onBindError = vi.fn();
    const onTyped = vi.fn();
    const onSchedule = vi.fn();
    const bootstrap = vi.fn();
    const context = { client: { bootstrap }, preview: false, sessionId: "caller-session", zh: false, onBindError, onTyped, onSchedule } as unknown as SlashExecution;
    expect(await executeSlashCommand(row, args, context)).toBe(false);
    expect(onBindError).toHaveBeenCalledWith(expect.stringContaining(`/${name}`));
    expect(onTyped).not.toHaveBeenCalled();
    expect(onSchedule).not.toHaveBeenCalled();
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it("keeps reset explicit and passes the caller session into the schedule consumer", async () => {
    const sampling = visibleSlashCatalog(false).find(row => row.name === "sampling")!;
    expect(resolveSlashExecute(sampling, "temperature reset", false)).toEqual({ kind: "typed", name: "session.sampling.set", input: { parameter: "temperature", value: null } });
    const schedule = visibleSlashCatalog(false).find(row => row.name === "schedule")!;
    const onSchedule = vi.fn(async () => true);
    const bootstrap = vi.fn();
    const context = { client: { bootstrap }, preview: false, sessionId: "caller-session", zh: false, onSchedule } as unknown as SlashExecution;
    expect(await executeSlashCommand(schedule, "cancel #7", context)).toBe(true);
    expect(onSchedule).toHaveBeenCalledWith(expect.objectContaining({ name: "session.schedule.cancel", input: { id: 7, sessionId: "caller-session" } }));
    expect(bootstrap).not.toHaveBeenCalled();
  });

  it("projects dynamic skill, extension, template, and file commands to operator.invoke", () => {
    const commands = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "skill.audit", name: "audit", source: "skill" }),
      entry({ id: "extension.review", name: "review", source: "extension", argumentSchema: { type: "string" } }),
      entry({ id: "prompt-template.release", name: "release", source: "prompt-template" }),
      entry({ id: "file-command.deploy", name: "deploy", source: "file-command" }),
    ]), true);

    expect(commands.map((command) => command.name)).toEqual(["audit", "review", "release", "deploy"]);
    expect(commands.map((command) => command.source)).toEqual(["skill", "extension", "prompt-template", "file-command"]);
    expect(resolveSlashExecute(commands[0]!, "--strict", true)).toEqual({
      kind: "invoke",
      commandId: "skill.audit",
      arguments: "--strict",
    });
    expect(resolveSlashExecute(commands[1]!, "--owner luna", true)).toEqual({
      kind: "invoke",
      commandId: "extension.review",
      arguments: "--owner luna",
    });
    expect(resolveSlashExecute(commands[3]!, "--dry-run", true)).toEqual({
      kind: "invoke",
      commandId: "file-command.deploy",
      arguments: "--dry-run",
    });
  });

  it("keeps matching native/typed metadata while Runtime controls membership and status", () => {
    const commands = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.model", name: "model", description: "Runtime model", source: "builtin" }),
      entry({ id: "runtime.pause", name: "pause", description: "Runtime pause", source: "builtin" }),
      entry({ id: "builtin.missing", name: "missing", availability: "blocked" }),
    ]), true);

    expect(commands[0]).toMatchObject({ name: "model", description: "Runtime model", select: "native-ui", ui: "model-picker", invokeId: "builtin.model" });
    expect(commands[1]).toMatchObject({ name: "pause", select: "run-now", typed: { name: "runtime.pause" }, invokeId: "runtime.pause" });
    expect(commands[2]).toMatchObject({ name: "missing", availability: "disabled", disabledReason: "Runtime 已阻止此指令" });
  });

  it("does not let dynamic names shadow builtin native or typed mappings", () => {
    const commands = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "skill.model", name: "model", source: "skill" }),
      entry({ id: "extension.plan", name: "plan", source: "extension" }),
    ]), true);

    expect(commands[0]).toMatchObject({ name: "model", select: "run-now", invokeId: "skill.model" });
    expect(commands[1]).toMatchObject({ name: "plan", select: "run-now", invokeId: "extension.plan" });
    expect(resolveSlashExecute(commands[0]!, "", true)).toEqual({ kind: "invoke", commandId: "skill.model", arguments: "" });
    expect(resolveSlashExecute(commands[1]!, "", true)).toEqual({ kind: "invoke", commandId: "extension.plan", arguments: "" });
  });

  it("fails closed for terminal-only commands without a local mapping", () => {
    const [terminal] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.shell", name: "shell", presentation: "terminal" }),
    ]), true);
    expect(terminal).toMatchObject({ availability: "disabled" });
    expect(resolveSlashExecute(terminal!, "", true)).toEqual({ kind: "none" });
  });

  it("keeps a chip mapping executable instead of turning it into a no-op", () => {
    const [fast] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.fast", name: "fast", source: "builtin" }),
    ]), true);
    expect(fast).toMatchObject({ select: "chip", typed: { name: "session.fast.set" } });
    expect(resolveSlashExecute(fast!, "", true)).toEqual({ kind: "typed", name: "session.fast.set", input: { enabled: true } });
  });

  it("uses the explicit catalog through planning and slash readiness", () => {
    const runtime = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "skill.dynamic", name: "dynamic", source: "skill" }),
    ]), true);
    const dynamic = snapshotFromText("/dynamic");
    expect(planComposerSend(dynamic, runtime, true)).toMatchObject({ kind: "execute", command: { invokeId: "skill.dynamic" }, args: "" });
    expect(composerSlashExecute(dynamic, runtime, true)).toMatchObject({ kind: "execute", command: { invokeId: "skill.dynamic" } });

    const removedBuiltin = snapshotFromText("/compact");
    expect(planComposerSend(removedBuiltin, runtime, true).kind).toBe("blocked");
    expect(composerSlashExecute(removedBuiltin, runtime, true)).toBeUndefined();

    const previewCatalog = mergeSlashCatalogWithManifest(undefined, true);
    expect(composerSlashExecute(removedBuiltin, previewCatalog, true)?.command.name).toBe("compact");
  });
});

it("bare /btw is executable so it opens history without a model prompt", () => {
  const command = visibleSlashCatalog(true).find(item => item.name === "btw")!;
  expect(command.select).toBe("run-now");
  expect(resolveSlashExecute(command, "", true)).toEqual({ kind: "typed", name: "btw.ask", input: { question: "" } });
});

it.each([['fork', 'session-fork'], ['branch', 'user-message-branch'], ['rewind', 'session-rewind']] as const)("/%s opens a local confirmation even with an older manifest", async (name, ui) => {
  const catalog = composerSlashCatalog(manifest([]), false);
  const plan = composerSlashExecute(snapshotFromText(`/${name}`), catalog, false)!;
  const onNativeUi = vi.fn(), onTyped = vi.fn(), command = vi.fn();
  expect(await executeSlashCommand(plan.command, plan.args, { client: { command }, preview: false, zh: false, onNativeUi, onTyped } as unknown as SlashExecution)).toBe(true);
  expect(onNativeUi).toHaveBeenCalledWith(ui, undefined); expect(command).not.toHaveBeenCalled(); expect(onTyped).not.toHaveBeenCalled();
});

it("offers startup modes only for a draft without Runtime evidence, not for an identified empty manifest", () => {
  const neutral = { ...manifest([]), upstreamCommit: "" };
  const modes = composerSlashCatalog(neutral, true, true);
  for (const name of ["vibe", "plan", "goal"]) {
    expect(composerSlashExecute(snapshotFromText(`/${name}`), modes, true)?.command.name).toBe(name);
    expect(composerSlashExecute(snapshotFromText(`/${name}`), composerSlashCatalog(manifest([]), true, true), true)).toBeUndefined();
  }
  expect(modes.some(row => row.name === "delete")).toBe(false);
});

it.each(["model", "settings", "help"])("opens the local /%s surface in a cold draft without starting a Runtime", async name => {
  for (const evidence of [undefined, { ...manifest([]), upstreamCommit: "" }]) {
    const plan = composerSlashExecute(snapshotFromText(`/${name}`), composerSlashCatalog(evidence, false, true), false);
    expect(plan?.command.select).toBe("native-ui");
    const prepareSession = vi.fn(), onNativeUi = vi.fn();
    await executeSlashCommand(plan!.command, "", { preview: false, zh: false, fromUnboundDraft: true, prepareSession, onNativeUi } as unknown as SlashExecution);
    expect(onNativeUi).toHaveBeenCalledOnce();
    expect(prepareSession).not.toHaveBeenCalled();
  }
});

it.each(["show", "drop", "pause", "resume", "budget off"])("does not allocate a session for /goal %s when no goal exists", async args => {
  const plan = composerSlashExecute(snapshotFromText(`/goal ${args}`), composerSlashCatalog({ ...manifest([]), upstreamCommit: "" }, false, true), false)!;
  const prepareSession = vi.fn(), onBindError = vi.fn();
  expect(await executeSlashCommand(plan.command, plan.args, { preview: false, zh: false, fromUnboundDraft: true, prepareSession, onBindError } as unknown as SlashExecution)).toBe(false);
  expect(prepareSession).not.toHaveBeenCalled();
  expect(onBindError).toHaveBeenCalledOnce();
});

it("does not enter a provisional mode when the newly attached Runtime blocks it", async () => {
  const cold = composerSlashCatalog({ ...manifest([]), upstreamCommit: "" }, false, true).find(row => row.name === "vibe")!;
  const onTyped = vi.fn(), onUnavailable = vi.fn();
  const query = vi.fn(async (name: string) => name === "capabilities.get"
    ? { capabilities: [{ id: "mode.vibe.enter", grade: "stable" }] }
    : manifest([entry({ id: "builtin.vibe", name: "vibe", availability: "blocked" })]));
  const ok = await executeSlashCommand(cold, "", { client: { query }, fromUnboundDraft: true, preview: false, zh: false,
    prepareSession: async () => "new-session", onTyped, onUnavailable } as unknown as SlashExecution);
  expect(ok).toBe(false);
  expect(onUnavailable).toHaveBeenCalledOnce();
  expect(onTyped).not.toHaveBeenCalled();
});

it("opens session files even when the Runtime advertises no local command", () => {
  const catalog = composerSlashCatalog(manifest([entry()]), true);
  expect(catalog.map(command => command.name)).toEqual(["local", "fork", "rewind", "branch", "test"]);
  expect(composerSlashExecute(snapshotFromText("/local"), catalog, true)?.command.ui).toBe("local-files");
  expect(composerSlashExecute(snapshotFromText("/local review notes.md"), catalog, true))
    .toMatchObject({ kind: "execute", command: { name: "local", ui: "local-files" }, args: "review notes.md" });
});

it("uses only tool-free slash commands and text templates in Chat", () => {
  const runtime = manifest([
    entry({ id: "builtin.plan", name: "plan" }),
    entry({ id: "builtin.compact", name: "compact" }),
    entry({ id: "template.email", name: "template:email", source: "prompt-template" }),
    entry({ id: "skill.model", name: "model", source: "skill" }),
  ]);
  const chat = composerSlashCatalog(runtime, false).filter(isChatSlashCommand);
  expect(chat.map(command => command.name).sort()).toEqual(["branch", "compact", "fork", "rewind", "template:email"]);
  expect(composerSlashCatalog(undefined, false).filter(isChatSlashCommand).some(command => command.aliases.includes("drop"))).toBe(true);
  expect(composerSlashCatalog(runtime, false).some(command => command.name === "plan")).toBe(true);
});

it.each([
  ["/debug request", "request-debug", undefined],
  ["/perf 14", "perf-diagnostics", "14"],
  ["/cd D:/project", "session-move", "D:/project"],
  ["/handoff --local focus", "local-handoff", "focus"],
])("opens %s through the workbench without submitting a prompt", async (text, ui, args) => {
  const catalog = composerSlashCatalog(manifest([]), false, undefined, true);
  const plan = composerSlashExecute(snapshotFromText(text!), catalog, false)!;
  const onNativeUi = vi.fn();
  await executeSlashCommand(plan.command, plan.args, { onNativeUi } as unknown as SlashExecution);
  expect(onNativeUi).toHaveBeenCalledWith(ui, args);
});

it("routes a numbered session secret removal to the active session", async () => {
  const catalog = composerSlashCatalog(manifest([]), false, undefined, true);
  const plan = composerSlashExecute(snapshotFromText("/secrets rm #7"), catalog, false)!;
  const onTyped = vi.fn();
  await executeSlashCommand(plan.command, plan.args, { sessionId: "active", onTyped } as unknown as SlashExecution);
  expect(onTyped).toHaveBeenCalledWith({ name: "secrets.session.remove", input: { sessionId: "active", ref: 7 } });
});
