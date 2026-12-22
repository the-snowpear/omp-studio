import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "../preview/PreviewContext";
import { registerFileBrowser } from "../fileBrowser/fileBrowserLinks";
import { FileLink, registerFileOpener, registerFileOwnerContext } from "../files/fileLinks";
import { registerPathResolver } from "../files/pathResolution";
import type { FileViewerActions } from "../files/fileActions";
import { BatchChain, type ChainItem } from "./BatchChain";
import { ToolBody } from "./ToolBody";
import { TurnDiffCard } from "./TurnDiffCard";
import type { ToolView } from "./conversationViewModel";

vi.mock("../conversationWorkspace/Context", () => ({
  useConversationView: () => ({
    document: { id: "tool-file-test", ref: { targetId: null, workspaceId: "ws-1" } },
  }),
}));

const stops: Array<() => void> = [];

afterEach(() => {
  cleanup();
  for (const stop of stops.splice(0)) stop();
  vi.clearAllMocks();
});

function setupHost(
  classify: (path: string) => "file" | "directory" | "missing" = (path) => (path.endsWith("/") ? "directory" : "file"),
) {
  const openFile = vi.fn();
  const openBrowser = vi.fn();
  const actions: FileViewerActions = {
    destination: () => ({ owner: "test", targetId: null, title: "Test", workspaceId: "ws-1" }),
    openers: [{ id: "vscode", name: "VS Code" }],
    runShell: vi.fn(),
    revealInExplorer: vi.fn(),
    addContext: vi.fn(),
  };
  stops.push(
    registerFileOpener("tool-file-test", openFile),
    registerFileBrowser("tool-file-test", openBrowser),
    registerFileOwnerContext("tool-file-test", () => ({ actions, workspaceId: "ws-1", targetId: null })),
    registerPathResolver("tool-file-test", async (paths) => paths.map((path) => ({ path, kind: classify(path) }))),
  );
  return { openFile, openBrowser, actions };
}

