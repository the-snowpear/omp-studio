import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import { contractFixtures } from "@omp-studio/testkit";
import type { OperatorCommandManifest, OperatorCommandManifestEntry } from "@omp-studio/studio-protocol";
import type { ClientCommandRequest, ClientEvent, ClientTransport, CommandName, StudioClient } from "@omp-studio/client-contract";
import { CapabilitiesPage } from "./CapabilitiesPage";
import type { StudioSlashCommand } from "./composer/commands";
import { executeSlashCommand, type SlashExecution } from "./composer/executeSlash";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
});

const clients: StudioClientImpl[] = [];
afterEach(async () => {
  cleanup();
  for (const client of clients.splice(0)) await client.close();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function entry(overrides: Partial<OperatorCommandManifestEntry> = {}): OperatorCommandManifestEntry {
  return {
    id: "skill.only", name: "only", aliases: [], description: "Runtime-only command", source: "skill",
    implementation: "headless-handle", interactionKinds: [], presentation: "native", availability: "available",
    risk: "normal", effect: "read", contractTestId: "test.only", ...overrides,
  };
}

function manifest(commands: OperatorCommandManifestEntry[]): OperatorCommandManifest {
  return { generatedAt: "2026-08-23T00:00:00.000Z", upstreamCommit: "test", hash: "test", commands, unclassifiedBuiltins: [] };
}

function createClient(commandManifest: OperatorCommandManifest) {
  const bootstrap = structuredClone(contractFixtures.bootstrap);
  const listeners = new Set<(event: ClientEvent) => void>();
  let cursor = 0;
  const query = vi.fn(async (request: { queryName: string }) => {
    const result = request.queryName === "commands.getManifest" ? commandManifest
      : request.queryName === "skills.get" ? { skills: [], plugins: [], warnings: [], generatedAt: commandManifest.generatedAt }
        : { servers: [], warnings: [], generatedAt: commandManifest.generatedAt };
    return { ok: true, queryName: request.queryName, result } as never;
  });
  const calls: ClientCommandRequest<CommandName>[] = [];
  const transport: ClientTransport = {
    bootstrap: async () => ({ ...bootstrap, cursor: "0" as never }), query,
    command: async request => {
      calls.push(request);
      return { commandName: request.commandName, requestId: request.requestId, status: "accepted", acceptedAt: new Date().toISOString() };
    },
    subscribe: (_scope, listener) => { listeners.add(listener); return () => listeners.delete(listener); },
    close: async () => { listeners.clear(); },
  };
  const client = new StudioClientImpl(transport);
  clients.push(client);
  return {
    client, query, calls,
    complete(failure?: string) {
      const request = calls.at(-1)!;
      const receipt = {
        requestId: request.requestId, commandName: request.commandName, observedAt: new Date().toISOString(),
        ...(failure ? { status: "failed", error: { code: "INTERNAL_ERROR", message: failure } } : { status: "completed", result: { snapshot: bootstrap.snapshot, output: ["Native command completed"], result: {} } }),
      };
      const event = { kind: "command.receipt", authorityEpoch: bootstrap.authority.authorityEpoch, cursor: String(++cursor), occurredAt: new Date().toISOString(), receipt } as ClientEvent;
      for (const listener of listeners) listener(event);
    },
  };
}

function executor(client: StudioClient, onPinCompleted: () => Promise<void> = async () => undefined) {
  const context: SlashExecution = {
    client, preview: false, sessionId: contractFixtures.bootstrap.snapshot?.sessionId, zh: true,
    onConfirmDestructive: () => true,
    onUnavailable: () => undefined,
    onNativeUi: () => undefined,
    onBtw: async () => false,
    onPreview: () => false,
    onTyped: async () => false,
    onCommit: () => undefined,
    onPinCompleted,
    onCompactPending: () => undefined,
    isCompactCancelled: () => false,
    onCompactCancelled: () => undefined,
    onCompactComplete: () => undefined,
    onInvokeOutcome: () => true,
    onInvokeError: () => undefined,
    onBindError: () => undefined,
  };
  return (command: StudioSlashCommand, args: string) => executeSlashCommand(command, args, context);
}

function renderPage(preview: boolean, client: StudioClient, onRunSlash?: (command: StudioSlashCommand, args: string) => Promise<boolean>) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, preview ? "1" : "0");
  render(
    <I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
      <CapabilitiesPage client={client} {...(onRunSlash === undefined ? {} : { onRunSlash })} />
    </PreviewModeProvider></I18nProvider>,
  );
}

async function runRow(name: string) {
  fireEvent.click(screen.getByRole("tab", { name: /Slash Commands/ }));
  const row = await waitFor(() => {
    const row = document.querySelector<HTMLElement>(`[data-name="/${name}"]`);
    expect(row).not.toBeNull();
    return row!;
  });
  fireEvent.click(within(row).getByRole("button", { name: "执行" }));
}

