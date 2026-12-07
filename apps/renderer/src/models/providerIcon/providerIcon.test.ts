import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { monogram, resolveProviderIcon } from "./providerIconModel";
import { ProviderIcon } from "./ProviderIcon";
import { ProviderIconStore } from "./providerIconStore";

describe("provider icons", () => {
  it("uses local choices before Runtime icons and restores Runtime icons in automatic mode", () => {
    const fallback = createElement("span", null, "Runtime icon");
    const view = render(createElement(ProviderIcon, { id: "test-relay", pref: { mode: "letters", letters: "LC" }, fallback }));
    expect(view.queryByText("LC")).toBeTruthy();
    expect(view.queryByText("Runtime icon")).toBeNull();
    view.rerender(createElement(ProviderIcon, { id: "test-relay", pref: { mode: "auto" }, fallback }));
    expect(view.queryByText("Runtime icon")).toBeTruthy();
    view.rerender(createElement(ProviderIcon, { id: "openai", pref: null }));
    expect(view.container.querySelector(".brand")).toBeTruthy();
    cleanup();
  });

  it("prefer a chosen source, then built-in brand by id or host, then the site icon, then letters", () => {
    const relay = { id: "erxin", name: "erxin", endpointUrl: "https://aierxin.cc/v1" };
    expect(resolveProviderIcon(relay, undefined, undefined)).toMatchObject({ kind: "letters", text: "Er" });
    expect(resolveProviderIcon(relay, undefined, "data:image/png;base64,AA")).toEqual({ kind: "image", src: "data:image/png;base64,AA" });
    expect(resolveProviderIcon({ id: "openrouter1", name: "openrouter1", endpointUrl: "https://openrouter.ai/api/v1" }, undefined, "data:x")).toEqual({ kind: "brand", brand: "openrouter" });
    expect(resolveProviderIcon(relay, { mode: "letters", letters: "AX", color: "#ff0000" }, "data:x")).toEqual({ kind: "letters", text: "AX", color: "#ff0000" });
    expect(resolveProviderIcon(relay, { mode: "upload", upload: "data:up" }, "data:x")).toEqual({ kind: "image", src: "data:up" });
    expect(monogram("merge gateway", "merge-gateway")).toBe("MG");
    expect(monogram("Zhipu / 智谱", "zhipu")).toBe("Zh");
    expect(monogram("媒体网关", "image-gateway")).toBe("媒体");
  });

  it("looks up a site icon once per new origin and not for branded providers", async () => {
    const fetcher = vi.fn(async () => ({ ok: true as const, icon: "data:image/png;base64,AA" }));
    const store = new ProviderIconStore({ persist: false, fetcher: () => fetcher });
    const providers = [
      { id: "erxin", name: "erxin", endpointUrl: "https://aierxin.cc/v1" },
      { id: "erxin-2", name: "erxin 2", endpointUrl: "https://aierxin.cc/v2" },
      { id: "openrouter1", name: "openrouter1", endpointUrl: "https://openrouter.ai/api/v1" },
    ];
    store.remember(providers);
    store.remember(providers);
    await Promise.resolve();
    await vi.waitFor(() => expect(store.getSnapshot().sites["https://aierxin.cc"]?.status).toBe("found"));
    expect(fetcher).toHaveBeenCalledTimes(1);
    store.remember([{ id: "erxin", name: "erxin", endpointUrl: "https://api.aierxin.net/v1" }]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
