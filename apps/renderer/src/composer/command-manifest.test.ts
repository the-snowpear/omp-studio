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
import { annotationCommand } from "../annotations/annotationCommand";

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
  it("keeps retired Wrapped out of preview and legacy Runtime menus without hiding stats or project commands", () => {
    const legacy = manifest([
      entry({ id: "builtin.wrapped", name: "wrapped", presentation: "terminal" }),
      entry({ id: "builtin.stats", name: "stats" }),
    ]);
    for (const zh of [true, false]) {
      for (const catalog of [visibleSlashCatalog(zh), mergeSlashCatalogWithManifest(legacy, zh), composerSlashCatalog(legacy, zh)]) {
        expect(catalog.some(command => command.name === "wrapped")).toBe(false);
        expect(planComposerSend(snapshotFromText("/wrapped 2025"), catalog, zh).kind).toBe("blocked");
        expect(composerSlashExecute(snapshotFromText("/stats"), catalog, zh)?.command.name).toBe("stats");
      }
    }
    const custom = entry({ id: "file-command.wrapped", name: "wrapped", source: "file-command" });
    const catalog = composerSlashCatalog(manifest([custom]), false);
    expect(composerSlashExecute(snapshotFromText("/wrapped"), catalog, false)?.command.invokeId).toBe(custom.id);
  });

  it.each([
    ["/fast ultra", { kind: "invoke", commandId: "builtin.fast", arguments: "ultra" }],
    ["/prewalk off", { kind: "typed", name: "session.prewalk.disarm" }],
    ["/prewalk restart", { kind: "typed", name: "session.prewalk.restart" }],
    ["/prewalk restart x/a x/b", { kind: "invoke", commandId: "builtin.prewalk", arguments: "restart x/a x/b" }],
    ["/prewalk x/a", { kind: "invoke", commandId: "builtin.prewalk", arguments: "x/a" }],
    ["/ultrafast on", { kind: "invoke", commandId: "builtin.ultrafast", arguments: "on" }],
    ["/jobs full", { kind: "invoke", commandId: "builtin.jobs", arguments: "full" }],
  ] as const)("runs %s as a control without submitting its arguments to the model", (text, expected) => {
    const name = text.slice(1).split(" ")[0]!;
    const catalog = composerSlashCatalog(manifest([entry({ id: "builtin." + name, name })]), true);
    const plan = composerSlashExecute(snapshotFromText(text), catalog, true)!;
    expect(resolveSlashExecute(plan.command, plan.args, true)).toMatchObject(expected);
  });

  it.each([["hub", "agent-hub"], ["git", "git-panel"], ["skills", "skills-drawer"], ["live", "live-audio"]])(
    "routes /%s to its desktop panel without invoking terminal handlers",
    (name, ui) => {
      const catalog = composerSlashCatalog(manifest([entry({ id: "builtin." + name, name, presentation: "terminal" })]), true);
      const plan = composerSlashExecute(snapshotFromText("/" + name), catalog, true)!;
      expect(resolveSlashExecute(plan.command, plan.args, true)).toEqual({ kind: "native-ui", ui });
    },
  );

  it.each(["/copy code", "/copy cmd", "/copy local", "/copy url", "/open link"])("keeps %s on the desktop", text => {
    const name = text.slice(1).split(" ")[0]!;
    const catalog = composerSlashCatalog(manifest([entry({ id: "builtin." + name, name, presentation: "terminal" })]), false);
    const plan = composerSlashExecute(snapshotFromText(text), catalog, false)!;
    expect(resolveSlashExecute(plan.command, plan.args, false)).toEqual({ kind: "native-ui", ui: "conversation-" + name });
    expect(resolveSlashExecute(plan.command, "unknown", false).kind).toBe("error");
  });

  it("hands the bundled annotation overlay to Studio with the review focus and image still in the draft", () => {
    const descriptor = entry({ id: "prompt-template.annotate", name: "annotate", source: "prompt-template",
      argumentSchema: { type: "string", editor: "annotations" } });
    const catalog = composerSlashCatalog(manifest([descriptor]), false);
    const image = { type: "image" as const, mimeType: "image/png" as const, data: "aW1n" };
    const plan = planComposerSend(snapshotFromDoc({ nodes: [
      { type: "text", value: "/annotate code-review focus on stability " },
      { type: "chip", chip: { id: "input", kind: "image", label: "Img1", image } },
    ] }), catalog, false);
    expect(plan).toMatchObject({ kind: "execute", command: { ui: "annotations" } });
    if (plan.kind !== "execute" || !plan.prompt) throw new Error("missing annotation draft");
    expect(annotationCommand(plan.prompt, () => undefined, false)).toMatchObject({
      source: { kind: "diff" }, draft: { text: "focus on stability [图1]", images: [image] },
    });
    const custom = mergeSlashCatalogWithManifest(manifest([{ ...descriptor, argumentSchema: { type: "string", richText: true } }]), false)[0]!;
    expect(resolveSlashExecute(custom, "code-review", false)).toMatchObject({ kind: "invoke", commandId: descriptor.id });
  });

  it("distinguishes session selection, matching literal quotes, and file paths for annotation", () => {
    const parse = (arg: string) => annotationCommand(snapshotFromText(arg), () => undefined, false);
    expect(parse("session")).toMatchObject({ pickSession: true });
    expect(parse(`'Keep "both" quotes'`)).toMatchObject({ source: { kind: "quote", text: 'Keep "both" quotes' } });
    expect(parse(`"Look at this"`)).toMatchObject({ source: { kind: "quote", text: "Look at this" } });
    expect(parse("a file.md")).toMatchObject({ source: { kind: "file", path: "a file.md" } });
  });

  it("keeps a Fast control out of model input even after chip completion or an attachment", () => {
    const chip = { type: "chip", chip: { id: "fast", kind: "mode", label: "fast", name: "fast" } } as const;
    const args = { type: "text", value: " ultra" } as const;
    const image = { type: "chip", chip: { id: "picture", kind: "image", label: "Img1",
      image: { type: "image", mimeType: "image/png", data: "YWJj" } } } as const;
    const plan = planComposerSend(snapshotFromDoc({ nodes: [chip, args] }), undefined, false);
    expect(plan).toMatchObject({ kind: "execute", command: { name: "fast" }, args: "ultra" });
    expect(planComposerSend(snapshotFromDoc({ nodes: [chip, args, image] }), undefined, false).kind).toBe("blocked");
    expect(planComposerSend(snapshotFromDoc({ nodes: [{ type: "text", value: "/fast ultra" }, image] }), undefined, false).kind).toBe("blocked");
    expect(planComposerSend(snapshotFromDoc({ nodes: [{ type: "text", value: "/prewalk" }, image] }), undefined, false).kind).toBe("blocked");
    expect(planComposerSend(snapshotFromDoc({ nodes: [chip, { type: "text", value: "review " }, image] }), undefined, false))
      .toMatchObject({ kind: "apply-then-prompt", snapshot: { images: [image.chip.image] } });
  });

  it("reads /fast status for this session without running a toggle or calling the model", async () => {
    const query = vi.fn(async () => ({ selected: "fast", preferred: "ultrafast" }));
    const command = vi.fn();
    const onStatus = vi.fn();
    const plan = composerSlashExecute(snapshotFromText("/fast status"), undefined, false)!;
    const getState = () => ({ connection: { capabilityManifest: { capabilities: [{ id: "runtime.views.workbenchRead", grade: "native" }] } } });
    const ok = await executeSlashCommand(plan.command, plan.args, {
      client: { getState, query, command }, preview: false, zh: false, sessionId: "active", onStatus, onInvokeError: vi.fn(),
    } as unknown as SlashExecution);
    expect(ok).toBe(true);
    expect(command).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledWith("session.speed.get", { sessionId: "active" });
    expect(onStatus).toHaveBeenCalledWith(expect.stringMatching(/Fast.*Ultrafast/));
  });

  it.each(["/fast on the next file", "/fast off and rerun", "/goal drop the last step", "/goal budget", "/goal set"])(
    "does not discard the trailing text or silently change state for %s", text => {
      const plan = composerSlashExecute(snapshotFromText(text), undefined, false)!;
      expect(resolveSlashExecute(plan.command, plan.args, false)).toMatchObject({ kind: "error" });
    },
  );

  it("submits the explicit goal objective as one turn with its attachments, including the menu chip form", () => {
    const image = { type: "chip", chip: { kind: "image", label: "图1", id: "pic", image: { type: "image", data: "YWJj", mimeType: "image/png" } } } as const;
    const mode = { type: "chip", chip: { kind: "mode", id: "mode", name: "goal", label: "/goal" } } as const;
    for (const prefix of [[{ type: "text" as const, value: "/goal SET compare " }], [mode, { type: "text" as const, value: "set compare " }]]) {
      const plan = planComposerSend(snapshotFromDoc({ nodes: [...prefix, image] }), undefined, false);
      expect(plan).toMatchObject({ kind: "apply-then-prompt", setGoal: true, apply: [{ command: { name: "goal" } }], snapshot: { images: [image.chip.image] } });
      if (plan.kind === "apply-then-prompt") expect(plan.snapshot.text).toMatch(/^compare /);
    }
    expect(planComposerSend(snapshotFromText("/goal continue"), undefined, false)).not.toHaveProperty("setGoal");
  });

  it("requires confirmation to drop a goal and only removes a budget on an explicit off", async () => {
    const goal = visibleSlashCatalog(false).find(item => item.name === "goal")!;
    const onTyped = vi.fn(async () => true);
    const onConfirmDestructive = vi.fn(() => false);
    const context = { preview: false, zh: false, sessionId: "active", onTyped, onConfirmDestructive } as unknown as SlashExecution;
    expect(await executeSlashCommand(goal, "drop", context)).toBe(false);
    expect(onConfirmDestructive).toHaveBeenCalledOnce();
    expect(onTyped).not.toHaveBeenCalled();
    expect(await executeSlashCommand(goal, "budget off", context)).toBe(true);
    expect(onTyped).toHaveBeenCalledWith(expect.objectContaining({ name: "goal.setBudget", input: {} }));
  });

  it("reports the goal and actual budget usage from the native show receipt", async () => {
    const command = vi.fn(async () => ({ requestId: "show" }));
    const onStatus = vi.fn();
    const goal = visibleSlashCatalog(true).find(item => item.name === "goal")!;
    const getState = () => ({ commands: { show: {
      commandName: "goal.show", requestId: "show", status: "completed",
      result: { goal: { status: "paused", objective: "Release notes", tokensUsed: 50, tokenBudget: 300 } },
    } } });
    const context = { client: { command, getState }, preview: false, zh: true, sessionId: "active", onStatus } as unknown as SlashExecution;
    expect(await executeSlashCommand(goal, "show", context)).toBe(true);
    expect(command).toHaveBeenCalledWith("goal.show", {});
    expect(onStatus).toHaveBeenCalledWith(expect.stringMatching(/已暂停.*50.*300.*Release notes/));
  });

  it("does not mistake an ordinary Fast task for a control", () => {
    expect(planComposerSend(snapshotFromText("/fast review this change"), undefined, false)).toMatchObject({
      kind: "apply-then-prompt", snapshot: { text: "review this change" },
    });
  });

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

  it("passes disk and clipboard images in order to BTW instead of a path the side turn cannot expand", () => {
    const image = (id: string, path?: string) => ({
      type: "chip" as const, chip: { id, kind: "image" as const, label: id, ...(path && { path }),
        image: { type: "image" as const, mimeType: "image/png" as const, data: id } },
    });
    const question = snapshotFromDoc({ nodes: [
      { type: "text", value: "/btw compare " }, image("YQ==", "photos/first.png"), { type: "text", value: " " }, image("Yg=="),
    ] });
    expect(planComposerSend(question, undefined, false)).toMatchObject({
      kind: "execute", args: "compare [图1] [图2]", images: [{ data: "YQ==" }, { data: "Yg==" }],
    });
    expect(question.text).toBe("/btw compare @photos/first.png [图1]");
  });

  it("keeps dynamic command attachments as a typed document only on a supporting Runtime", () => {
    const draft = snapshotFromDoc({ nodes: [
      { type: "text", value: "/review explain " },
      { type: "chip", chip: { id: "image", kind: "image", label: "Img1", image: { type: "image", data: "YWJj", mimeType: "image/png" } } },
    ] });
    const commands = (richText: boolean) => composerSlashCatalog(manifest([entry({
      id: "prompt-template.review", source: "prompt-template", name: "review",
      argumentSchema: { type: "string", richText },
    })]), false);
    expect(planComposerSend(draft, commands(false), false)).toMatchObject({ kind: "blocked" });
    expect(planComposerSend(draft, commands(true), false)).toMatchObject({
      kind: "execute", prompt: { images: [{ data: "YWJj" }], doc: { nodes: [
        { type: "text", value: "explain " }, { type: "chip", chip: { id: "image" } },
      ] } },
    });
  });

  it.each(["steer", "followUp"] as const)("delivers typed text-only rewrites with %s behavior", async streamingBehavior => {
    const catalog = composerSlashCatalog(manifest([entry({
      id: "file-command.explain", source: "file-command", name: "explain", argumentSchema: { type: "string", richText: true },
    })]), false);
    const plan = composerSlashExecute(snapshotFromText("/explain ::aside"), catalog, false)!;
    expect(plan.prompt?.text).toBe("::aside");
    const command = vi.fn(async () => ({ requestId: "rewrite" }));
    const getState = () => ({ commands: { rewrite: {
      commandName: "operator.invoke", requestId: "rewrite", status: "completed", result: { output: [], result: {} },
    } } });
    const context = {
      client: { getState, command }, sessionId: "active", zh: false, preview: false, onStatus: vi.fn(),
      commandPrompt: { input: { text: plan.prompt!.text }, session: () => "active", streamingBehavior },
    } as unknown as SlashExecution;
    expect(await executeSlashCommand(plan.command, plan.args, context)).toBe(true);
    expect(command).toHaveBeenCalledWith("operator.invoke", {
      commandId: "file-command.explain", prompt: { sessionId: "active", richText: ["::aside"], streamingBehavior },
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
    ["sampling", "top_k reset later"],
    ["sampling", "top_p 0.6 unexpected"],
    ["sampling", "unavailable 2"],
    ["sampling", "top_k 0xff"],
    ["schedule", "cancel all except #3"],
    ["schedule", "cancel #7 #8"],
    ["schedule", "cancel 0x10"],
    ["schedule", "2h"],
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

  it("reads one sampling override without writing or prompting, and accepts native parameter aliases", async () => {
    const sampling = visibleSlashCatalog(false).find(row => row.name === "sampling")!;
    const query = vi.fn(async () => ({ topP: { effective: 0, inherited: null, authored: 0 } }));
    const command = vi.fn();
    const onStatus = vi.fn();
    const getState = () => ({ connection: { capabilityManifest: { capabilities: [{ id: "runtime.views.workbenchRead", version: 1, grade: "stable" }] } } });
    const context = { client: { getState, query, command }, sessionId: "active", preview: false, zh: false, onStatus, onBindError: vi.fn() } as unknown as SlashExecution;
    expect(await executeSlashCommand(sampling, "top_p", context)).toBe(true);
    expect(query).toHaveBeenCalledWith("session.sampling.get", { sessionId: "active" });
    expect(onStatus).toHaveBeenCalledWith("top_p = 0");
    expect(command).not.toHaveBeenCalled();
    expect(resolveSlashExecute(sampling, "topK DEFAULT", false)).toMatchObject({ name: "session.sampling.set", input: { parameter: "topK", value: null } });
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
