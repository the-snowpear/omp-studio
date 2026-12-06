import { useRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { agentFocusSupported, useAgentViewFocus } from "./useAgentViewFocus";

afterEach(cleanup);

function Pane({ client, agentId, enabled = true }: { client: StudioClient; agentId: string; enabled?: boolean }) {
  const ref = useRef<HTMLElement | null>(null);
  useAgentViewFocus(ref, client, enabled, agentId);
  return <section ref={ref}><button>{agentId}</button></section>;
}

function host() {
  const command = vi.fn(async () => ({ requestId: "focus" }));
  return { client: { command } as unknown as StudioClient, command };
}

describe("focused agent view", () => {
  it("signals only the actively focused pane, deduplicates, and clears focus outside it", () => {
    const { client, command } = host();
    const panes = (agentId: string) => <><Pane client={client} agentId={agentId} /><Pane client={client} agentId="second" /><button>main</button></>;
    const view = render(panes("first"));
    expect(command).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("button", { name: "first" }));
    act(() => screen.getByRole("button", { name: "first" }).focus());
    expect(command.mock.calls).toEqual([["agent.view.focus", { agentId: "first" }]]);
    view.rerender(panes("first-updated"));
    expect(command).toHaveBeenLastCalledWith("agent.view.focus", { agentId: "first-updated" });
    act(() => screen.getByRole("button", { name: "second" }).focus());
    fireEvent.pointerDown(screen.getByRole("button", { name: "second" }));
    expect(command.mock.calls).toEqual([
      ["agent.view.focus", { agentId: "first" }],
      ["agent.view.focus", { agentId: "first-updated" }],
      ["agent.view.focus", { agentId: "second" }],
    ]);
    act(() => screen.getByRole("button", { name: "main" }).focus());
    expect(command).toHaveBeenLastCalledWith("agent.view.focus", { agentId: null });
    fireEvent.pointerDown(screen.getByRole("button", { name: "main" }));
    expect(command).toHaveBeenCalledTimes(4);
  });

  it("clears the previous client before reporting a pane in another session and on unmount", () => {
    const first = host(), second = host();
    const view = render(<><Pane client={first.client} agentId="first" /><Pane client={second.client} agentId="second" /></>);
    fireEvent.pointerDown(screen.getByRole("button", { name: "first" }));
    fireEvent.pointerDown(screen.getByRole("button", { name: "second" }));
    expect(first.command.mock.calls).toEqual([["agent.view.focus", { agentId: "first" }], ["agent.view.focus", { agentId: null }]]);
    expect(second.command).toHaveBeenCalledExactlyOnceWith("agent.view.focus", { agentId: "second" });
    view.unmount();
    expect(second.command).toHaveBeenLastCalledWith("agent.view.focus", { agentId: null });
  });

  it("stops reporting when the focused pane becomes disabled and reports again when reenabled", () => {
    const { client, command } = host();
    const pane = (enabled: boolean) => <Pane client={client} agentId="first" enabled={enabled} />;
    const view = render(pane(true));
    act(() => screen.getByRole("button").focus());
    expect(command).toHaveBeenCalledExactlyOnceWith("agent.view.focus", { agentId: "first" });
    view.rerender(pane(false));
    fireEvent.pointerDown(document.body);
    expect(command).toHaveBeenCalledTimes(1);
    view.rerender(pane(true));
    expect(command).toHaveBeenCalledTimes(2);
    expect(command).toHaveBeenLastCalledWith("agent.view.focus", { agentId: "first" });
  });

  it("does not signal disabled/preview panes or unavailable capability entries", () => {
    const { client, command } = host();
    render(<Pane client={client} agentId="preview" enabled={false} />);
    fireEvent.pointerDown(screen.getByRole("button"));
    act(() => screen.getByRole("button").focus());
    expect(command).not.toHaveBeenCalled();
    expect(agentFocusSupported(undefined)).toBe(false);
    expect(agentFocusSupported({ capabilities: [{ id: "agent.send" }] })).toBe(false);
    expect(agentFocusSupported({ capabilities: [{ id: "agent.view.focus", grade: "unavailable" }] })).toBe(false);
    expect(agentFocusSupported({ capabilities: [{ id: "agent.view.focus", grade: "stable" }] })).toBe(true);
  });
});
