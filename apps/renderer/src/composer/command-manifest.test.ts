import { describe, expect, it, vi } from "vitest";
import { executeSlashCommand, type SlashExecution } from "./executeSlash";
import type { OperatorCommandManifest, OperatorCommandManifestEntry } from "@omp-studio/studio-protocol";
import {
  composerSlashCatalog,
  composerSlashExecute,
  mergeSlashCatalogWithManifest,
  planComposerSend,
  resolveSlashExecute,
  visibleSlashCatalog,
} from "./commands";
import { snapshotFromText } from "./serialize";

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
  it("uses the static catalog only when the manifest is unavailable", () => {
    const fallback = mergeSlashCatalogWithManifest();
    expect(fallback.some((command) => command.name === "compact")).toBe(true);
    expect(fallback.length).toBe(visibleSlashCatalog().length);

    const runtime = mergeSlashCatalogWithManifest(manifest([entry({ id: "skill.only", name: "only", source: "skill" })]));
    expect(runtime.map((command) => command.name)).toEqual(["only"]);
    expect(runtime.some((command) => command.name === "compact")).toBe(false);
  });

  it("routes schedule and sampling through typed operations even when the native command requires a terminal", () => {
    const [schedule, sampling] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.schedule", name: "schedule", presentation: "terminal" }),
      entry({ id: "builtin.sampling", name: "sampling", presentation: "terminal" }),
    ]));
    expect(schedule?.availability).toBe("available");
    expect(resolveSlashExecute(schedule!, "10m /a plain-text prompt")).toEqual({ kind: "typed", name: "session.schedule.add", input: { when: "10m", text: "/a plain-text prompt" } });
    expect(resolveSlashExecute(schedule!, "")).toEqual({ kind: "native-ui", ui: "scheduled-prompts" });
    expect(resolveSlashExecute(schedule!, "list")).toEqual({ kind: "native-ui", ui: "scheduled-prompts" });
    expect(resolveSlashExecute(schedule!, "cancel #7")).toEqual({ kind: "typed", name: "session.schedule.cancel", input: { id: 7 } });
    expect(resolveSlashExecute(schedule!, "cancel all")).toEqual({ kind: "typed", name: "session.schedule.cancelAll", input: {} });
    expect(resolveSlashExecute(sampling!, "top_p default")).toEqual({ kind: "typed", name: "session.sampling.set", input: { parameter: "topP", value: null } });
    expect(resolveSlashExecute(sampling!, "temperature 0.4")).toEqual({ kind: "typed", name: "session.sampling.set", input: { parameter: "temperature", value: 0.4 } });
    expect(resolveSlashExecute(sampling!, "")).toEqual({ kind: "native-ui", ui: "model-picker" });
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
  });

  it.each([
    ["sampling", "abc"],
    ["sampling", "temperature abc"],
    ["sampling", "top_p Infinity"],
    ["sampling", "temperature 1e309"],
    ["schedule", "cancel foo"],
    ["schedule", "cancel Infinity"],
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
    const context = { client: { bootstrap }, preview: false, sessionId: "caller-session", onSchedule } as unknown as SlashExecution;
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
    ]));

    expect(commands.map((command) => command.name)).toEqual(["audit", "review", "release", "deploy"]);
    expect(commands.map((command) => command.source)).toEqual(["skill", "extension", "prompt-template", "file-command"]);
    expect(resolveSlashExecute(commands[0]!, "--strict")).toEqual({
      kind: "invoke",
      commandId: "skill.audit",
      arguments: "--strict",
    });
    expect(resolveSlashExecute(commands[1]!, "--owner luna")).toEqual({
      kind: "invoke",
      commandId: "extension.review",
      arguments: "--owner luna",
    });
    expect(resolveSlashExecute(commands[3]!, "--dry-run")).toEqual({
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
    ]));

    expect(commands[0]).toMatchObject({ name: "model", description: "Runtime model", select: "native-ui", ui: "model-picker", invokeId: "builtin.model" });
    expect(commands[1]).toMatchObject({ name: "pause", select: "run-now", typed: { name: "runtime.pause" }, invokeId: "runtime.pause" });
    expect(commands[2]).toMatchObject({ name: "missing", availability: "disabled", disabledReason: "Runtime 已阻止此指令" });
  });

  it("does not let dynamic names shadow builtin native or typed mappings", () => {
    const commands = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "skill.model", name: "model", source: "skill" }),
      entry({ id: "extension.plan", name: "plan", source: "extension" }),
    ]));

    expect(commands[0]).toMatchObject({ name: "model", select: "run-now", invokeId: "skill.model" });
    expect(commands[1]).toMatchObject({ name: "plan", select: "run-now", invokeId: "extension.plan" });
    expect(resolveSlashExecute(commands[0]!, "")).toEqual({ kind: "invoke", commandId: "skill.model", arguments: "" });
    expect(resolveSlashExecute(commands[1]!, "")).toEqual({ kind: "invoke", commandId: "extension.plan", arguments: "" });
  });

  it("fails closed for terminal-only commands without a local mapping", () => {
    const [terminal] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.shell", name: "shell", presentation: "terminal" }),
    ]));
    expect(terminal).toMatchObject({ availability: "disabled" });
    expect(resolveSlashExecute(terminal!, "")).toEqual({ kind: "none" });
  });

  it("keeps a chip mapping executable instead of turning it into a no-op", () => {
    const [fast] = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "builtin.fast", name: "fast", source: "builtin" }),
    ]));
    expect(fast).toMatchObject({ select: "chip", typed: { name: "session.fast.set" } });
    expect(resolveSlashExecute(fast!, "")).toEqual({ kind: "typed", name: "session.fast.set", input: { enabled: true } });
  });

  it("uses the explicit catalog through planning and slash readiness", () => {
    const runtime = mergeSlashCatalogWithManifest(manifest([
      entry({ id: "skill.dynamic", name: "dynamic", source: "skill" }),
    ]));
    const dynamic = snapshotFromText("/dynamic");
    expect(planComposerSend(dynamic, runtime)).toMatchObject({ kind: "execute", command: { invokeId: "skill.dynamic" }, args: "" });
    expect(composerSlashExecute(dynamic, runtime)).toMatchObject({ kind: "execute", command: { invokeId: "skill.dynamic" } });

    const removedBuiltin = snapshotFromText("/compact");
    expect(planComposerSend(removedBuiltin, runtime).kind).toBe("prompt");
    expect(composerSlashExecute(removedBuiltin, runtime)).toBeUndefined();

    const previewCatalog = mergeSlashCatalogWithManifest();
    expect(composerSlashExecute(removedBuiltin, previewCatalog)?.command.name).toBe("compact");
  });
});

it("bare /btw is executable so it opens history without a model prompt", () => {
  const command = visibleSlashCatalog().find(item => item.name === "btw")!;
  expect(command.select).toBe("run-now");
  expect(resolveSlashExecute(command, "")).toEqual({ kind: "typed", name: "btw.ask", input: { question: "" } });
});

it("opens session files even when the Runtime advertises no local command", () => {
  const catalog = composerSlashCatalog(manifest([entry()]));
  expect(catalog.map(command => command.name)).toEqual(["local", "test"]);
  expect(composerSlashExecute(snapshotFromText("/local"), catalog)?.command.ui).toBe("local-files");
  expect(composerSlashExecute(snapshotFromText("/local review notes.md"), catalog))
    .toMatchObject({ kind: "execute", command: { name: "local", ui: "local-files" }, args: "review notes.md" });
});
