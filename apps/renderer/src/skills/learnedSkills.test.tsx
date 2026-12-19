import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ClientBootstrap, SkillRecord, StudioClient } from "@omp-studio/client-contract";
import { CapabilitiesPage } from "../CapabilitiesPage";
import { SkillsDrawer } from "../SkillsDrawer";
import { WorkspaceContext, type WorkspaceContextValue } from "../conversationWorkspace/Context";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { loadRuntimeSkills, mergeRuntimeSkills } from "./runtimeSkills";

const originalUrl = location.href;
afterEach(() => { cleanup(); history.replaceState(null, "", originalUrl); });

const updated = "2026-11-12T21:00:00.000Z";
const provenance = {
  generator: "learn" as const, updated, projectCount: 2, sessionCount: 2,
  sessions: [{ workspaceId: "registered", sessionId: "authorized", label: "Review notes" }],
};
const managed: SkillRecord = {
  name: "review-notes", desc: "Review change notes", scope: "builtin", sourceKind: "managed",
  sourceLabel: "Managed", enabled: true, hide: false, provenance,
};
const authored: SkillRecord = { ...managed, name: "authored", sourceKind: "native", scope: "global" };
const capabilities = { capabilities: ["skills.managed.list", "skills.managed.delete"].map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];

function fixture() {
  let installed = true;
  const receipts: Record<string, unknown> = {};
  const query = vi.fn(async (name: string) => name === "skills.get"
    ? { skills: installed ? [authored, managed] : [authored], managedSkills: installed ? [managed] : [], plugins: [], warnings: [] }
    : name === "mcp.get" ? { servers: [], warnings: [] } : undefined);
  const command = vi.fn(async (name: string) => {
    let result: unknown;
    if (name === "skills.managed.delete") {
      installed = false;
      result = { name: managed.name, deleted: true };
    } else if (name === "skills.managed.list") {
      result = { skills: installed ? [{
        name: managed.name, description: managed.desc, providerId: "omp-managed", provenance: { ...provenance, sessions: [] },
      }] : [] };
    } else if (name === "session.skills.list") {
      result = { skills: (installed ? [authored, managed] : [authored]).map(skill => ({
        id: skill.name, name: skill.name, description: skill.desc, scope: skill.scope, source: "OMP", conflict: false,
      })) };
    }
    const requestId = String(Object.keys(receipts).length);
    receipts[requestId] = { status: "completed", result: { result } };
    return { requestId };
  });
  const client = { query, command, getState: () => ({ commands: receipts }), subscribe: () => () => {} } as unknown as StudioClient;
  return { client, query, command };
}

it("filters learned skills, opens an authorized source and refreshes the live cache after Forget", async () => {
  const { client, command } = fixture();
  const openFromDirectory = vi.fn();
  const context = { store: { openFromDirectory }, slots: {}, snapLayer: null, titleRow: null } as unknown as WorkspaceContextValue;
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><WorkspaceContext.Provider value={context}>
    <CapabilitiesPage client={client} sessionId="active" runtimeAvailable capabilities={capabilities} />
  </WorkspaceContext.Provider></I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(await screen.findByRole("tab", { name: "已学习" }));
  const learned = await screen.findByRole("tabpanel", { name: "已学习" });
  expect(await within(learned).findByText("review-notes")).toBeTruthy();
  expect(within(learned).queryByText("authored")).toBeNull();
  fireEvent.click(within(learned).getByRole("button", { name: "打开来源会话：Review notes" }));
  expect(openFromDirectory).toHaveBeenCalledWith({ targetId: null, workspaceId: "registered", sessionId: "authorized" }, "Review notes");
  fireEvent.click(within(learned).getByRole("button", { name: "忘记技能 review-notes" }));
  rerender(view("en"));
  expect(screen.getByRole("dialog", { name: "Forget learned skill?" })).toBeTruthy();
  expect(screen.getByRole("tabpanel", { name: "Learned" })).toBe(learned);
  rerender(view("zh"));
  const dialog = within(screen.getByRole("dialog", { name: "忘记已学习技能？" }));
  fireEvent.click(dialog.getByRole("button", { name: "忘记" }));
  expect(await screen.findByText("暂无已学习技能")).toBeTruthy();
  expect((await loadRuntimeSkills(client, "active")).map(skill => skill.name)).toEqual(["authored"]);
  expect(command).toHaveBeenCalledWith("skills.managed.delete", { sessionId: "active", name: "review-notes" });
  expect(command.mock.calls.some(([name]) => name === "skills.setEnabled")).toBe(false);
  expect(screen.queryByText("oss-audit")).toBeNull();
});

it("keeps the Learned drawer open through language changes and forgets the preview item locally with marks off", async () => {
  history.replaceState(null, "", "/?preview=1&marks=off");
  const { client, query, command } = fixture();
  const view = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider>
    <SkillsDrawer open client={client} onClose={() => {}} />
  </PreviewModeProvider></I18nProvider>;
  const { rerender } = render(view("zh"));
  fireEvent.click(screen.getByRole("tab", { name: /已学习/ }));
  await screen.findByRole("button", { name: "打开来源会话：审查发布依赖" });
  rerender(view("en"));
  fireEvent.click(screen.getByRole("button", { name: "Open source session: Review release dependencies" }));
  rerender(view("zh"));
  expect(screen.getByRole("button", { name: "打开来源会话：审查发布依赖" }).getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "忘记技能 oss-audit" }));
  const dialog = within(screen.getByRole("dialog", { name: "忘记已学习技能？" }));
  expect(dialog.queryByText(/^演示/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "忘记" }));
  await waitFor(() => expect(screen.queryByRole("option", { name: /oss-audit/ })).toBeNull());
  expect(query).not.toHaveBeenCalled();
  expect(command).not.toHaveBeenCalled();
});

it("does not reconcile duplicate non-learned non-conflict runtime skills onto one legacy configured row", () => {
  const model = {
    generatedAt: updated,
    skills: [{ name: "deploy", desc: "Configured", scope: "global" as const, sourceKind: "native" as const, sourceLabel: "Global", enabled: true, hide: false }],
    managedSkills: [],
    plugins: [],
    warnings: [],
  };
  const merged = mergeRuntimeSkills(model, [
    { id: "a", name: "deploy", description: "First", scope: "global", source: "OMP", path: "/a/SKILL.md", conflict: false },
    { id: "b", name: "deploy", description: "Second", scope: "global", source: "OMP", path: "/b/SKILL.md", conflict: false },
  ]);
  expect(merged).toHaveLength(3);
  expect(merged[0]?.path).toBe("");
  expect(merged[0]?.loaded).toBe(false);
  expect(merged.slice(1).map(skill => skill.path)).toEqual(["/a/SKILL.md", "/b/SKILL.md"]);
});
