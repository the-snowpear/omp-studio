import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { executeSlashCommand, type SlashExecution } from "../composer/executeSlash";
import { visibleSlashCatalog } from "../composer/commands";
import { ModelBehaviorPanes } from "./ModelBehaviorPanes";

vi.mock("../capabilities/CapabilityEditor", () => ({
  CapabilityEditor: ({ value, label, onChange }: { value: string; label: string; onChange: (value: string) => void }) =>
    <textarea aria-label={label} value={value} onChange={event => onChange(event.target.value)} />,
}));

const originalUrl = window.location.href;
afterEach(() => { cleanup(); localStorage.clear(); window.history.replaceState(null, "", originalUrl); });
const capabilities = { capabilities: ["models.doses.get", "models.doses.set", "models.instructions.list", "models.instructions.read", "models.instructions.write"]
  .map(id => ({ id, grade: "stable" })) } as ClientBootstrap["capabilityManifest"];
const current = { sessionId: "session", selector: "p/model", supportsDoses: true, presets: { cheese: "L43N1087+1", bard: "L21N10730-1" } };
const list = { selector: "p/model", directories: { user: "/profile/agent/model-instructions", project: "/repo/.omp/model-instructions" },
  files: [{ scope: "user", name: "style.md", state: "shadowed" }, { scope: "project", name: "style.md", state: "matched", at: "append" }] };
const content = '---\nmodels: "p/*"\n---\nUse metric units.';
function clientFixture() {
  const commands: Record<string, unknown> = {};
  const query = vi.fn(async (kind: string) => {
    if (kind === "capabilities.get") return capabilities;
    if (kind === "models.doses.get") return current;
    if (kind === "models.instructions.list") return list;
    if (kind === "models.instructions.read") return { name: "style.md", scope: "project", content, version: "read-v1" };
    throw new Error(kind);
  });
  const command = vi.fn(async (kind: string, input: { recipe?: string }) => {
    commands.write = { status: "completed", result: kind === "models.doses.set" ? { ...current, ...(input.recipe && { saved: { active: true, recipe: input.recipe, modelId: "model" } }) } : { saved: true, version: "saved-v2" } };
    return { requestId: "write" };
  });
  const client = { query, command, getState: () => ({ commands }) } as unknown as StudioClient;
  return { client, query, command };
}
function surface(client: StudioClient, language: "zh" | "en", available = true) {
  return <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled>
    <ModelBehaviorPanes context={{ client, sessionId: "session", available, capabilities }} visible models={[]} onDirty={() => {}} />
  </PreviewModeProvider></I18nProvider>;
}

it("routes /dose reads, mixtures and off through typed operations and skips unsupported legacy endpoints", async () => {
  const { client, query, command } = clientFixture();
  const dose = visibleSlashCatalog(false).find(row => row.name === "dose")!;
  const onStatus = vi.fn(), onUnavailable = vi.fn();
  const context = { client, sessionId: "session", zh: false, preview: false, onStatus, onUnavailable } as unknown as SlashExecution;
  expect(await executeSlashCommand(dose, "", context)).toBe(true);
  expect(onStatus).toHaveBeenCalledWith(expect.stringContaining("cheese, bard"));
  expect(command).not.toHaveBeenCalled();
  const recipe = "cheese*0.5, bard*-2 L1N2+3";
  expect(await executeSlashCommand(dose, recipe, context)).toBe(true);
  expect(command).toHaveBeenCalledWith("models.doses.set", { sessionId: "session", selector: "p/model", recipe });
  expect(await executeSlashCommand(dose, "OFF", context)).toBe(true);
  expect(command).toHaveBeenLastCalledWith("models.doses.set", { sessionId: "session", selector: "p/model", recipe: null });
  query.mockClear(); query.mockResolvedValueOnce({ capabilities: [] } as unknown as ClientBootstrap["capabilityManifest"]);
  expect(await executeSlashCommand(dose, recipe, context)).toBe(false);
  expect(onUnavailable).toHaveBeenCalledOnce(); expect(query).toHaveBeenCalledOnce();
});

it("keeps dose and Markdown drafts on language switches, writes to the inspected file with its read version", async () => {
  const { client, command } = clientFixture();
  const mounted = render(surface(client, "zh"));
  fireEvent.click(await screen.findByRole("button", { name: "cheese" }));
  fireEvent.click(screen.getByRole("button", { name: "bard" }));
  fireEvent.click(screen.getByRole("button", { name: /style.md.*匹配/ }));
  const text = `${content}\nSecond line.`;
  fireEvent.change(await screen.findByLabelText("模型指令文件内容"), { target: { value: text } });
  mounted.rerender(surface(client, "en"));
  expect((screen.getByLabelText("Dose recipe") as HTMLInputElement).value).toBe("cheese bard");
  expect((screen.getByLabelText("Model instruction file content") as HTMLTextAreaElement).value).toBe(text);
  mounted.rerender(surface(client, "zh"));
  fireEvent.click(screen.getByRole("button", { name: "保存指令" }));
  await screen.findByText("已保存");
  expect(command).toHaveBeenCalledWith("models.instructions.write", { sessionId: "session", scope: "project", name: "style.md", version: "read-v1", content: text });
  fireEvent.click(screen.getByRole("button", { name: "应用剂量" }));
  await waitFor(() => expect(command).toHaveBeenCalledWith("models.doses.set", { sessionId: "session", selector: "p/model", recipe: "cheese bard" }));
});

it("never reads or writes from a legacy surface or a marks-off preview", async () => {
  const { client, command, query } = clientFixture();
  const legacy = render(surface(client, "en", false));
  expect(screen.getAllByText(/Connect a Runtime/)).toHaveLength(2);
  legacy.unmount();
  window.history.replaceState(null, "", "?preview=1&marks=off");
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const mounted = render(surface(client, "zh"));
  fireEvent.click(await screen.findByRole("button", { name: "cheese" }));
  mounted.rerender(surface(client, "en"));
  fireEvent.click(screen.getByRole("button", { name: "Apply doses" }));
  await screen.findByText("Active: cheese");
  fireEvent.click(screen.getByRole("button", { name: "New instruction" }));
  fireEvent.change(screen.getByLabelText("Filename"), { target: { value: "test.md" } });
  fireEvent.change(await screen.findByLabelText("Model instruction file content"), { target: { value: content } });
  mounted.rerender(surface(client, "zh"));
  fireEvent.click(screen.getByRole("button", { name: "保存指令" }));
  await screen.findByRole("button", { name: /test.md/ });
  expect(screen.queryByText(/演示|Demo/)).toBeNull();
  expect(query).not.toHaveBeenCalled(); expect(command).not.toHaveBeenCalled();
});
