import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { skillFileId } from "@omp-studio/client-contract";
import type { RuntimeSkillIdentity } from "@omp-studio/studio-protocol";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  CommandReceipt,
  CommandRequestId,
  McpServerRecord,
  SkillRecord,
  StudioClient,
} from "@omp-studio/client-contract";
import type { StudioSlashCommand } from "./composer/commands";
import { CapabilitiesPage } from "./CapabilitiesPage";
import { setCapIntent } from "./pageIntents";
import { getAppSettings, updateAppSettings } from "./settings/appSettings";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";

beforeAll(() => {
  class ResizeObserverStub {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  (globalThis as Record<string, unknown>).ResizeObserver = ResizeObserverStub;
  window.matchMedia = (query: string) =>
    ({
      matches: query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }) as unknown as MediaQueryList;
});

afterEach(() => {
  cleanup();
  window.localStorage.removeItem(PREVIEW_MODE_STORAGE_KEY);
  vi.restoreAllMocks();
});

const T0 = "2026-08-19T00:00:00.000Z";

function skill(name: string, scope: SkillRecord["scope"] = "workspace", path = `/home/x/${name}/SKILL.md`): SkillRecord {
  return {
    fileId: skillFileId(path),
    name,
    desc: `${name} desc`,
    scope,
    sourceKind: "native",
    sourceLabel: "OMP",
    enabled: true,
    hide: false,
  };
}

function mcpServer(overrides: Partial<McpServerRecord> = {}): McpServerRecord {
  return {
    name: "filesystem",
    transport: "stdio",
    enabled: true,
    status: "enabled",
    sourceLabel: "用户",
    scope: "user",
    ...overrides,
  };
}

function fakeClient(options?: {
  readonly skills?: SkillRecord[];
  readonly servers?: McpServerRecord[];
  readonly logLines?: readonly string[];
  readonly holdTest?: Promise<void>;
  readonly holdSkillList?: Promise<void>;
  readonly holdSkillToggle?: Promise<void>;
  readonly failSkillList?: boolean;
  readonly identities?: readonly RuntimeSkillIdentity[];
  readonly identitiesBySession?: Readonly<Record<string, readonly RuntimeSkillIdentity[]>>;
}): StudioClient & {
  readonly query: ReturnType<typeof vi.fn>;
  readonly command: ReturnType<typeof vi.fn>;
} {
  const query = vi.fn(async (name: string, input: { readonly name?: string }) => {
    if (name === "skills.get") {
      return { skills: options?.skills ?? [], plugins: [], warnings: [], generatedAt: T0 };
    }
    if (name === "mcp.get") {
      return { servers: options?.servers ?? [], warnings: [], generatedAt: T0 };
    }
    if (name === "mcp.logs.get") {
      const lines = options?.logLines ?? [];
      return {
        name: input.name ?? "filesystem",
        lines,
        generatedAt: T0,
        ...(lines.length === 0 ? { emptyReason: "尚无日志，请先测试连接" } : {}),
      };
    }
    throw new Error(`unexpected query ${name}`);
  });
  const command = vi.fn(async (commandName: string, input?: { sessionId?: string }) => ({
    commandName,
    requestId: `req-${commandName}:${input?.sessionId ?? ""}` as CommandRequestId,
    status: "accepted" as const,
    acceptedAt: T0,
  }));
  const subscribe = vi.fn((filter: { readonly requestId?: string }, cb: (event: { kind: string; receipt: CommandReceipt }) => void) => {
    const requestId = (filter.requestId ?? "req") as CommandRequestId;
    const isTest = String(requestId).includes("mcp.test");
    const isSkillList = String(requestId).includes("session.skills.list");
    const sessionId = String(requestId).split(":")[1] ?? "";
    const fire = () => {
      if (isSkillList && options?.failSkillList) {
        cb({
          kind: "command.receipt",
          receipt: {
            requestId,
            commandName: "session.skills.list",
            status: "failed",
            error: { code: "UNAVAILABLE", message: "runtime unavailable" },
            observedAt: T0,
          } as CommandReceipt,
        });
        return;
      }
      cb({
        kind: "command.receipt",
        receipt: {
          requestId,
          commandName: isSkillList ? "session.skills.list" : "skills.reveal",
          status: "completed",
          result: isTest
            ? { ok: true, latencyMs: 12, detail: "已连接（2 个工具）", toolCount: 2 }
            : isSkillList
              ? { result: { skills: options?.identitiesBySession?.[sessionId] ?? options?.identities ?? [] } }
              : { applied: true, runtimeEffect: "new-session", message: "已打开目录" },
          observedAt: T0,
        } as CommandReceipt,
      });
    };
    const hold = isTest ? options?.holdTest : isSkillList ? options?.holdSkillList
      : requestId.includes("skills.setEnabled") ? options?.holdSkillToggle : undefined;
    if (hold) void hold.then(fire);
    else queueMicrotask(fire);
    return () => undefined;
  });
  return { query, command, bootstrap: vi.fn(), subscribe, close: vi.fn() } as unknown as StudioClient & {
    readonly query: ReturnType<typeof vi.fn>;
    readonly command: ReturnType<typeof vi.fn>;
  };
}

function renderPage(options: {
  preview?: boolean;
  client?: StudioClient;
  onRunSlash?: (command: StudioSlashCommand, args: string) => Promise<boolean>;
  sessionId?: string;
} = {}) {
  window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, options.preview === false ? "0" : "1");
  const client = options.client ?? fakeClient();
  render(
    <PreviewModeProvider switchEnabled>
      <CapabilitiesPage
        client={client}
        {...(options.sessionId === undefined ? {} : { sessionId: options.sessionId })}
        {...(options.onRunSlash === undefined ? {} : { onRunSlash: options.onRunSlash as never })}
      />
    </PreviewModeProvider>,
  );
  return client;
}

