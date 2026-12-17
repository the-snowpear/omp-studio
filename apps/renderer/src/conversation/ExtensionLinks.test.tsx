import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import { ExtensionLinksProvider } from "./ExtensionLinks";
import { MarkdownInline } from "./markdown";
import { PreviewSurface } from "../preview/PreviewContext";

afterEach(cleanup);

it("routes a registered custom URL to its conversation's extension and keeps unsupported schemes inert", async () => {
  const query = vi.fn(async () => ({ schemes: ["studio-test"] }));
  const command = vi.fn(async () => { throw new Error("extension target closed"); });
  const client = { query } as unknown as Pick<StudioClient, "query">;
  const actions = { command, subscribe: vi.fn() } as unknown as Pick<StudioClient, "command" | "subscribe">;
  const { container } = render(<ExtensionLinksProvider client={client} actions={actions} sessionId="main" sourceSessionId="child-session" agentId="worker"><MarkdownInline text="[Open](studio-test:details/1) [Unknown](unknown:run) [Unsafe](javascript:alert) · studio-test://one · `studio-test://two`" /></ExtensionLinksProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Open" }));
  expect(screen.getByRole("button", { name: "studio-test://one" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "studio-test://two" })).toBeTruthy();
  await screen.findByText("extension target closed");
  expect(command).toHaveBeenCalledWith("extensions.links.activate", { sessionId: "main", sourceSessionId: "child-session", agentId: "worker", url: "studio-test:details/1" });
  expect(container.querySelector("a")).toBeNull();
  expect(screen.queryByRole("button", { name: "Unknown" })).toBeNull();
});

it("isolates nested previews and read-only text from the active conversation's extension", async () => {
  const query = vi.fn(async () => ({ schemes: ["studio-demo"] }));
  const command = vi.fn(async () => { throw new Error("extension should stay idle"); });
  const client = { query, command, subscribe: vi.fn() } as unknown as StudioClient;
  const { rerender } = render(<ExtensionLinksProvider client={client} actions={client} sessionId="main">
    <MarkdownInline text="[Ready](studio-demo:ready)" />
    <MarkdownInline preset="tool-output" text="[Tool](studio-demo:execute)" />
    <PreviewSurface preview><MarkdownInline text="[Demo](studio-demo:show)" /></PreviewSurface>
  </ExtensionLinksProvider>);
  await screen.findByRole("button", { name: "Ready" });
  expect(screen.queryByRole("button", { name: "Tool" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Demo" }));
  rerender(<ExtensionLinksProvider client={client} actions={client} sessionId="archive" enabled={false}>
    <MarkdownInline text="[Ready](studio-demo:ready)" />
  </ExtensionLinksProvider>);
  expect(screen.queryByRole("button", { name: "Ready" })).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
  expect(command).not.toHaveBeenCalled();
});
