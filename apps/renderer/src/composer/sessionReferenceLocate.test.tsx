import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioClientImpl } from "@omp-studio/client";
import type { ClientQueryRequest, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { createContractFixtureApi } from "@omp-studio/testkit";
import type { RemoteApi } from "../../../desktop/src/remote/shared";
import { I18nProvider } from "../i18n";
import { PreviewModeProvider } from "../preview/PreviewContext";
import { ExecutionTargets } from "../workspaces/ExecutionTargets";
import { SessionReferencesProvider, useSessionReferences } from "./SessionReferences";

const workspaceId = "project-a" as WorkspaceId;
const other = "project-b" as WorkspaceId;
const prefix = "019344B4";
const full = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
const second = "019344b4-5c01-7450-a3c4-fc7a91c3d6fc";
const entry = (sessionId: string, status = "active") => ({ sessionId, title: "Design review", status });

function mountReferences(client: StudioClient, onOpenLegacy = vi.fn()) {
  const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider forcedLanguage="en"><PreviewModeProvider>
    <ExecutionTargets client={client}>{() => <SessionReferencesProvider workspaceId={workspaceId} onOpenLegacy={onOpenLegacy}>
      {children}
    </SessionReferencesProvider>}</ExecutionTargets>
  </PreviewModeProvider></I18nProvider>;
  return renderHook(useSessionReferences, { wrapper }).result;
}

afterEach(() => {
  cleanup();
  globalThis.ompStudioRemote = undefined;
  window.history.replaceState(null, "", "/");
});

it("searches only the selected Host and project for @, but keeps candidates from all connected Hosts for a paste", async () => {
  const fixture = createContractFixtureApi();
  const client = new StudioClientImpl(fixture);
  const localQuery = vi.spyOn(client, "query").mockResolvedValue([{ workspaceId, entry: entry(full) }] as never);
  const remoteQuery = vi.fn(async (_id: string, request: ClientQueryRequest) => ({ ok: true, queryName: request.queryName, result: [
    { workspaceId, entry: entry(full) }, { workspaceId, entry: entry(second, "archived") },
    { workspaceId: other, entry: entry(second) }, // An older exact-ID Host may ignore workspaceId.
  ] }));
  globalThis.ompStudioRemote = {
    list: async () => ({ profiles: [{ id: "ssh", name: "Server", host: "example", platform: "linux" }], statuses: [{ id: "ssh", state: "connected" }] }),
    onChanged: () => () => {}, onEvent: () => () => {}, bootstrap: () => fixture.bootstrap(), query: remoteQuery,
  } as unknown as RemoteApi;
  const actions = mountReferences(client);
  await waitFor(() => expect(actions.current).toBeTruthy());
  await act(async () => {
    const found = await actions.current!.locate(prefix, { targetId: "ssh", workspaceId });
    expect(found.map(row => [row.targetId, row.workspaceId, row.sessionId, row.archived])).toEqual([
      ["ssh", workspaceId, full, undefined], ["ssh", workspaceId, second, true],
    ]);
  });
  // The workspace catalog is loaded independently on both Hosts at startup.
  expect(localQuery.mock.calls.filter(([name]) => name !== "projects.list")).toEqual([]);
  expect(remoteQuery.mock.calls.map(([, request]) => request).filter(request => request.queryName !== "projects.list"))
    .toEqual([{ queryName: "history.locate", input: { sessionId: prefix, workspaceId } }]);
  const all = await actions.current!.locate(prefix);
  expect(all.map(row => [row.targetId, row.workspaceId, row.sessionId])).toEqual([
    [null, workspaceId, full], ["ssh", workspaceId, full], ["ssh", workspaceId, second], ["ssh", other, second],
  ]);
  expect(await actions.current!.locate(prefix, { targetId: "disconnected" })).toEqual([]);
});

it("still uses exact hits from a legacy history list and reads and opens the selected canonical ID", async () => {
  const client = new StudioClientImpl(createContractFixtureApi());
  const archived = entry(full, "archived");
  const query = vi.spyOn(client, "query").mockImplementation(async name => {
    if (name === "history.locate") throw new Error("Unknown query");
    if (name === "projects.list") return { activeWorkspaceId: workspaceId, workspaces: [
      { workspaceId, name: "Project", active: true }, { workspaceId: other, name: "Other" },
    ] } as never;
    if (name === "history.list") return { entries: [archived] } as never;
    if (name === "session.transcript.readPage") return { items: [] } as never;
    throw new Error(name);
  });
  const open = vi.fn();
  const actions = mountReferences(client, open);
  const scope = { targetId: null, workspaceId };
  expect(await actions.current!.locate(prefix, scope)).toEqual([]); // One list row cannot confirm a unique prefix.
  const [source] = await actions.current!.locate(full, scope);
  expect(source).toMatchObject({ sessionId: full, workspaceId, archived: true });
  expect(query.mock.calls.filter(([name]) => name === "history.list").map(([, input]) => input)).toEqual([
    { workspaceId, sessionId: prefix, limit: 1 }, { workspaceId, sessionId: full, limit: 1 },
  ]);
  await actions.current!.read(prefix, source!, false, new AbortController().signal);
  expect(query).toHaveBeenCalledWith("session.transcript.readPage", { sessionId: full });
  await actions.current!.open(prefix, source!);
  expect(open).toHaveBeenCalledWith(archived, workspaceId);
});

it("uses only preview fixtures, respects the project scope and prefers the exact preview ID over longer IDs", async () => {
  window.history.replaceState(null, "", "/?preview=1&marks=off");
  const client = new StudioClientImpl(createContractFixtureApi());
  const query = vi.spyOn(client, "query");
  const actions = mountReferences(client);
  expect((await actions.current!.locate("preview-session-t1")).map(row => row.sessionId)).toEqual(["preview-session-t1"]);
  const archived = await actions.current!.locate("PREVIEW-SESSION-T", { targetId: null, workspaceId: "p2" });
  expect(archived).toMatchObject([{ sessionId: "preview-session-t6", archived: true, workspaceId: "p2" }]);
  expect(await actions.current!.locate("preview-session-t6", { targetId: "ssh" })).toEqual([]);
  expect(query).not.toHaveBeenCalled();
});
