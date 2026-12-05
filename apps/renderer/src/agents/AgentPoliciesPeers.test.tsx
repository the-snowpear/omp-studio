import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioClient } from "@omp-studio/client-contract";
import type { AgentPeersResult } from "@omp-studio/studio-protocol";
import { AgentPeersPane } from "./AgentPeersPane";
import { AgentPolicyBadges } from "./AgentPolicyBadges";
import { HubDossierHead } from "./hub/HubDossier";
import { toHubAgent } from "./hub/projection";
import { capsFor } from "./hub/capabilities";
import { getPreviewDockAgents } from "../preview/agentDockPreview";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";

beforeEach(() => localStorage.clear());
afterEach(() => { cleanup(); localStorage.clear(); window.history.replaceState(null, "", "/"); });

function expandPeers() {
  const details = document.querySelector<HTMLDetailsElement>(".agent-peers")!;
  details.open = true;
  fireEvent(details, new Event("toggle", { bubbles: true }));
  return details;
}

const peers: AgentPeersResult = { peerMessagingEnabled: false, peers: [
  { id: "worker", agentId: "worker", displayName: "Worker", scope: "tree", status: "running", projectLabel: "console" },
  { id: "48217", displayName: "48217", scope: "external", status: "idle", projectLabel: "design-system", workspaceLabel: "review" },
] };

describe("Agent policies and peers", () => {
  it("hot-switches dossier policy badges without changing the selected agent", () => {
    const snapshot = { ...getPreviewDockAgents(true).find(agent => agent.kind !== "main")!, memoryDisabled: true, effectiveMaxEffort: "medium", peerMessagingEnabled: false };
    const agent = toHubAgent(snapshot, []);
    const head = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><HubDossierHead agent={agent} parentName={null} now={Date.now()} zh={language === "zh"}
      caps={capsFor(agent, false, undefined, false, false, true, language === "zh")} busy={false} scrolled={false}
      onBack={vi.fn()} onParent={vi.fn()} onOpen={vi.fn()} onRevive={vi.fn()} onKill={vi.fn()} onRelease={vi.fn()} /></I18nProvider>;
    const view = render(head("zh"));
    const header = document.querySelector(".hub-dossier-head");
    expect(screen.getByText("禁用长期记忆")).toBeTruthy();
    expect(screen.getByText("思考上限：medium")).toBeTruthy();
    expect(screen.getByText("跨代理通信：未开启")).toBeTruthy();
    view.rerender(head("en"));
    expect(screen.getByText("No long-term memory")).toBeTruthy();
    expect(screen.getByText("Max effort: medium")).toBeTruthy();
    expect(screen.getByText("Peer messaging off")).toBeTruthy();
    view.rerender(head("zh"));
    expect(screen.getByText("禁用长期记忆")).toBeTruthy();
    expect(document.querySelector(".hub-dossier-head")).toBe(header);
  });

  it("does not invent missing policies", () => {
    const view = render(<AgentPolicyBadges agent={{}} />);
    expect(view.container.textContent).toBe("");
  });

  it("lazily reads a real sanitized roster and preserves expansion across zh → en → zh", async () => {
    const query = vi.fn(async () => peers);
    const client = { query } as unknown as StudioClient;
    const content = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><AgentPeersPane client={client} available sessionId="parent" /></I18nProvider>;
    const view = render(content("zh"));
    expect(query).not.toHaveBeenCalled();
    const details = expandPeers();
    expect(await screen.findByText("design-system · review")).toBeTruthy();
    expect(query).toHaveBeenCalledExactlyOnceWith("agent.peers.list", { sessionId: "parent" });
    expect(within(screen.getByRole("region", { name: "当前子代理树" })).getByText("Worker")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "跨项目外部 Peer" })).getAllByText("48217")).toHaveLength(2);
    expect(screen.queryByText("演示")).toBeNull();
    view.rerender(content("en"));
    expect(screen.getByRole("region", { name: "External peers" })).toBeTruthy();
    expect(screen.getByText("Peer messaging off")).toBeTruthy();
    view.rerender(content("zh"));
    expect(screen.getByText("跨代理通信：未开启")).toBeTruthy();
    expect(details.open).toBe(true);
    expect(query).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("uses preview peers without querying Host (marks=%s)", async marks => {
    window.history.replaceState(null, "", marks ? "/?preview=1" : "/?preview=1&marks=off");
    const query = vi.fn();
    const content = (language: "zh" | "en") => <I18nProvider forcedLanguage={language}><PreviewModeProvider switchEnabled><AgentPeersPane client={{ query } as unknown as StudioClient} available={false} /></PreviewModeProvider></I18nProvider>;
    const view = render(content("zh"));
    const details = expandPeers();
    expect(await screen.findByText("design-system · review")).toBeTruthy();
    expect(Boolean(screen.queryByText("演示"))).toBe(marks);
    view.rerender(content("en"));
    expect(screen.getByRole("region", { name: "Current tree" })).toBeTruthy();
    expect(Boolean(screen.queryByText("Demo"))).toBe(marks);
    view.rerender(content("zh"));
    expect(screen.getByRole("region", { name: "当前子代理树" })).toBeTruthy();
    expect(details.open).toBe(true);
    expect(query).not.toHaveBeenCalled();
  });

  it("shows an honest empty state when the real peer read fails", async () => {
    const query = vi.fn(async () => { throw new Error("unavailable"); });
    render(<I18nProvider forcedLanguage="en"><AgentPeersPane client={{ query } as unknown as StudioClient} available sessionId="parent" /></I18nProvider>);
    expandPeers();
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("The current Runtime has no peer roster available."));
    expect(screen.queryByText("design-system · review")).toBeNull();
  });
});