describe("Tool chain clickable files and context menu", () => {
  it("opens a tool header file in the right sidebar at its line without toggling the card", async () => {
    const { openFile } = setupHost((path) => (path === "missing.ts" ? "missing" : "file"));
    const items: ChainItem[] = [
      {
        kind: "tool",
        tool: {
          toolCallId: "read-1",
          toolName: "read",
          status: "succeeded",
          arguments: { path: "docs/README.md:10-30:raw" },
          output: "# Readme",
        },
      },
      {
        kind: "tool",
        tool: {
          toolCallId: "read-missing",
          toolName: "read",
          status: "failed",
          arguments: { path: "missing.ts" },
          output: "ENOENT",
        },
      },
    ];
    const { container } = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <BatchChain items={items} batchKey="chain-1" />
        </PreviewSurface>
      </I18nProvider>,
    );

    fireEvent.click(container.querySelector(".batch-sum")!);
    const readItem = container.querySelector<HTMLElement>('[data-tool-call-id="read-1"]')!;
    const fileBtn = await waitFor(() => {
      const button = readItem.querySelector<HTMLButtonElement>(".tl-file-link");
      expect(button).not.toBeNull();
      return button!;
    });

    await act(async () => {
      fireEvent.click(fileBtn);
    });
    expect(openFile).toHaveBeenCalledWith({
      path: "docs/README.md",
      line: 10,
      endLine: 30,
      workspaceId: "ws-1",
      targetId: null,
      region: "right",
    });
    // Clicking the file link must not expand the tool card body.
    expect(readItem.querySelector(".tc-body")!.childElementCount).toBe(0);

    // Clicking the row outside the file link still expands the tool card.
    act(() => {
      fireEvent.click(readItem.querySelector(".tl-row")!);
    });
    expect(readItem.querySelector(".tc-body")!.textContent).toContain("# Readme");

    // Missing paths are not marked openable and do not spawn a file context menu.
    const missingItem = container.querySelector<HTMLElement>('[data-tool-call-id="read-missing"]')!;
    expect(missingItem.querySelector(".tl-file-link")).toBeNull();
    fireEvent.contextMenu(missingItem.querySelector(".tl-row")!);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([
    ["src/App.tsx:42:8", { column: 8 }], ["src/App.tsx:42-60:raw", { endLine: 60 }],
    ["src/App.tsx#L42C8", { column: 8 }], ["src/App.tsx#L42C8-L60C9", { column: 8, endLine: 60, endColumn: 9 }],
  ] as const)("opens %s with all available coordinates", async (path, location) => {
    const { openFile } = setupHost();
    const { container } = render(
      <I18nProvider forcedLanguage="en">
        <PreviewSurface preview={false}>
          <BatchChain items={[{ kind: "tool", tool: { toolCallId: "read-line", toolName: "read", status: "succeeded", arguments: { path } } }]} batchKey="line-selector" />
        </PreviewSurface>
      </I18nProvider>,
    );
    const fileButton = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>(".tl-file-link");
      expect(button).not.toBeNull();
      return button!;
    });
    await act(async () => { fireEvent.click(fileButton); });
    expect(openFile).toHaveBeenCalledWith({ path: "src/App.tsx", line: 42, ...location, workspaceId: "ws-1", targetId: null, region: "right" });
  });

  it("provides a dedicated right-click menu for tool files with right/float open, explorer reveal, and add-to-conversation", async () => {
    const { openFile, actions } = setupHost();
    const items: ChainItem[] = [
      {
        kind: "tool",
        tool: {
          toolCallId: "read-2",
          toolName: "read",
          status: "succeeded",
          arguments: { path: "src/App.tsx", offset: 42 },
        },
      },
    ];
    const { container } = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <BatchChain items={items} batchKey="chain-menu" />
        </PreviewSurface>
      </I18nProvider>,
    );

    const fileBtn = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>(".tl-file-link");
      expect(button).not.toBeNull();
      return button!;
    });

    fireEvent.contextMenu(fileBtn, { clientX: 120, clientY: 160 });
    expect(screen.getByRole("menu")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("menuitem", { name: "在浮窗中打开" }));
    });
    expect(openFile).toHaveBeenCalledWith({
      path: "src/App.tsx",
      line: 42,
      workspaceId: "ws-1",
      targetId: null,
      region: "float",
      forceRegion: true,
    });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(fileBtn, { clientX: 120, clientY: 160 });
    fireEvent.click(screen.getByRole("menuitem", { name: "在文件树中定位" }));
    expect(actions.revealInExplorer).toHaveBeenCalledWith("ws-1", "src/App.tsx");

    fireEvent.contextMenu(fileBtn, { clientX: 120, clientY: 160 });
    fireEvent.click(screen.getByRole("menuitem", { name: "添加到对话" }));
    expect(actions.addContext).toHaveBeenCalledWith({
      kind: "location", targetId: null,
      path: "src/App.tsx",
      label: "App.tsx",
      lines: [42, 42],
    });
  });

  it("opens Grep, Glob, LSP, and Find body files/directories in the right sidebar or file browser", async () => {
    const { openFile, openBrowser } = setupHost((path) => (path === "src/components" ? "directory" : "file"));

    const grepTool: ToolView = {
      toolCallId: "grep-1",
      toolName: "grep",
      status: "succeeded",
      result: {
        type: "toolResult",
        toolCallId: "grep-1",
        isError: false,
        data: { matches: [{ file: "src/styles.css", line: 18, text: ".btn { color: red; }" }] },
      },
    };
    const grepView = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <ToolBody tool={grepTool} />
        </PreviewSurface>
      </I18nProvider>,
    );
    const grepFileBtn = await waitFor(() => {
      const btn = grepView.container.querySelector<HTMLButtonElement>("button.tt-file.is-openable");
      expect(btn).not.toBeNull();
      return btn!;
    });
    await act(async () => { fireEvent.click(grepFileBtn); });
    expect(openFile).toHaveBeenLastCalledWith({
      path: "src/styles.css",
      workspaceId: "ws-1",
      targetId: null,
      region: "right",
    });
    const hitRow = grepView.container.querySelector<HTMLElement>(".tt-hit.is-openable")!;
    await act(async () => { fireEvent.click(hitRow); });
    expect(openFile).toHaveBeenLastCalledWith({
      path: "src/styles.css",
      line: 18,
      workspaceId: "ws-1",
      targetId: null,
      region: "right",
    });
    grepView.unmount();

    const globTool: ToolView = {
      toolCallId: "glob-1",
      toolName: "glob",
      status: "succeeded",
      result: {
        type: "toolResult",
        toolCallId: "glob-1",
        isError: false,
        data: { files: ["src/components/", "src/App.tsx"] },
      },
    };
    const globView = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <ToolBody tool={globTool} />
        </PreviewSurface>
      </I18nProvider>,
    );
    const globButtons = await waitFor(() => {
      const list = [...globView.container.querySelectorAll<HTMLButtonElement>("button.tt-file.is-openable")];
      expect(list).toHaveLength(2);
      return list;
    });
    await act(async () => { fireEvent.click(globButtons[0]!); });
    expect(openBrowser).toHaveBeenCalledWith({ path: "src/components", workspaceId: "ws-1", targetId: null });
    await act(async () => { fireEvent.click(globButtons[1]!); });
    expect(openFile).toHaveBeenLastCalledWith({ path: "src/App.tsx", workspaceId: "ws-1", targetId: null, region: "right" });
    globView.unmount();

    const lspTool: ToolView = {
      toolCallId: "lsp-1",
      toolName: "lsp",
      status: "succeeded",
      result: {
        type: "toolResult",
        toolCallId: "lsp-1",
        isError: false,
        data: { refs: [{ file: "src/index.ts", line: 7, text: "export const a = 1;" }] },
      },
    };
    const lspView = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <ToolBody tool={lspTool} />
        </PreviewSurface>
      </I18nProvider>,
    );
    const lspBtn = await waitFor(() => {
      const btn = lspView.container.querySelector<HTMLButtonElement>(".lsp-file-link");
      expect(btn).not.toBeNull();
      return btn!;
    });
    await act(async () => { fireEvent.click(lspBtn); });
    expect(openFile).toHaveBeenLastCalledWith({ path: "src/index.ts", line: 7, workspaceId: "ws-1", targetId: null, region: "right" });
    lspView.unmount();

    const findTool: ToolView = {
      toolCallId: "find-1",
      toolName: "find",
      status: "succeeded",
      result: {
        type: "toolResult",
        toolCallId: "find-1",
        isError: false,
        data: { hits: [{ rel: "docs/guide.md", contentScore: 0.9, ranges: [{ start: 12, end: 15, snippet: "## Usage" }] }] },
      },
    };
    const findView = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <ToolBody tool={findTool} />
        </PreviewSurface>
      </I18nProvider>,
    );
    const findDetails = findView.container.querySelector<HTMLDetailsElement>("details.tc-find-hit")!;
    const findBtn = await waitFor(() => {
      const btn = findView.container.querySelector<HTMLButtonElement>(".tc-find-file-link");
      expect(btn).not.toBeNull();
      return btn!;
    });
    await act(async () => { fireEvent.click(findBtn); });
    expect(openFile).toHaveBeenLastCalledWith({ path: "docs/guide.md", workspaceId: "ws-1", targetId: null, region: "right" });
    expect(findDetails.open).toBe(false);
    findView.unmount();
  });

  it.each([1, 7])("keeps a %i-file diff inert only while collapsed and opens expanded file rows", async (count) => {
    const { openFile } = setupHost();
    const view = render(
      <I18nProvider forcedLanguage="en">
        <PreviewSurface preview={false}>
          <TurnDiffCard files={Array.from({ length: count }, (_, index) => ({
            path: `src/file-${index}.ts`, name: `file-${index}.ts`, dir: "src/", add: 1, del: 0,
          }))} />
        </PreviewSurface>
      </I18nProvider>,
    );
    const panel = view.container.querySelector<HTMLElement>(".turn-diff-panel")!;
    const toggle = view.container.querySelector<HTMLButtonElement>(".turn-diff-toggle")!;
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    expect(panel.hasAttribute("inert")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const row = await view.findByRole("button", { name: /file-0\.ts/ });
    await act(async () => { fireEvent.click(row); });
    expect(openFile).toHaveBeenLastCalledWith({ path: "src/file-0.ts", workspaceId: "ws-1", targetId: null, region: "right" });

    if (count > 6) {
      fireEvent.click(toggle);
      expect(panel.hasAttribute("inert")).toBe(false);
      await act(async () => { fireEvent.keyDown(row, { key: "Enter" }); });
      expect(openFile).toHaveBeenCalledTimes(2);
    }
    fireEvent.click(toggle);
    expect(panel.hasAttribute("inert")).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("supports TurnDiffCard opening, Markdown FileLink context menu, and preview mode with honest disabled desktop items", async () => {
    const { openFile } = setupHost();
    const diffView = render(
      <I18nProvider forcedLanguage="zh">
        <PreviewSurface preview={false}>
          <TurnDiffCard
            files={[{ path: "src/main.ts", name: "main.ts", dir: "src/", add: 3, del: 1 }]}
            defaultOpen
          />
          <FileLink href="src/main.ts" inline>src/main.ts</FileLink>
        </PreviewSurface>
      </I18nProvider>,
    );

    const diffRow = await waitFor(() => {
      const row = diffView.container.querySelector<HTMLElement>(".turn-diff-row.is-openable");
      expect(row).not.toBeNull();
      return row!;
    });
    await act(async () => { fireEvent.click(diffRow); });
    expect(openFile).toHaveBeenCalledWith({ path: "src/main.ts", workspaceId: "ws-1", targetId: null, region: "right" });

    const link = await waitFor(() => {
      const anchor = diffView.container.querySelector<HTMLAnchorElement>("a.file-reference");
      expect(anchor).not.toBeNull();
      return anchor!;
    });
    fireEvent.contextMenu(link, { clientX: 80, clientY: 80 });
    expect(screen.getByRole("menuitem", { name: "在右侧栏打开" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "在浮窗中打开" })).toBeTruthy();
    diffView.unmount();

    // Preview mode: openable without Host resolver; desktop-only actions are disabled.
    const previewOpen = vi.fn();
    stops.push(registerFileOpener("tool-file-test", previewOpen));
    const previewItems: ChainItem[] = [
      {
        kind: "tool",
        tool: {
          toolCallId: "preview-read",
          toolName: "read",
          status: "succeeded",
          arguments: { path: "conversation/useConversationScroll.ts" },
        },
      },
    ];
    const previewView = render(
      <I18nProvider forcedLanguage="en">
        <PreviewSurface preview>
          <BatchChain items={previewItems} batchKey="preview-chain" />
        </PreviewSurface>
      </I18nProvider>,
    );
    const previewBtn = previewView.container.querySelector<HTMLButtonElement>(".tl-file-link")!;
    expect(previewBtn).not.toBeNull();
    await act(async () => { fireEvent.click(previewBtn); });
    expect(previewOpen).toHaveBeenCalledWith({
      path: "conversation/useConversationScroll.ts",
      workspaceId: "ws-1",
      targetId: null,
      region: "right",
    });
    fireEvent.contextMenu(previewBtn, { clientX: 40, clientY: 40 });
    expect(screen.getByRole("menuitem", { name: "Open in Right Sidebar" })).toBeTruthy();
    expect((screen.getByRole("menuitem", { name: "Open with System App" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
