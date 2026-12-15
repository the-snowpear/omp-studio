import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionCapabilitiesBar } from "./SessionCapabilitiesBar";

afterEach(cleanup);

const single = { browser: { active: true } };
const multiple = { ...single, computer: { active: true } };

it("retires a focused capability as soon as it disappears", () => {
  const onFocus = vi.fn();
  const { rerender } = render(<SessionCapabilitiesBar capabilities={single} onFocus={onFocus} />);
  const button = screen.getByRole("button");
  button.focus();
  rerender(<SessionCapabilitiesBar capabilities={undefined} onFocus={onFocus} />);
  expect(button).toHaveProperty("disabled", true);
  button.click();
  expect(onFocus).not.toHaveBeenCalled();
});

it.each([undefined, single])("closes the portal when the list shrinks to %j", capabilities => {
  const onFocus = vi.fn();
  const { rerender } = render(<SessionCapabilitiesBar capabilities={multiple} onFocus={onFocus} />);
  fireEvent.click(screen.getByRole("button"));
  expect(screen.getAllByRole("menuitem")).toHaveLength(2);
  rerender(<SessionCapabilitiesBar capabilities={capabilities} onFocus={onFocus} />);
  expect(screen.queryByRole("menu")).toBeNull();
  rerender(<SessionCapabilitiesBar capabilities={multiple} onFocus={onFocus} />);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(screen.getAllByRole("menuitem")[0]!);
  expect(onFocus).toHaveBeenCalledExactlyOnceWith({ kind: "browser" });
});
