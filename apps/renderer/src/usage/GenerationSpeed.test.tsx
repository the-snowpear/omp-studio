import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GenerationSpeedTelemetry, GenerationSpeedTrace } from "@omp-studio/studio-protocol";
import { I18nProvider } from "../i18n";
import { GenerationSpeed } from "./GenerationSpeed";
import { GenerationSpeedChart } from "./GenerationSpeedChart";
import { generationSpeedView } from "./generationSpeedModel";

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const start = new Date("2026-11-02T14:00:00Z").getTime();
const trace: GenerationSpeedTrace = {
  id: "second", startedAt: start + 60_000, completedAt: start + 75_000, outputTokens: 1000,
  inputTokens: 2000, totalTokens: 3000, generationMs: 10_000, ttftMs: 1000, requestCount: 2, toolCallCount: 1,
  phase: "idle", sampleSource: "local-tokenizer",
  requests: [
    { id: "r1", startedAt: start + 60_000, completedAt: start + 66_000, outputTokens: 400, generationMs: 5000, ttftMs: 1000,
      samples: [{ atMs: 1500, tps: 60 }, { atMs: 2000, tps: 80 }, { atMs: 6000, tps: 100 }] },
    { id: "r2", startedAt: start + 69_000, completedAt: start + 75_000, outputTokens: 600, generationMs: 5000, ttftMs: 1000,
      samples: [{ atMs: 1500, tps: 100 }, { atMs: 2000, tps: 120 }, { atMs: 6000, tps: 140 }] },
  ],
  tools: [{ id: "tool", tool: "bash", startedAt: start + 66_000, completedAt: start + 69_000 }],
};
const data: GenerationSpeedTelemetry = {
  turns: [{ id: "first", startedAt: start, completedAt: start + 21_000, outputTokens: 1000, generationMs: 20_000, ttftMs: 1000, requestCount: 1, toolCallCount: 0 }, trace],
  latestTurn: trace,
};
const page = (language: "zh" | "en", snapshot: GenerationSpeedTelemetry | undefined = data) =>
  <I18nProvider forcedLanguage={language}><GenerationSpeed data={snapshot} /></I18nProvider>;

it("opens on Session before Turn and weights the average by generation time", () => {
  const { container } = render(page("zh"));
  const radios = screen.getAllByRole("radio");
  expect(radios.map(radio => radio.textContent)).toEqual(["会话", "本轮"]);
  expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector("details")?.open).toBe(true);
  expect(container.querySelector(".usage-speed-meta b")?.textContent).toBe("66.7");
  expect(container.querySelector(".spd-tag text")?.textContent).toBe("66.7");
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(3);
});

it("keeps keyboard navigation independent of the minimum marker", () => {
  const session = generationSpeedView(data, "session", false).plot;
  const view = render(<GenerationSpeedChart plot={{ ...session, showMinimum: false }} />);
  let chart = view.container.querySelector(".usage-speed-chart")!;
  fireEvent.keyDown(chart, { key: "Home" });
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(view.container.querySelector(".spd-tip-v")?.textContent).toContain("100.0");

  const turn = generationSpeedView(data, "turn", false).plot;
  view.rerender(<GenerationSpeedChart key="turn" plot={{ ...turn, showMinimum: true }} />);
  chart = view.container.querySelector(".usage-speed-chart")!;
  fireEvent.keyDown(chart, { key: "Home" });
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(view.container.querySelector(".spd-tip-v")?.textContent).toContain("80.0");
});

it("retains scope, disclosure, and keyboard readings through zh → en → zh", () => {
  const view = render(page("zh"));
  fireEvent.click(screen.getByRole("radio", { name: "本轮" }));
  const chart = view.container.querySelector(".usage-speed-chart")!;
  fireEvent.focus(chart);
  fireEvent.keyDown(chart, { key: "Home" });
  expect(view.container.querySelector(".spd-tip-v")?.textContent).toContain("等待首字");
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(view.container.querySelector(".spd-tip-v")?.textContent).toContain("80.0");
  view.rerender(page("en"));
  expect(screen.getByRole("radio", { name: "Turn" }).getAttribute("aria-checked")).toBe("true");
  expect(view.container.querySelector(".spd-tip-s")?.textContent).toContain("Request 1/2");
  const details = view.container.querySelector("details")!;
  details.open = false;
  fireEvent(details, new Event("toggle"));
  view.rerender(page("zh"));
  expect(screen.getByRole("radio", { name: "本轮", hidden: true }).getAttribute("aria-checked")).toBe("true");
  expect(details.open).toBe(false);
  expect(view.container.querySelector(".usage-speed-spark path.ln")?.getAttribute("d")).not.toBe("");
});

