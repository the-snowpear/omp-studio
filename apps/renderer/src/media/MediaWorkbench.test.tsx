import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "../preview/mode";
import { MediaWorkbench } from "./MediaWorkbench";
import { useMediaCatalog } from "./useMediaCatalog";

function DemoWorkbench({ client, onInsert }: { client: StudioClient; onInsert?: (text: string) => void }) {
  const catalog = useMediaCatalog(client);
  return <MediaWorkbench catalog={catalog} client={client} available={false} onInsert={onInsert} onArtifactsChanged={() => {}} />;
}
beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });
it("reviews demo media requests, inserts transcription only on click, and never calls Host", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient; const insert = vi.fn();
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}><PreviewModeProvider switchEnabled>
    <DemoWorkbench client={client} onInsert={insert} />
  </PreviewModeProvider></I18nProvider>;
  const view = render(page("zh"));
  expect(insert).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /转写音频.*已完成/ }));
  fireEvent.click(screen.getByRole("button", { name: "放入主对话输入框" })); expect(insert).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "A preview image" } });
  fireEvent.click(screen.getByRole("button", { name: "检查生成请求" }));
  expect(screen.getByLabelText("确认媒体请求")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认提交媒体任务" }));
  await screen.findByDisplayValue("演示任务已完成。真实结果会保存到产物库。");
  view.rerender(page("en"));
  expect(screen.getByDisplayValue(/Demo task completed/)).toBeTruthy();
  expect(screen.getByDisplayValue("A preview image")).toBeTruthy();
  view.rerender(page("zh"));
  expect(screen.getByDisplayValue(/演示任务已完成/)).toBeTruthy();
  expect(client.command).not.toHaveBeenCalled(); expect(client.query).not.toHaveBeenCalled();
});

it("defers reference thumbnails until drawer opens and clears video-only aspect ratios on switch to image", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <DemoWorkbench client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  // Collapsed reference drawer must not eagerly mount <img> thumbnails.
  expect(container.querySelectorAll(".mw-ref-grid img").length).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: /参考图片/ }));
  expect(container.querySelectorAll(".mw-ref-grid img").length).toBeGreaterThan(0);

  // Choose video-only 21:9, switch back to image, and verify 21:9 is not carried into the image request.
  fireEvent.click(screen.getByRole("tab", { name: "生成视频" }));
  fireEvent.click(screen.getByRole("radio", { name: "21:9" }));
  fireEvent.click(screen.getByRole("tab", { name: "生成图片" }));
  fireEvent.change(screen.getByLabelText("提示词"), { target: { value: "clean ratio" } });
  fireEvent.click(screen.getByRole("button", { name: "检查生成请求" }));
  const review = screen.getByLabelText("确认媒体请求");
  expect(review.textContent).not.toContain("21:9");
});

it("keeps selected references and asks for fewer when switching to Stencil Grok", () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = { command: vi.fn(), query: vi.fn() } as unknown as StudioClient;
  function Gallery() {
    const catalog = useMediaCatalog(client);
    const image = catalog.inputs.find(row => row.kind === "image")!;
    const inputs = Array.from({ length: 6 }, (_, i) => ({ ...image, artifactId: `image-${i}`, name: `ref-${i}.png` }));
    return <MediaWorkbench client={client} available={false} catalog={{ ...catalog, inputs }} onArtifactsChanged={() => {}} />;
  }
  const page = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
    <PreviewModeProvider switchEnabled><Gallery /></PreviewModeProvider>
  </I18nProvider>;
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("button", { name: /参考图片/ }));
  for (const checkbox of screen.getAllByRole("checkbox", { name: /ref-/ })) fireEvent.click(checkbox);
  fireEvent.click(screen.getByText("使用原生角色链"));
  fireEvent.click(screen.getByRole("option", { name: /Grok Imagine Image 2.0/ }));
  expect(screen.getByText(/此模型最多支持 5 张/)).toBeTruthy();
  view.rerender(page("en"));
  expect(screen.getByText(/supports up to 5 reference images/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Review request" }).disabled).toBe(true);
  view.rerender(page("zh"));
  fireEvent.click(screen.getByRole("checkbox", { name: /ref-0/ }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "检查生成请求" }).disabled).toBe(false);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /ref-0/ }).disabled).toBe(true);
  expect(client.command).not.toHaveBeenCalled();
  expect(client.query).not.toHaveBeenCalled();
});