describe("CapabilitiesPage", () => {
  it("updates MCP instructions through the owning scope and disables old Host records", async () => {
    const client=fakeClient({servers:[mcpServer({instructions:true,instructionsWritable:true}),mcpServer({name:"legacy"})]});
    renderPage({preview:false,client});
    expect(client.query).not.toHaveBeenCalledWith("mcp.get", {});
    fireEvent.click(screen.getByRole("tab",{name:/^MCP/}));
    fireEvent.click(await screen.findByRole("switch",{name:"启用 MCP 服务器指令：filesystem"}));
    await waitFor(()=>expect(client.command).toHaveBeenCalledWith("mcp.setInstructions",{name:"filesystem",scope:"user",enabled:false}));
    expect((screen.getByRole("switch",{name:"启用 MCP 服务器指令：legacy"}) as HTMLButtonElement).disabled).toBe(true);
  });

  it("keeps preview MCP instructions local across live language changes", () => {
    const client = fakeClient({});
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
    const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}>
      <PreviewModeProvider switchEnabled><CapabilitiesPage client={client} /></PreviewModeProvider>
    </I18nProvider>;
    const view = render(page("zh"));
    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    const toggle = screen.getAllByRole("switch", { name: /^启用 MCP 服务器指令：/ })[0]!;
    fireEvent.click(toggle);
    view.rerender(page("en"));
    expect(screen.getAllByRole("switch", { name: /^Enable MCP server instructions/ })[0]).toBe(toggle);
    view.rerender(page("zh"));
    expect(screen.getAllByRole("switch", { name: /^启用 MCP 服务器指令：/ })[0]).toBe(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(client.command).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });

  it("opens a skill directory in preview without calling Host", async () => {
    const client = renderPage({ preview: true });
    fireEvent.click(screen.getByRole("button", { name: "打开来源目录：mermaid-verify" }));
    expect(await screen.findByText("演示：已打开目录")).toBeTruthy();
    expect(client.command).not.toHaveBeenCalled();
    expect(client.query).not.toHaveBeenCalled();
  });
  it("shows session load status and the host enabled state for runtime skill rows", async () => {
    renderPage({
      preview: false,
      sessionId: "s1",
      client: fakeClient({
        skills: [skill("research-writer"), { ...skill("gov-doc-writing"), enabled: false }],
        identities: [
          { id: "1", name: "research-writer", description: "研究报告", source: "user", conflict: false, path: "/home/x/research-writer/SKILL.md" },
          { id: "2", name: "gov-doc-writing", description: "公文写作", source: "user", conflict: false, path: "/home/x/gov-doc-writing/SKILL.md" },
        ],
      }),
    });

    await waitFor(() => expect(screen.getAllByText("已加载")).toHaveLength(2));
    // Session rows know their runtime state — no "unknown" segments
    expect(screen.queryByText("加载状态未知")).toBeNull();
    expect(screen.queryByText("会话可用性未知")).toBeNull();
    expect(screen.getAllByText("会话可用")).toHaveLength(2);
    // The switch mirrors the persisted host state, not a hard-coded on
    const offRow = document.querySelector('[data-name="gov-doc-writing"]') as HTMLElement;
    expect(within(offRow).queryByRole("switch", { checked: false })).toBeTruthy();
    const onRow = document.querySelector('[data-name="research-writer"]') as HTMLElement;
    expect(within(onRow).queryByRole("switch", { checked: true })).toBeTruthy();
  });

  it("keeps discovered user skills visible when the current Runtime loaded only some of them", async () => {
    const client = fakeClient({
      skills: [
        skill("loaded-global", "global"),
        { ...skill("disabled-global", "global"), enabled: false },
        skill("plugin-skill", "builtin", "/home/x/plugin/SKILL.md"),
        { ...skill("invalid-skill"), enabled: false, error: "Missing description" },
      ],
      identities: [
        { id: "1", name: "loaded-global", description: "", source: "user", scope: "global", conflict: false, path: "/home/x/loaded-global/SKILL.md" },
        { id: "2", name: "plugin-skill", description: "", source: "plugin", scope: "workspace", conflict: false, path: "/home/x/plugin/SKILL.md" },
      ],
    });
    renderPage({ preview: false, sessionId: "s1", client });

    expect(await screen.findByText("/home/x/loaded-global/SKILL.md")).toBeTruthy();
    const plugin = screen.getByText("plugin-skill").closest<HTMLElement>("[data-name]")!;
    expect(within(plugin).getByText("已加载")).toBeTruthy();
    const disabled = screen.getByText("disabled-global").closest<HTMLElement>("[data-name]")!;
    expect(within(disabled).getByText("未加载")).toBeTruthy();
    expect(within(disabled).getByText("会话不可用")).toBeTruthy();
    const summary = document.querySelector<HTMLElement>(".cap-summary")!;
    expect(within(summary).getByText("配置").previousElementSibling?.textContent).toBe("2");

    fireEvent.click(within(disabled).getByRole("switch", { checked: false }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("skills.setEnabled", {
      fileId: skillFileId("/home/x/disabled-global/SKILL.md"),
      enabled: true,
    }));
  });

  it("shows unknown load status instead of not-loaded when session.skills.list fails", async () => {
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    render(
      <I18nProvider forcedLanguage="en">
        <PreviewModeProvider switchEnabled>
          <CapabilitiesPage
            client={fakeClient({
              skills: [skill("user-skill", "global")],
              failSkillList: true,
            })}
            sessionId="s1"
          />
        </PreviewModeProvider>
      </I18nProvider>,
    );

    const row = (await screen.findByText("user-skill")).closest("[data-name]") as HTMLElement;
    expect(within(row).getByText("Loaded status unknown")).toBeTruthy();
    expect(within(row).getByText("Session availability unknown")).toBeTruthy();
    expect(within(row).getByRole("switch", { checked: true })).toBeTruthy();
  });

  it("keeps different files with the same name separate and makes the Runtime-only row read-only", async () => {
    const client = fakeClient({
      skills: [{ ...skill("audit", "workspace", "/p/.omp/skills/audit/SKILL.md"), desc: "Native copy", enabled: false }],
      identities: [{ id: "audit", name: "audit", description: "Other copy", scope: "workspace", source: "claude", conflict: false, path: "/p/.claude/skills/audit/SKILL.md" }],
    });
    renderPage({ preview: false, client, sessionId: "s1" });
    const other = (await screen.findByText("Other copy")).closest<HTMLElement>("[data-name]")!;
    const native = screen.getByText("Native copy").closest<HTMLElement>("[data-name]")!;
    expect(within(native).getByText("未加载")).toBeTruthy();
    expect(within(native).getByRole("switch", { checked: false })).toBeTruthy();
    expect(within(other).getByText("已加载")).toBeTruthy();
    expect(within(other).queryByRole("switch")).toBeNull();
    expect(within(other).getByRole<HTMLButtonElement>("button", { name: "打开来源目录：audit" }).disabled).toBe(true);
  });

  it("preserves the learned badge and relocalizes plugin and managed sources while refreshing inventory", async () => {
    const path = "/home/x/.omp/agent/managed-skills/remember/SKILL.md";
    const claudePluginPath = "/home/x/.claude/plugins/market/skills/deploy/SKILL.md";
    const client = fakeClient({
      skills: [
        { ...skill("remember", "builtin", path), sourceKind: "managed", sourceLabel: "托管", providerId: "omp-managed" },
        { ...skill("deploy", "workspace", claudePluginPath), sourceKind: "plugin", sourceLabel: "Claude 插件", providerId: "claude-plugins" },
      ],
      identities: [
        { id: "remember", name: "remember", description: "", scope: "global", source: "omp-managed", conflict: false, learned: true, path },
        { id: "market/deploy", name: "market/deploy", namespace: "market", description: "", scope: "workspace", source: "claude-plugins", conflict: false, path: claudePluginPath },
      ],
    });
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    const page = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
      <CapabilitiesPage client={client} sessionId="s1" />
    </PreviewModeProvider></I18nProvider>;
    const { rerender } = render(page("zh"));
    await screen.findByText(path);
    const row = within(screen.getByText("remember").closest<HTMLElement>("[data-name]")!);
    const claudeRow = within(screen.getByText("deploy").closest<HTMLElement>("[data-name]")!);
    expect(document.querySelectorAll("[data-name]")).toHaveLength(2);
    expect(claudeRow.getByText("已加载")).toBeTruthy();
    expect(claudeRow.getByText("Claude 插件")).toBeTruthy();
    expect(row.getByText("已学习")).toBeTruthy();
    expect(row.getByText("托管")).toBeTruthy();
    rerender(page("en"));
    expect(row.getByText("Learned")).toBeTruthy();
    expect(row.getByText("Managed")).toBeTruthy();
    expect(row.queryByText("托管")).toBeNull();
    expect(claudeRow.getByText("Claude Plugin")).toBeTruthy();
    expect(claudeRow.queryByText("Claude 插件")).toBeNull();
    rerender(page("zh"));
    expect(row.getByText("托管")).toBeTruthy();
    expect(claudeRow.getByText("Claude 插件")).toBeTruthy();
    expect(client.query.mock.calls.filter(([kind]) => kind === "skills.get")).toHaveLength(3);
    expect(client.query).not.toHaveBeenCalledWith("mcp.get", {});
  });

  it("waits for Main before caching localized Host reasons across zh → en → zh", async () => {
    const client = fakeClient();
    const previous = getAppSettings().language;
    const original = globalThis.ompStudioChrome;
    let host = "zh", finishEnglish!: () => void;
    const english = new Promise<void>(resolve => { finishEnglish = resolve; });
    const setLanguage = vi.fn(async (locale: string) => {
      if (locale === "en") await english;
      host = locale;
    });
    globalThis.ompStudioChrome = { ...original, setLanguage } as typeof original;
    client.query.mockImplementation(async () => ({
      skills: [], plugins: [], warnings: [], generatedAt: T0,
      unavailableReason: host === "zh" ? "技能目录不可用" : "Skill directory unavailable",
    }));
    try {
      localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
      updateAppSettings({ language: "zh" });
      render(<I18nProvider><PreviewModeProvider switchEnabled><CapabilitiesPage client={client} /></PreviewModeProvider></I18nProvider>);
      expect(await screen.findByText("技能目录不可用")).toBeTruthy();
      act(() => updateAppSettings({ language: "en" }));
      expect(setLanguage).toHaveBeenLastCalledWith("en");
      expect(client.query).toHaveBeenCalledTimes(1);
      finishEnglish();
      expect(await screen.findByText("Skill directory unavailable")).toBeTruthy();
      act(() => updateAppSettings({ language: "zh" }));
      expect(await screen.findByText("技能目录不可用")).toBeTruthy();
      expect(client.query).toHaveBeenCalledTimes(3);
    } finally {
      finishEnglish();
      cleanup();
      globalThis.ompStudioChrome = original;
      updateAppSettings({ language: previous });
    }
  });

  it("merges Windows case-insensitive and macOS /private paths and stays compatible with older Hosts without fileId", async () => {
    const legacyRecord: SkillRecord = {
      name: "legacy-skill",
      desc: "from older host",
      scope: "workspace",
      sourceKind: "native",
      sourceLabel: "OMP",
      enabled: true,
      hide: false,
    };
    const legacyClient = fakeClient({
      skills: [legacyRecord],
      identities: [{ id: "legacy-skill", name: "legacy-skill", description: "", scope: "workspace", source: "native", conflict: false, path: "/p/.omp/skills/legacy-skill/SKILL.md" }],
    });
    renderPage({ preview: false, client: legacyClient, sessionId: "s-legacy" });
    await screen.findByText("已加载");
    expect(document.querySelectorAll("[data-name]")).toHaveLength(1);
    fireEvent.click(screen.getByRole("switch", { name: "启用 Skill legacy-skill" }));
    await waitFor(() => expect(legacyClient.command).toHaveBeenCalledWith("skills.setEnabled", {
      name: "legacy-skill",
      scope: "project",
      enabled: false,
    }));
    fireEvent.click(screen.getByRole("button", { name: "打开来源目录：legacy-skill" }));
    await waitFor(() => expect(legacyClient.command).toHaveBeenCalledWith("skills.reveal", {
      name: "legacy-skill",
      scope: "project",
    }));
    cleanup();

    const modernClient = fakeClient({
      skills: [
        skill("win-skill", "workspace", "C:\\Users\\Dev\\ProjectCase\\.omp\\skills\\WinSkill\\SKILL.md"),
        skill("mac-skill", "global", "/var/folders/ab/T/.omp/skills/mac-skill/SKILL.md"),
      ],
      identities: [
        { id: "win-skill~1", name: "win-skill~1", description: "", scope: "workspace", source: "native", conflict: true, path: "c:/users/dev/projectcase/.omp/skills/winskill/skill.md" },
        { id: "mac-skill", name: "mac-skill", description: "", scope: "global", source: "native", conflict: false, path: "/private/var/folders/ab/T/.omp/skills/mac-skill/SKILL.md" },
      ],
    });
    renderPage({ preview: false, client: modernClient, sessionId: "s-modern" });
    await waitFor(() => expect(screen.getAllByText("已加载")).toHaveLength(2));
    expect(document.querySelectorAll("[data-name]")).toHaveLength(2);
  });

  it("shows and focuses a discovered skill before the Runtime receipt arrives", async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const client = fakeClient({ skills: [skill("user-skill")], holdSkillList: hold });
    const oldScrollIntoView = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = vi.fn();
    try {
      setCapIntent("skills", "user-skill");
      renderPage({ preview: false, client, sessionId: "s1" });
      const row = (await screen.findByText("user-skill")).closest<HTMLElement>("[data-name]")!;
      expect(document.activeElement).toBe(row);
      expect(within(row).getByText("加载状态未知")).toBeTruthy();
      expect(within(row).getByRole<HTMLButtonElement>("switch").disabled).toBe(false);
      await act(async () => release());
      expect(within(row).getByText("未加载")).toBeTruthy();
    } finally {
      HTMLElement.prototype.scrollIntoView = oldScrollIntoView;
    }
  });

  it("keeps the current session status when an earlier toggle receipt arrives", async () => {
    let release!: () => void;
    const hold = new Promise<void>(resolve => { release = resolve; });
    const client = fakeClient({
      skills: [skill("audit")], holdSkillToggle: hold,
      identitiesBySession: { a: [{ id: "audit", name: "audit", description: "", source: "native", conflict: false, path: "/home/x/audit/SKILL.md" }], b: [] },
    });
    window.localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "0");
    const page = (sessionId: string) => <PreviewModeProvider switchEnabled><CapabilitiesPage client={client} sessionId={sessionId} /></PreviewModeProvider>;
    const { rerender } = render(page("a"));
    await screen.findByText("已加载");
    fireEvent.click(screen.getByRole("switch", { name: "启用 Skill audit" }));
    rerender(page("b"));
    await screen.findByText("未加载");
    await act(async () => release());
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("switch", { name: "启用 Skill audit" }).disabled).toBe(false));
    expect(screen.getByText("未加载")).toBeTruthy();
    expect(screen.queryByText("已加载")).toBeNull();
  });

  it("lists builtin slash commands in real mode and runs ones that need no args", async () => {
    const onRunSlash = vi.fn(async (_command: StudioSlashCommand, _args: string) => true);
    const client = fakeClient({
      skills: [skill("shared")],
      servers: [mcpServer()],
    });
    renderPage({ preview: false, client, onRunSlash });
    await waitFor(() => expect(client.query).toHaveBeenCalledWith("skills.get", {}));
    fireEvent.click(screen.getByRole("tab", { name: /Slash Commands/ }));
    expect(screen.getByText("/compact")).toBeTruthy();
    expect(screen.getByText("/pause")).toBeTruthy();

    const compactRow = document.querySelector('[data-name="/compact"]');
    expect(compactRow).toBeInstanceOf(HTMLElement);
    const compactRun = within(compactRow as HTMLElement).getByRole<HTMLButtonElement>("button", { name: "执行" });
    expect(compactRun.disabled).toBe(false);
    fireEvent.click(compactRun);
    await waitFor(() => expect(onRunSlash).toHaveBeenNthCalledWith(1, expect.objectContaining({ name: "compact" }), ""));

    const pauseRow = document.querySelector('[data-name="/pause"]');
    expect(pauseRow).toBeInstanceOf(HTMLElement);
    fireEvent.click(within(pauseRow as HTMLElement).getByRole("button", { name: "执行" }));
    await waitFor(() => expect(onRunSlash).toHaveBeenNthCalledWith(2, expect.objectContaining({ name: "pause" }), ""));
    expect(client.command).not.toHaveBeenCalled();
  });

  it("reveals a skill directory and probes MCP in real mode", async () => {
    const client = fakeClient({
      skills: [skill("shared"), skill("oss-audit", "builtin")],
      servers: [mcpServer(), mcpServer({ name: "shadowed", status: "shadowed", enabled: false, scope: "user" })],
    });
    renderPage({ preview: false, client });
    await waitFor(() => expect(screen.getByText("shared")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "打开来源目录：shared" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("skills.reveal", { fileId: skillFileId("/home/x/shared/SKILL.md") }));
    expect(await screen.findByText("已打开目录")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^打开来源目录$/ }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("skills.revealRoot", { scope: "user" }));

    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(await screen.findByRole("button", { name: "测试连接：filesystem" }));
    await waitFor(() => expect(client.command).toHaveBeenCalledWith("mcp.test", { name: "filesystem", scope: "user" }));
    expect(await screen.findByText("已连接（2 个工具）")).toBeTruthy();

    expect((screen.getByRole("button", { name: "测试连接：shadowed" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "日志：filesystem" }));
    expect(await screen.findByRole("dialog", { name: "filesystem 日志" })).toBeTruthy();
    expect(screen.getByText("尚无日志，请先测试连接")).toBeTruthy();
  });

  it("keeps a bottom toast while an MCP test is in flight", async () => {
    let release!: () => void;
    const holdTest = new Promise<void>((resolve) => {
      release = resolve;
    });
    const client = fakeClient({
      servers: [mcpServer()],
      holdTest,
    });
    renderPage({ preview: false, client });
    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(await screen.findByRole("button", { name: "测试连接：filesystem" }));
    expect(await screen.findByText("正在测试 filesystem…")).toBeTruthy();
    expect(screen.queryByText("已连接（2 个工具）")).toBeNull();
    release();
    expect(await screen.findByText("已连接（2 个工具）")).toBeTruthy();
    expect(screen.queryByText("正在测试 filesystem…")).toBeNull();
  });

  it("does not send MCP or slash Host commands from preview actions", async () => {
    const onRunSlash = vi.fn(async () => true);
    const client = renderPage({ preview: true, onRunSlash });
    fireEvent.click(screen.getByRole("tab", { name: /^MCP/ }));
    fireEvent.click(screen.getByRole("button", { name: "测试连接：filesystem" }));
    expect(await screen.findByText("演示：已连接（12 个工具）")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "日志：filesystem" }));
    expect(await screen.findByRole("dialog", { name: "filesystem 日志" })).toBeTruthy();

    fireEvent.click(within(screen.getByRole("dialog", { name: "filesystem 日志" })).getByText("关闭"));
    fireEvent.click(screen.getByRole("tab", { name: /Slash Commands/ }));
    const compactRow = document.querySelector('[data-name="/compact"]');
    fireEvent.click(within(compactRow as HTMLElement).getByRole("button", { name: "执行" }));
    expect(await screen.findByText("演示：已执行 /compact")).toBeTruthy();
    expect(client.command).not.toHaveBeenCalled();
    expect(onRunSlash).not.toHaveBeenCalled();
  });
});
