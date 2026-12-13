import { describe, expect, it } from "vitest";
import { analyzeTable, planChart } from "@omp-vendor/auto-graph";
import { nativeTableFigure } from "./native-table-chart";
import { validateSvgFigure } from "./SvgFigureImage";
import { closePartialSvg } from "@omp-vendor/svg-source";
describe("native Studio figures", () => {
  it("uses native numeric inference and safely escapes table labels in generated charts", () => {
    const figure = nativeTableFigure({
      header: ["Model", "Latency"],
      rows: [
        ["<script>alert(1)</script> & unsafe", "10 ms"],
        ["B", "20 ms"],
        ["C", "40 ms"],
        ["D", "60 ms"],
      ],
    });
    expect(figure?.svg).not.toContain("<script>");
    expect(figure?.svg).toContain("&amp;");
    expect(figure?.alt).toContain("Latency");
    expect(
      nativeTableFigure({
        header: ["Name", "Status"],
        rows: [
          ["A", "Ready"],
          ["B", "Stopped"],
        ],
      }),
    ).toBeUndefined();
  });
  it.each([
    ["calendar", ["Day", "Commits"], Array.from({ length: 63 }, (_, i) => [new Date(Date.UTC(2026, 1, i + 1)).toISOString().slice(0, 10), String(i % 13)])],
    ["sankey", ["From", "To", "Requests"], [["Gateway", "API", "135"], ["Gateway", "Cache", "90"], ["API", "Cache", "15"], ["API", "Worker", "70"]]],
    ["treemap", ["Agent", "Tokens spent", "Share"], [31, 20, 16, 12, 10, 7, 4].map((n, i) => [`Agent ${i}`, `${n}k`, `${n}%`])],
    ["scatter", ["Scorer", "Sequential p50", "Throughput at concurrency 16"], [["Native", "72.2 ms", "11.8 req/s"], ["Python", "99.5 ms", "8.2 req/s"], ["Optimized", "82.1 ms", "9.6 req/s"]]],
    ["scorecard", ["Model", "Tests", "Cost", "Time"], [["A", "24/24", "$4", "2 ms"], ["B", "18/24", "$5", "5 ms"], ["C", "19/24", "$7", "9 ms"]]],
  ] satisfies [string, string[], string[][]][])("renders a safe %s from table data", (kind, header, rows) => {
    expect(planChart(analyzeTable(header, rows))?.kind).toBe(kind);
    const figure = nativeTableFigure({ header, rows });
    expect(figure?.alt).toBeTruthy();
    validateSvgFigure(figure!.svg);
  });
  it("rejects chart requests beyond the explicit row budget", () => {
    expect(() =>
      nativeTableFigure({
        header: ["X", "Y"],
        rows: Array.from({ length: 2001 }, (_, i) => [
          String(i),
          String(i * i),
        ]),
      }),
    ).toThrow(/2,000 row/);
  });
  it("closes streamed SVG with the native helper and rejects executable or external resources", () => {
    const closed = closePartialSvg(
      '<svg viewBox="0 0 100 50"><g><rect width="12" height="8"/><path d="',
    );
    expect(closed).toBe(
      '<svg viewBox="0 0 100 50"><g><rect width="12" height="8"/></g></svg>',
    );
    validateSvgFigure(closed!);
    validateSvgFigure(
      '<svg><defs><linearGradient id="a"/></defs><rect fill="url(#a)" width="12" height="8"/></svg>',
    );
    expect(() =>
      validateSvgFigure(
        '<svg><image href="https://example.com/private.png"/></svg>',
      ),
    ).toThrow(/external/);
    expect(() =>
      validateSvgFigure("<svg><script>alert(1)</script></svg>"),
    ).toThrow(/Executable/);
    expect(() => validateSvgFigure('<svg onload="alert(1)"/>')).toThrow(
      /event handlers/,
    );
    expect(() => validateSvgFigure("<svg><rect></svg>")).toThrow(
      /incomplete|invalid/,
    );
  });
});