describe("CapabilitiesPage command manifest", () => {
  it("renders only Runtime manifest commands and executes dynamic commands through the shared executor", async () => {
    const harness = createClient(manifest([entry(), entry({ id: "extension.review", name: "review", source: "extension", description: "Extension command" })]));
    renderPage(false, harness.client, executor(harness.client));
    expect(harness.query).not.toHaveBeenCalledWith({ queryName: "commands.getManifest", input: {} });
    await runRow("only");
    expect(harness.query).toHaveBeenCalledWith({ queryName: "commands.getManifest", input: {} });
    expect(screen.getByText("/review")).toBeTruthy();
    expect(screen.queryByText("/compact")).toBeNull();
    await waitFor(() => expect(harness.calls).toHaveLength(1));
    expect(harness.calls[0]).toMatchObject({ commandName: "operator.invoke", input: { commandId: "skill.only" } });
    await act(async () => { harness.complete(); });
  });

  it.each([false, true])("runs the shared pin completion callback only after a successful authoritative receipt (failed=%s)", async failed => {
    const harness = createClient(manifest([entry({ id: "builtin.pin", name: "pin", source: "builtin" })]));
    const onPinCompleted = vi.fn(async () => undefined);
    renderPage(false, harness.client, executor(harness.client, onPinCompleted));
    await runRow("pin");
    await waitFor(() => expect(harness.calls).toHaveLength(1));
    expect(harness.calls[0]).toMatchObject({ commandName: "operator.invoke", input: { commandId: "builtin.pin" } });
    expect(onPinCompleted).not.toHaveBeenCalled();
    await act(async () => { harness.complete(failed ? "Native pin failed" : undefined); });
    expect(onPinCompleted).toHaveBeenCalledTimes(failed ? 0 : 1);
  });

  it("runs bare compact and commit but keeps required Runtime arguments in the composer", async () => {
    const harness = createClient(manifest([
      entry({ id: "builtin.compact", name: "compact" }),
      entry({ id: "builtin.commit", name: "commit" }),
      entry({ id: "builtin.move", name: "move", argumentSchema: { type: "string", hint: "[<path>]" } }),
      entry({ id: "studio.session-title.ensure", name: "session-title.ensure", argumentSchema: { type: "string", hint: "Session title" } }),
      entry({ id: "extension.review", name: "review", source: "extension", argumentSchema: { type: "string" } }),
    ]));
    renderPage(false, harness.client, executor(harness.client));
    await runRow("compact");
    await waitFor(() => expect(harness.calls).toHaveLength(1));
    await act(async () => { harness.complete(); });
    await runRow("commit");
    await waitFor(() => expect(harness.calls).toHaveLength(2));
    await act(async () => { harness.complete(); });
    expect(harness.calls.map(request => [request.commandName, request.input]))
      .toEqual([["operator.invoke", { commandId: "builtin.compact" }], ["operator.invoke", { commandId: "builtin.commit" }]]);
    // Move can now run without a path and opens the native directory picker.
    const move = document.querySelector<HTMLElement>('[data-name="/move"]')!;
    expect(within(move).getByRole<HTMLButtonElement>("button", { name: "执行" }).disabled).toBe(false);
    for (const name of ["session-title.ensure", "review"]) {
      const row = document.querySelector<HTMLElement>(`[data-name="/${name}"]`)!;
      const run = within(row).getByRole<HTMLButtonElement>("button", { name: "执行" });
      expect(run.disabled).toBe(true);
      fireEvent.click(run);
    }
    expect(harness.calls).toHaveLength(2);
  });

  it("keeps preview fixtures and does not query or invoke the Runtime", async () => {
    const harness = createClient(manifest([entry()]));
    renderPage(true, harness.client, executor(harness.client));
    await runRow("compact");
    expect(screen.getByText("/compact")).toBeTruthy();
    expect(harness.query).not.toHaveBeenCalled();
    expect(harness.calls).toHaveLength(0);
  });

  it("prepares a cold session only when a Runtime-backed slash command actually runs", async () => {
    const { visibleSlashCatalog } = await import("./composer/commands");
    const catalog = visibleSlashCatalog(false);
    const byName = (name: string) => catalog.find(item => item.name === name)!;
    const harness = createClient(manifest([]));
    const prepareSession = vi.fn(async () => undefined);
    let confirmed = false;
    const context: SlashExecution = {
      client: harness.client,
      preview: false,
      prepareSession,
      zh: false,
      onConfirmDestructive: () => confirmed,
      onUnavailable: () => undefined,
      onNativeUi: () => undefined,
      onBtw: async () => true,
      onPreview: () => false,
      onTyped: async () => true,
      onCommit: () => undefined,
      onPinCompleted: async () => undefined,
      onCompactPending: () => undefined,
      isCompactCancelled: () => false,
      onCompactCancelled: () => undefined,
      onCompactComplete: () => undefined,
      onInvokeOutcome: () => true,
      onInvokeError: () => undefined,
      onBindError: () => undefined,
    };

    expect(await executeSlashCommand(byName("clear"), "", context)).toBe(false);
    expect(await executeSlashCommand(byName("delete"), "", context)).toBe(false);
    expect(await executeSlashCommand(byName("new"), "", context)).toBe(true);
    expect(await executeSlashCommand(byName("btw"), "", context)).toBe(true);
    expect(prepareSession).not.toHaveBeenCalled();

    expect(await executeSlashCommand(byName("btw"), "what changed?", context)).toBe(true);
    expect(prepareSession).toHaveBeenCalledTimes(1);

    confirmed = true;
    expect(await executeSlashCommand(byName("clear"), "", context)).toBe(true);
    expect(prepareSession).toHaveBeenCalledTimes(2);
  });
});
