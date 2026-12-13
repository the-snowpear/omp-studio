import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { I18nProvider } from "./i18n";
import { PreviewModeProvider } from "./preview/PreviewContext";
import { PREVIEW_MODE_STORAGE_KEY } from "./preview/mode";
import { secondaryRead } from "./conversationWorkspace/projectReads";
import { StatisticsPage } from "./StatisticsPage";

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

function clientReturning(dashboard: { available: boolean; url?: string; reason?: string }) {
  return {
    query: vi.fn(async (name: string) => {
      if (name === "stats.dashboard") return dashboard;
      throw new Error(`unexpected query ${name}`);
    }),
    command: vi.fn(),
    subscribe: vi.fn(),
  } as unknown as StudioClient;
}

it("embeds the loopback dashboard the Host reports", async () => {
  const client = clientReturning({ available: true, url: "http://127.0.0.1:3847/#/overview?range=all" });
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <StatisticsPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  await waitFor(() => expect(container.querySelector("iframe")).toBeTruthy());
  const frame = container.querySelector("iframe");
  expect(frame?.getAttribute("src")).toBe("http://127.0.0.1:3847/#/overview?range=all");
  expect(frame?.getAttribute("title")).toBe("OMP 统计面板");
});

it("keeps a failed iframe hidden, evicts the prefetched endpoint and retries against the Host", async () => {
  const endpoint = { available: true, url: "http://127.0.0.1:3847/#/overview" };
  const query = vi.fn().mockResolvedValueOnce(endpoint).mockResolvedValueOnce({ available: false }).mockResolvedValue(endpoint);
  const client = { query, getState: () => ({}), subscribe: () => () => {} } as unknown as StudioClient;
  const source = secondaryRead(client, "stats.dashboard", { locale: "zh" }, {});
  await source.refresh(true);
  const { container } = render(<I18nProvider forcedLanguage="zh"><PreviewModeProvider switchEnabled>
    <StatisticsPage client={client} />
  </PreviewModeProvider></I18nProvider>);
  const frame = await screen.findByTitle("OMP 统计面板");
  expect(query).toHaveBeenCalledTimes(1);
  fireEvent.load(frame);
  const retry = await screen.findByRole("button", { name: "重试" });
  expect(query).toHaveBeenLastCalledWith("stats.dashboard", { probeOnly: true });
  expect(source.peek()).toBeUndefined();
  expect(container.querySelector("iframe")).toBeNull();
  fireEvent.click(retry);
  const next = await screen.findByTitle("OMP 统计面板");
  expect(query).toHaveBeenLastCalledWith("stats.dashboard", {});
  fireEvent.load(next);
  await waitFor(() => expect(screen.queryByText("正在连接本机统计面板")).toBeNull());
  expect(container.querySelector("iframe")).toBe(next);
});

it("states the reason and renders no frame when no panel answered", async () => {
  const client = clientReturning({ available: false, reason: "未找到 OMP Runtime，无法启动本机统计面板。" });
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <StatisticsPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(await screen.findByText("未找到 OMP Runtime，无法启动本机统计面板。")).toBeTruthy();
  expect(container.querySelector("iframe")).toBeNull();
  expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
});

it("keeps the loading overlay until the Host names an endpoint", async () => {
  // An about:blank frame fires `load` immediately, so mounting one before the
  // Host answered would let the probe retire the overlay while nothing loaded.
  let resolveDashboard: ((value: { available: boolean; url?: string }) => void) | undefined;
  const client = {
    query: vi.fn(() => new Promise((resolve) => { resolveDashboard = resolve; })),
    command: vi.fn(),
    subscribe: vi.fn(),
  } as unknown as StudioClient;
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <StatisticsPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(container.querySelector("iframe")).toBeNull();
  expect(screen.getByText("正在连接本机统计面板")).toBeTruthy();
  resolveDashboard?.({ available: true, url: "http://127.0.0.1:3847/#/overview?range=all" });
  await waitFor(() => expect(container.querySelector("iframe")).toBeTruthy());
  expect(screen.getByText("正在连接本机统计面板")).toBeTruthy();
});

it("preview never fabricates an embed and never reaches the Host", async () => {
  localStorage.setItem(PREVIEW_MODE_STORAGE_KEY, "1");
  const client = clientReturning({ available: true, url: "http://127.0.0.1:3847/#/overview?range=all" });
  const { container } = render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <StatisticsPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  // An iframe here would claim a local service exists that preview never started.
  expect(container.querySelector("iframe")).toBeNull();
  expect(screen.getByText(/需关闭预览后查看/)).toBeTruthy();
  expect(client.query).not.toHaveBeenCalled();
  expect(client.command).not.toHaveBeenCalled();
});

it("hides demo copy in preview when marks=false", () => {
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = clientReturning({ available: false });
  render(
    <I18nProvider forcedLanguage="zh">
      <PreviewModeProvider switchEnabled>
        <StatisticsPage client={client} />
      </PreviewModeProvider>
    </I18nProvider>,
  );
  expect(screen.queryByText(/演示/)).toBeNull();
  expect(screen.queryByText(/关闭预览/)).toBeNull();
});
