import { cleanup, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ManagedBrowserApi, ManagedBrowserPresentation } from "@omp-studio/studio-protocol";
import { useBrowserPresentation } from "./useBrowserPresentation";

afterEach(() => {
  cleanup();
  delete document.body.dataset.windowInteracting;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("parks the page once and retains its still until native presentation completes", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 300));
  let restored!: () => void;
  const visible: boolean[] = [];
  const api = {
    present: async (state: ManagedBrowserPresentation) => {
      visible.push(state.visible);
      if (state.visible && visible.length > 1) await new Promise<void>(resolve => { restored = resolve; });
    },
    snapshot: vi.fn(async () => "data:image/jpeg;base64,AA=="),
  } as unknown as ManagedBrowserApi;
  function Page({ ready }: { ready: boolean }) {
    const viewport = useRef<HTMLDivElement>(null);
    useBrowserPresentation({ api, viewport, document, sessionId: "chat", surfaceId: "surface", pageId: "page", readyDocument: ready ? "loaded" : null, visible: true, onError: message => { throw Error(message); } });
    return <div ref={viewport} />;
  }
  const { container, rerender } = render(<Page ready={false} />);
  const still = () => container.querySelector<HTMLImageElement>(".mb-drag-snapshot");
  await waitFor(() => expect(visible).toEqual([true]));
  expect(api.snapshot).not.toHaveBeenCalled();
  rerender(<Page ready />);
  await waitFor(() => expect(api.snapshot).toHaveBeenCalledOnce());
  document.body.dataset.windowInteracting = "drag";
  await waitFor(() => expect(still()?.src).toContain("image/jpeg"));
  container.style.transform = "translate3d(80px, 12px, 0)";
  await new Promise(requestAnimationFrame);
  expect(visible).toEqual([true, false]);
  delete document.body.dataset.windowInteracting;
  await waitFor(() => expect(visible).toEqual([true, false, true]));
  expect(still()).not.toBeNull();
  restored();
  await waitFor(() => expect(still()).toBeNull());
});
