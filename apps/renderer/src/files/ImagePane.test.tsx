import { useEffect, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { stubAnnotationCanvas } from "../test/annotationCanvas";
import { I18nProvider } from "../i18n";
import { ImageHeaderTools, ImagePane, useImageView, type ImageView } from "./ImagePane";
import { toSourcePoint } from "./imageEdit";

class TestPointerEvent extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerId = init.pointerId ?? 1; }
}
beforeEach(() => {
  stubAnnotationCanvas();
  vi.stubGlobal("PointerEvent", TestPointerEvent);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Harness({ onView, preview = false, marks = true }: { onView?: (view: ImageView) => void; preview?: boolean; marks?: boolean }) {
  const [view, setView] = useImageView("shot.png\u0000v1"), [notice, setNotice] = useState("");
  useEffect(() => { onView?.(view); }, [view, onView]);
  return <I18nProvider forcedLanguage="zh">
    <div className="file-pane">
      <header className="file-header"><div className="file-header-actions"><ImageHeaderTools url="blob:shot" name="shot.png" jpeg={false} view={view} onView={setView} preview={preview} marks={marks} onNotice={setNotice} /></div></header>
      <div className="file-content"><ImagePane url="blob:shot" name="shot.png" view={view} onView={setView} onInfo={() => {}} /></div>
      <output>{notice}</output>
    </div>
  </I18nProvider>;
}

/** jsdom never decodes an image, so the load event carries the natural size. */
function loadImage(width = 200, height = 100) {
  const image = document.querySelector<HTMLImageElement>(".file-image-source")!;
  Object.defineProperty(image, "naturalWidth", { value: width, configurable: true });
  Object.defineProperty(image, "naturalHeight", { value: height, configurable: true });
  fireEvent.load(image);
  return document.querySelector<HTMLImageElement>(".file-image-source")!;
}
const stage = () => document.querySelector<HTMLElement>(".file-image-stage")!;
const openEditor = () => fireEvent.click(screen.getByRole("button", { name: "编辑图片" }));

it("keeps zoom in the header and opens the editor from there", () => {
  render(<Harness />);
  expect(document.querySelector(".file-subbar")).toBeNull();
  expect(document.querySelector(".file-header .file-zoom")).not.toBeNull();
  expect(document.querySelector(".file-header .file-seg")).not.toBeNull();
  loadImage();
  fireEvent.click(screen.getByRole("button", { name: "放大" }));
  expect(screen.getByText("125%")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "1:1" }));
  expect(screen.getByText("100%")).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  openEditor();
  expect(screen.getByRole("dialog", { name: "编辑图片" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "向右旋转 90°" }));
  expect(document.querySelector<HTMLImageElement>(".file-image-source")!.style.transform).toBe("rotate(90deg) scale(1, 1)");
  fireEvent.click(screen.getByRole("button", { name: "水平翻转" }));
  expect(document.querySelector<HTMLImageElement>(".file-image-source")!.style.transform).toBe("rotate(90deg) scale(1, -1)");
  fireEvent.click(screen.getByRole("button", { name: "垂直翻转" }));
  expect(document.querySelector<HTMLImageElement>(".file-image-source")!.style.transform).toBe("rotate(90deg) scale(-1, -1)");
});

it("commits a crop only on confirm and carries it through a rotation", () => {
  render(<Harness />);
  loadImage(200, 100);
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "裁剪" }));
  expect(document.querySelector<HTMLElement>(".file-image-crop")!.style.width).toBe("160px");
  expect(stage().style.width).toBe("200px");
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(document.querySelector(".file-image-crop")).toBeNull();
  expect(stage().style.width).toBe("160px");
  expect(stage().style.height).toBe("80px");
  fireEvent.click(screen.getByRole("button", { name: "向右旋转 90°" }));
  expect(stage().style.width).toBe("80px");
  expect(stage().style.height).toBe("160px");
  fireEvent.click(screen.getByRole("button", { name: "复位" }));
  expect(stage().style.width).toBe("200px");
  expect(document.querySelector<HTMLImageElement>(".file-image-source")!.style.transform).toBe("rotate(0deg) scale(1, 1)");
});