it("preserves request gaps, exposes local estimates, and supports keyboard gap inspection", () => {
  const { container } = render(page("en"));
  fireEvent.click(screen.getByRole("radio", { name: "Turn" }));
  expect(container.querySelectorAll(".spd-data .spd-line")).toHaveLength(2);
  expect(screen.getByText(/Curve and peak estimate visible output/)).toBeTruthy();
  const chart = container.querySelector(".usage-speed-chart")!;
  fireEvent.keyDown(chart, { key: "Home" });
  for (let i = 0; i < 7; i++) fireEvent.keyDown(chart, { key: "ArrowRight" });
  expect(container.querySelector(".spd-tip-v")?.textContent).toContain("Tool");
  expect(container.querySelector(".spd-tip-s")?.textContent).toContain("bash");
  expect(container.querySelector(".spd-band")).toBeTruthy();
  fireEvent.keyDown(chart, { key: "Escape" });
  expect(container.querySelector(".spd-tip")).toBeNull();
  fireEvent.keyDown(chart, { key: "End" });
  expect(container.querySelector(".spd-tip-v")?.textContent).toContain("140.0");
});

it("does not invent old-runtime samples or mix missing generation timing into the average", () => {
  const { generationMs: _time, ...withoutTiming } = trace;
  const unknown = { ...withoutTiming, requests: trace.requests.map(({ samples: _samples, ...request }) => request) };
  const snapshot = { turns: [data.turns[0]!, unknown], latestTurn: unknown };
  const session = generationSpeedView(snapshot, "session", false);
  expect(session.plot.segments.flat()).toHaveLength(1);
  expect(session.plot.average).toBe(50);
  expect(session.note).toContain("excluded");
  const view = render(page("en", snapshot));
  fireEvent.click(screen.getByRole("radio", { name: "Turn" }));
  expect(screen.getByText("No speed samples recorded")).toBeTruthy();
  expect(view.container.querySelectorAll(".spd-data .spd-line")).toHaveLength(0);
  view.rerender(page("en", { turns: [] }));
  expect(screen.getByText("No generation yet")).toBeTruthy();
  expect(view.container.querySelector(".spd-tag")).toBeNull();
});

it("does not label a concurrently generating span as a tool gap", () => {
  const concurrent = { ...trace, tools: [{ ...trace.tools[0]!, completedAt: start + 72_000 }] };
  const view = generationSpeedView({ ...data, latestTurn: concurrent }, "turn", true);
  expect(view.plot.gaps.filter(gap => gap.label === "工具执行")).toEqual([
    expect.objectContaining({ start: 6, end: 10 }),
  ]);
  expect(view.plot.gaps.some(gap => gap.start <= 11 && gap.end > 11)).toBe(false);
});

it("does not shade observed live output as waiting while provider TTFT is still pending", () => {
  const { ttftMs: _ttft, completedAt: _end, ...request } = trace.requests[0]!;
  const live = { ...trace, phase: "generating" as const, requests: [request], tools: [] };
  const view = generationSpeedView({ ...data, latestTurn: live }, "turn", false);
  expect(view.plot.gaps).toEqual([expect.objectContaining({ start: 0, end: 1.5 })]);
  expect(view.plot.gaps.some(gap => gap.start <= 2 && gap.end > 2)).toBe(false);
});

it("updates live readings and keeps the selected range when requests complete", () => {
  const { completedAt: _end, ...active } = trace;
  const live = { ...active, phase: "generating" as const };
  const view = render(page("en", { ...data, latestTurn: live }));
  fireEvent.click(screen.getByRole("radio", { name: "Turn" }));
  expect(view.container.querySelector(".usage-speed-meta")?.textContent).toContain("live140.0tok/s");
  view.rerender(page("en", { ...data, latestTurn: { ...live, phase: "tool" } }));
  expect(view.container.querySelector(".usage-speed-meta")?.textContent).toContain("Running tool");
  view.rerender(page("en"));
  expect(screen.getByRole("radio", { name: "Turn" }).getAttribute("aria-checked")).toBe("true");
  expect(view.container.querySelector(".usage-speed-meta")?.textContent).toContain("avg100.0tok/s");
});
