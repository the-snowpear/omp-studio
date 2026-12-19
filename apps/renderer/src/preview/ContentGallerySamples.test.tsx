import { cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { PreviewSurface } from "./PreviewContext";
import { ContentGallerySamples } from "./ContentGallerySamples";

// Keep the GLB and large Mermaid examples out of jsdom. The sample's prose,
// patched diff, user bubble and document reader all exercise production views.
vi.mock("../graphics/GraphicPreview", () => ({ GraphicPreview: () => null }));
vi.mock("../conversation/LazyMermaid", () => ({ LazyMermaid: () => null }));
vi.mock("../diagrams/MermaidFigure", () => ({ DiagramFigure: () => null }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps the gallery's expanded source, user action and full output across language changes", async () => {
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL() { return "blob:glb"; }
    static override revokeObjectURL() {}
  });
  const gallery = (lang: "zh" | "en") => <I18nProvider forcedLanguage={lang}>
    <PreviewSurface preview><ContentGallerySamples /></PreviewSurface>
  </I18nProvider>;
  const { container, rerender } = render(gallery("zh"));
  const toggle = container.querySelector(".md-omission button[aria-expanded]")!;
  const user = within(container.querySelector<HTMLElement>('[data-item-id="content-gallery-user"]')!);
  fireEvent.click(user.getByRole("button", { name: "取消" }));
  fireEvent.click(container.querySelector(".md-show-lines")!);
  fireEvent.click(container.querySelector("summary")!);
  fireEvent.click(toggle);
  await waitFor(() => expect(container.querySelector(".md-expanded-field")?.textContent).toContain("[build 72]"));
  for (const lang of ["en", "zh"] as const) {
    rerender(gallery(lang));
    expect(user.getByText(lang === "en" ? "Cancelled" : "已取消")).toBeTruthy();
    expect(container.querySelector("details[open]")).toBeTruthy();
    expect(container.querySelector(".md-show-lines")).toBeNull();
    expect(container.querySelector(".md-expanded-field")?.textContent).toContain("[build 72]");
    expect(container.querySelectorAll(".md-callout")).toHaveLength(5);
    expect(container.querySelectorAll(".md-omission.is-disabled button")).toHaveLength(0);
    expect(container.querySelectorAll(".ev-user .cm-chip-image")).toHaveLength(1);
  }
});