it("preserves the selected source pixels when mirroring a rotated crop", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}) });
  let latest: ImageView | undefined;
  render(<Harness onView={view => { latest = view; }} />);
  loadImage(200, 100);
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "裁剪" }));
  const handle = document.querySelector('[data-crop="se"]')!, canvas = document.querySelector(".file-image-canvas")!;
  fireEvent.pointerDown(handle, { button: 0, clientX: 180, clientY: 90 });
  fireEvent.mouseDown(handle, { button: 0, clientX: 180, clientY: 90 });
  fireEvent.pointerMove(canvas, { clientX: 80, clientY: 40 });
  fireEvent.pointerUp(canvas, { clientX: 80, clientY: 40 });
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  expect(latest?.crop).toEqual({ x: 20, y: 10, width: 60, height: 30 });
  fireEvent.click(screen.getByRole("button", { name: "向右旋转 90°" }));
  fireEvent.click(screen.getByRole("button", { name: "水平翻转" }));
  const crop = latest!.crop!, natural = latest!.natural!;
  expect(toSourcePoint(crop.x, crop.y, natural, latest!)).toEqual({ x: 20, y: 10 });
  expect(toSourcePoint(crop.x + crop.width, crop.y + crop.height, natural, latest!)).toEqual({ x: 80, y: 40 });
});

it("draws on the image only while a tool is active", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}) });
  let latest: ImageView | undefined;
  render(<Harness onView={view => { latest = view; }} />);
  loadImage(200, 100);
  const canvas = document.querySelector(".file-image-canvas")!;
  const ink = canvas.querySelector("canvas")!.getContext("2d")!;
  const stroke = () => { fireEvent.pointerDown(canvas, { button: 0, clientX: 50, clientY: 25 }); fireEvent.mouseDown(canvas, { button: 0, clientX: 50, clientY: 25 }); fireEvent.pointerMove(canvas, { clientX: 60, clientY: 30 }); fireEvent.pointerUp(canvas, { clientX: 60, clientY: 30 }); };
  stroke();
  expect(latest?.ops).toHaveLength(0);
  expect(ink.stroke).not.toHaveBeenCalled();
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "画笔" }));
  stroke();
  expect(ink.moveTo).toHaveBeenCalledWith(50, 25);
  expect(ink.lineTo).toHaveBeenCalledWith(60, 30);
  expect(ink.stroke).toHaveBeenCalled();
  expect(latest?.ops).toEqual([expect.objectContaining({ kind: "pen", points: [{ x: 50, y: 25 }, { x: 60, y: 30 }] })]);
  expect(screen.getByRole("dialog", { name: "编辑图片" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "撤销" }));
  expect(latest?.ops).toHaveLength(0);
});

it("closes the editor on Escape and drops the uncommitted tool", () => {
  let latest: ImageView | undefined;
  render(<Harness onView={view => { latest = view; }} />);
  loadImage();
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "画笔" }));
  expect(latest?.tool).toBe("pen");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(latest?.tool).toBeNull();
});

it("hides demo notices without enabling desktop writes when preview marks are off", () => {
  const copyImage = vi.fn(), saveImage = vi.fn();
  vi.stubGlobal("ompStudioChrome", { copyImage, saveImage });
  render(<Harness preview marks={false} />);
  loadImage();
  openEditor();
  expect(screen.queryByText("预览演示中不可用")).toBeNull();
  const copy = screen.getByRole("button", { name: "复制" }) as HTMLButtonElement;
  const save = screen.getByRole("button", { name: "另存为…" }) as HTMLButtonElement;
  expect(copy.disabled).toBe(true);
  expect(save.disabled).toBe(true);
  fireEvent.click(copy);
  fireEvent.click(save);
  expect(copyImage).not.toHaveBeenCalled();
  expect(saveImage).not.toHaveBeenCalled();
});

it("keeps a text draft editable and commits the annotation on Enter", () => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, left: 0, top: 0, right: 200, bottom: 100, width: 200, height: 100, toJSON: () => ({}) });
  let latest: ImageView | undefined;
  render(<Harness onView={view => { latest = view; }} />);
  loadImage(200, 100);
  openEditor();
  fireEvent.click(screen.getByRole("button", { name: "文字" }));
  fireEvent.pointerDown(document.querySelector(".file-image-canvas")!, { button: 0, clientX: 20, clientY: 10 });
  const input = screen.getByRole("textbox");
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "QA Annotation" } });
  fireEvent.pointerDown(input, { button: 0, clientX: 25, clientY: 15 });
  fireEvent.mouseDown(input, { button: 0, clientX: 25, clientY: 15 });
  expect(screen.getByRole("textbox")).toBe(input);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.queryByRole("textbox")).toBeNull();
  const ink = document.querySelector("canvas")!.getContext("2d")!;
  expect(ink.fillText).toHaveBeenCalledWith("QA Annotation", 20, 10);
  expect(latest?.ops).toEqual([expect.objectContaining({ kind: "text", x: 20, y: 10, text: "QA Annotation" })]);
});
