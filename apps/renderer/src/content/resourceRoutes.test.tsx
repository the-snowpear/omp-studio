import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PreviewSurface } from "../preview/PreviewContext";
import { CommandExecutionContext } from "../conversation/CommandBlock";
import { I18nProvider } from "../i18n";
import { ContentView } from "./ContentView";
import { InternalResourceRouter, forgeUrl } from "./resourceRoutes";
import { MessagePreset } from "./ContentContext";
import { UserContentView } from "./UserContentView";

afterEach(cleanup);

const targets = () => ({
  preview: false, read: vi.fn(), local: vi.fn(), file: vi.fn(), session: vi.fn(), agent: vi.fn(), skill: vi.fn(), forge: vi.fn(),
});
const button = (name: string) => screen.getByRole("button", { name });

it("distinguishes commit ids and swatches from numbers, words and existing links", () => {
  const text = "`a1b2c3d` `1234567` `deadbeef` [`a1b2c3e`](https://example.org) `#a30` `#123`";
  const { container } = render(<ContentView text={text} />);
  expect(Array.from(container.querySelectorAll(".chip-commit"), node => node.textContent)).toEqual(["a1b2c3d"]);
  expect(container.querySelector(".chip-code-color")?.parentElement?.textContent).toBe("#a30");
  expect(container.querySelectorAll(".chip-code-color")).toHaveLength(1);
});

it("routes inline code, plain resources, attachments and links to their actual owners", () => {
  const routes = targets();
  const uris = ["omp://docs", "local://3.log", "artifact://22", "git://status", "conflict://1/ours",
    "proc://build/streams/0", "mr://gitlab.example.com/group/subgroup/project/12", "session://"];
  const text = [
    "请查看 local://notes.md，接着打开 [session](session://abc-42) · `agent://reviewer` · skill://design。",
    uris.join(" · "), "![photo](attachment://1)", "[PR](pr://owner/repo/37) · [issue](issue://51)",
  ].join("\n\n");
  render(<InternalResourceRouter.Provider value={routes}><ContentView text={text} /></InternalResourceRouter.Provider>);
  expect(routes.read).not.toHaveBeenCalled();
  for (const label of ["local://notes.md", "session", "agent://reviewer", "skill://design", ...uris, "photo", "issue"]) {
    fireEvent.click(button(label));
  }
  expect(routes.local).toHaveBeenCalledWith("notes.md");
  expect(routes.session).toHaveBeenCalledWith("abc-42");
  expect(routes.agent).toHaveBeenCalledWith("reviewer");
  expect(routes.skill).toHaveBeenCalledWith("design");
  expect(routes.read.mock.calls.flat()).toEqual([...uris, "attachment://1"]);
  expect(screen.getByRole("link", { name: "PR" }).getAttribute("href")).toBe("https://github.com/owner/repo/pull/37");
  expect(routes.forge).toHaveBeenCalledWith({ kind: "issue", number: "51" });
  expect(forgeUrl(routes.forge.mock.calls[0]![0], { host: "github.com", ownerRepo: "team/app", remote: "origin", url: "" }))
    .toBe("https://github.com/team/app/issues/51");
});

it("distinguishes project lists, numbered requests and diff links without guessing a remote", () => {
  const routes = targets();
  render(<InternalResourceRouter.Provider value={routes}>
    <ContentView text="[list](pr://team/r2d2) [files](pr://team/r2d2/7/diff) [current](pr://42/diff) [all](pr://) [invalid](issue://team/app/8/diff)" />
  </InternalResourceRouter.Provider>);
  expect(screen.getByRole("link", { name: "list" }).getAttribute("href")).toBe("https://github.com/team/r2d2/pulls");
  expect(screen.getByRole("link", { name: "files" }).getAttribute("href")).toBe("https://github.com/team/r2d2/pull/7/files");
  fireEvent.click(button("current"));
  fireEvent.click(button("all"));
  expect(routes.forge.mock.calls.flat()).toEqual([{ kind: "pr", number: "42", diff: true }, { kind: "pr" }]);
  expect(screen.queryByRole("link", { name: "invalid" })).toBeNull();
});

