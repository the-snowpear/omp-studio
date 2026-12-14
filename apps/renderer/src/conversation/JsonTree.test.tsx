import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { JsonTree } from "./JsonTree";

afterEach(cleanup);

it("packs scalar rows with absolute starting offsets and JSON quoting", () => {
  render(<JsonTree value={[...Array.from({ length: 10 }, (_, i) => i), "tail", null]} />);
  expect(screen.getByText("[0]").parentElement?.textContent).toContain("0, 1, 2");
  expect(screen.getByText("[10]").parentElement?.textContent).toContain('"tail", null');
});

it("shows both boolean symbols and minority indices", () => {
  render(<JsonTree value={Array.from({ length: 12 }, (_, i) => i !== 2 && i !== 8)} />);
  expect(screen.getByText("■■□■■■■■□■■■")).toBeTruthy();
  expect(screen.getByText("false × 2 [2, 8]")).toBeTruthy();
});

it("mounts only the selected interval and keeps its indices on expansion", async () => {
  const { container } = render(<JsonTree value={Array.from({ length: 123 }, (_, i) => i)} />);
  const group = screen.getByText("[50–99]");
  expect(group.textContent).toContain("50, 51, 52");
  expect(screen.queryByText("[60]")).toBeNull();
  fireEvent.click(group);
  expect(await screen.findByText("[60]")).toBeTruthy();
  expect(screen.queryByText("[0]")).toBeNull();
  expect(screen.queryByText("[100]")).toBeNull();
  render(<JsonTree value={Array(100000).fill(1)} />, { container });
  expect(container.querySelectorAll("summary").length).toBeLessThanOrEqual(51);
});

it("keeps nested objects and short arrays lazy", async () => {
  render(<JsonTree value={{ records: [{ key: "hidden" }] }} />);
  expect(screen.queryByText("0: {1}")).toBeNull();
  fireEvent.click(screen.getByText("records: [1]"));
  const row = await screen.findByText("0: {1}");
  expect(screen.queryByText('"hidden"')).toBeNull();
  fireEvent.click(row);
  expect(await screen.findByText('"hidden"')).toBeTruthy();
});