it("keeps editing, task and session navigation out of read-only or third-party prose", () => {
  const routes = targets();
  const source = "[local](local://log.md) · session://123 · `agent://bot` · skill://deploy · [pr](pr://owner/repo/1)";
  const view = render(<InternalResourceRouter.Provider value={routes}>
    {(["tool-output", "resource-viewer", "file-preview", "forge-content", "static-preview"] as const)
      .map(preset => <ContentView key={preset} preset={preset} text={source} />)}
  </InternalResourceRouter.Provider>);
  for (const link of screen.getAllByRole("button", { name: /^(local|session:\/\/123)$/ })) fireEvent.click(link);
  expect(routes.read.mock.calls.flat()).toEqual(Array(3).fill(["local://log.md", "session://123"]).flat());
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: "agent://bot" })).toBeNull();
  for (const target of [routes.agent, routes.skill, routes.local, routes.file, routes.session, routes.forge]) expect(target).not.toHaveBeenCalled();
  for (const preset of ["forge-content", "static-preview"]) {
    expect(view.container.querySelector('[data-content-preset="' + preset + '"] button')).toBeNull();
  }
});

it("offers a copyable address when private or expired resources cannot be read", async () => {
  const routes = targets();
  const writeText = vi.fn(async () => {});
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  const view = render(<I18nProvider forcedLanguage="en"><InternalResourceRouter.Provider value={{ ...routes, child: true }}>
    <ContentView preset="subagent" text="artifact://2 · local://result.ts · artifact://orphan · omp://docs" />
  </InternalResourceRouter.Provider></I18nProvider>);
  try {
    await act(async () => { fireEvent.click(within(view.container).getAllByRole("button", { name: "Copy resource URI" })[0]!); });
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  expect(writeText).toHaveBeenCalledWith("artifact://2");
  fireEvent.click(button("omp://docs"));
  expect(routes.read.mock.calls.flat()).toEqual(["omp://docs"]);
  expect(routes.local).not.toHaveBeenCalled();
  expect(routes.file).not.toHaveBeenCalled();
});

it("preserves cold session and skill navigation, and limits offline workspace files to relative paths", () => {
  const routes = { ...targets(), read: undefined, local: undefined, hasAgent: () => false };
  render(<InternalResourceRouter.Provider value={routes}>
    <ContentView text="session://old · skill://review · agent://missing · `local://src/file.ts` · `local://../file.ts`" />
  </InternalResourceRouter.Provider>);
  for (const label of ["session://old", "skill://review", "local://src/file.ts"]) fireEvent.click(button(label));
  expect(routes.file.mock.calls.flat()).toEqual(["src/file.ts"]);
  expect(routes.session).toHaveBeenCalledWith("old");
  expect(routes.skill).toHaveBeenCalledWith("review");
  expect(screen.queryByRole("button", { name: "local://../file.ts" })).toBeNull();
  expect(screen.queryByRole("button", { name: "agent://missing" })).toBeNull();
});

it("keeps the hover preview inert and prevents a nested demo from reaching a real owner", () => {
  const routes = targets(), run = vi.fn();
  const text = "session://abc · skill://a · agent://bot · [pr](pr://owner/repo/42)\n\n```sh\necho ok\n```";
  const view = render(<CommandExecutionContext.Provider value={{ run }}><InternalResourceRouter.Provider value={routes}>
    <MessagePreset.Provider value="static-preview"><UserContentView text={text} actions={<button>Restore</button>} /></MessagePreset.Provider>
    <PreviewSurface preview><ContentView preset="demo-preview" text={text} /></PreviewSurface>
  </InternalResourceRouter.Provider></CommandExecutionContext.Provider>);
  expect(view.container.querySelector('[data-content-preset="static-preview"] :is(button,a)')).toBeNull();
  expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  expect(screen.queryByRole("link")).toBeNull();
  fireEvent.click(view.container.querySelector(".md-command-run")!);
  expect(run).not.toHaveBeenCalled();
  expect(view.container.querySelector("button.md-resource")).toBeNull();
});

it("only routes explicit valid merge request links in Forge output, never in MCP content", () => {
  const routes = targets();
  const uri = "mr://host/group/project/17/diff/2";
  const text = `[Review](${uri}) [log](artifact://2) [unsafe](mr://host/group/../17) ${uri}`;
  const { container } = render(<InternalResourceRouter.Provider value={routes}>
    <ContentView preset="forge-content" text={text} />
    <ContentView preset="mcp-content" text={text} />
  </InternalResourceRouter.Provider>);
  expect(container.querySelector('[data-content-preset="mcp-content"] button')).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(routes.read).not.toHaveBeenCalled();
  fireEvent.click(button("Review"));
  expect(routes.read).toHaveBeenCalledWith(uri);
});
