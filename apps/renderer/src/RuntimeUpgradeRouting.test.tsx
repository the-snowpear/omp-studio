import {act,cleanup,renderHook,waitFor} from "@testing-library/react";
import {afterEach,expect,it,vi} from "vitest";
import type {BtwSnapshot, StudioClient} from "@omp-studio/client-contract";
import {invokeUpgrade} from "./runtimeUpgrade";
import {loadMentions} from "./composer/mentions";
import {useBtwSession} from "./btw/useBtwSession";
const upgradeState = vi.hoisted(() => ({ available: true }));
vi.mock("./runtimeUpgrade",()=>({useUpgradeAvailable:()=>upgradeState.available,invokeUpgrade:vi.fn()}));
vi.mock("./hostError", async importOriginal => ({ ...await importOriginal<typeof import("./hostError")>(), waitReceipt: vi.fn() }));
import { waitReceipt } from "./hostError";
afterEach(()=>{cleanup();vi.clearAllMocks();upgradeState.available = true;});
it("activates the viewed archive before reading or asking, without borrowing the live session's BTW", async () => {
 const steps: string[] = [];
 const prepareTarget = vi.fn(async () => { steps.push("resume viewed"); });
 vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
  steps.push(kind);
  if (kind === "btw.history.list") return { sessionId: "viewed", topics: [] };
  throw Error(kind);
 });
 vi.mocked(waitReceipt).mockResolvedValue({ ephemeralId: "viewed-question", branchToken: "token", status: "running" });
 const client = { command: vi.fn(async () => { steps.push("ask viewed"); return { requestId: "ask" }; }) } as unknown as StudioClient;
 const { result } = renderHook(() => useBtwSession({
  snapshot: { sessionId: "other", ephemeralId: "other-btw", status: "running", text: "unrelated answer" },
  client, preview: false, sessionId: "viewed", targetActive: false, prepareTarget, canCommand: true,
 }));
 expect(result.current.snapshot).toBeNull();
 expect(invokeUpgrade).not.toHaveBeenCalled();
 await act(async () => { await result.current.refreshHistory?.(); });
 expect(steps).toEqual(["resume viewed", "btw.history.list"]);
 steps.length = 0;
 const question = "a".repeat(70000);
 await act(async () => { expect(await result.current.ask(question, true)).toBe(true); });
 expect(steps).toEqual(["resume viewed", "ask viewed"]);
 expect(client.command).toHaveBeenCalledWith("btw.ask", { question });
});

it("uses the negotiated BTW read path, including after reconnecting to an older runtime", async () => {
  const { invokeUpgrade: invoke } = await vi.importActual<typeof import("./runtimeUpgrade")>("./runtimeUpgrade");
  const history = { sessionId: "parent", topicId: "topic", turns: [] };
  let version = 2;
  const client = {
    query: vi.fn().mockResolvedValue(history),
    command: vi.fn().mockResolvedValue({ requestId: "read" }),
    getState: () => ({ connection: { capabilityManifest: { capabilities: [{ id: "runtime.views.workbenchRead", grade: "stable", version }] } } }),
  } as unknown as StudioClient;
  const read = () => invoke(client, "btw.history.read", { topicId: "topic" });
  expect(await read()).toEqual(history);
  expect(client.command).not.toHaveBeenCalled();
  version = 1;
  vi.mocked(waitReceipt).mockResolvedValue({ result: history });
  expect(await read()).toEqual(history);
  expect(client.query).toHaveBeenCalledTimes(1);
  expect(client.command).toHaveBeenCalledWith("btw.history.read", { topicId: "topic" });
});

it("stages large BTW images only when the runtime can resolve them", async () => {
  const image = { type: "image" as const, mimeType: "image/png" as const, data: "YWJj".repeat(360_000) };
  let version = 1;
  const uploads: { uploadId: string; sessionId: string; data: string; final: boolean }[] = [];
  const client = {
    command: vi.fn().mockResolvedValue({ requestId: "ask" }),
    query: vi.fn(async (kind, input) => {
      if (kind === "capabilities.get") return { capabilities: [{ id: "composer.image.stage", grade: "implemented", version }] };
      if (kind === "composer.image.stage") { uploads.push(input); return { staged: input.final }; }
      throw Error(kind);
    }),
  } as unknown as StudioClient;
  vi.mocked(waitReceipt).mockResolvedValue({ ephemeralId: "question", status: "running" });
  const { result } = renderHook(() => useBtwSession({ snapshot: null, client, preview: false, sessionId: "parent", canCommand: true }));
  await act(async () => { expect(await result.current.ask("compare", true, [image])).toBe(false); });
  expect(result.current.error).toContain("1 MiB");
  expect(uploads).toHaveLength(0);
  expect(client.command).not.toHaveBeenCalled();

  version = 2;
  await act(async () => { expect(await result.current.ask("compare", true, [image])).toBe(true); });
  expect(uploads.length).toBeGreaterThan(1);
  expect(uploads.map(chunk => chunk.data).join("") === image.data).toBe(true);
  expect(uploads.at(-1)).toMatchObject({ sessionId: "parent", final: true });
  expect(client.command).toHaveBeenCalledWith("btw.ask", {
    question: "compare", images: [{ type: "stagedImage", uploadId: uploads[0]!.uploadId, mimeType: "image/png" }],
  });
});

it("keeps a receipt-ahead BTW running and cancellable while browsing another topic", async () => {
 vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
  if (kind === "btw.history.list") return { sessionId: "parent", topics: [] };
  if (kind === "btw.history.read") return { sessionId: "parent", topicId: "topic", turns: [{ question: "first", answer: "answer", status: "complete", createdAt: 1, updatedAt: 2 }] };
  if (kind === "btw.followUp") return { ephemeralId: "new-running-round", status: "running" };
  throw Error(kind);
 });
 vi.mocked(waitReceipt).mockResolvedValue({ aborted: true });
 const client = { command: vi.fn().mockResolvedValue({ requestId: "stop" }) } as unknown as StudioClient;
 const { result } = renderHook(() => useBtwSession({ snapshot: null, client, preview: false, sessionId: "parent", canCommand: true }));
 await act(async () => { await result.current.selectTopic?.("topic"); });
 await act(async () => { await result.current.ask("continue"); });
 await act(async () => { await result.current.selectTopic?.("another-topic"); });
 expect(result.current.running).toBe(true);
 expect(result.current.canAsk).toBe(false);
 expect(result.current.canAbort).toBe(true);
 await act(async () => { await result.current.abort(); });
 expect(client.command).toHaveBeenCalledWith("btw.abort", { ephemeralId: "new-running-round" });
});
it("keeps an inline topic selected and releases the busy state after an earlier question is accepted", async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(waitReceipt).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
    if (kind === "btw.history.list") return { sessionId: "parent", topics: [] };
    if (kind === "btw.history.read") return { sessionId: "parent", topicId: "other", turns: [
      { question: "second", answer: "other answer", status: "complete", createdAt: 1, updatedAt: 2 },
    ] };
    throw Error(kind);
  });
  const client = { command: vi.fn().mockResolvedValue({ requestId: "ask" }) } as unknown as StudioClient;
  const { result } = renderHook(() => useBtwSession({ snapshot: null, client, preview: false, sessionId: "parent", canCommand: true }));
  let accepted!: Promise<boolean>;
  await act(async () => { accepted = result.current.ask("first", true); });
  expect(result.current.pending).toBe(true);
  await act(async () => { await result.current.selectTopic?.("other"); });
  await act(async () => {
    finish({ topicId: "first", ephemeralId: "sent", status: "running" });
    await accepted;
  });
  expect(result.current.pending).toBe(false);
  expect(result.current.snapshot?.text).toBe("other answer");
  expect(result.current.selectedTopicId).toBe("other");
  expect(await accepted).toBe(true);
});

it("updates the original injection after visiting another topic while the receipt was pending", async () => {
  const injection = { id: "live:0", before: "", after: "", text: "note", state: "ready" as const };
  const snapshot = { ephemeralId: "now", topicId: "live", status: "completed" as const, text: "reply", injection };
  let finish!: (value: unknown) => void;
  vi.mocked(waitReceipt).mockReturnValue(new Promise(resolve => { finish = resolve; }));
  vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind, payload) => {
    if (kind === "btw.history.list") return { sessionId: "parent", topics: [] };
    if (kind === "btw.history.read" && "topicId" in payload) return { sessionId: "parent", topicId: payload.topicId, turns: [
      { question: "question", answer: "reply", status: "complete", createdAt: 1, updatedAt: 2 },
    ] };
    throw Error(kind);
  });
  const client = { command: vi.fn().mockResolvedValue({ requestId: "send" }) } as unknown as StudioClient;
  const { result } = renderHook(() => useBtwSession({ snapshot, client, preview: false, sessionId: "parent", canCommand: true }));
  await waitFor(() => expect(result.current.selectedTopicId).toBe("live"));
  let sent!: Promise<void>;
  await act(async () => { sent = result.current.inject!("live:0"); });
  expect(result.current.snapshot?.injection?.state).toBe("sending");
  await act(async () => { await result.current.selectTopic?.("other"); });
  await act(async () => { finish({ sent: true }); await sent; });
  expect(result.current.selectedTopicId).toBe("other");
  await act(async () => { await result.current.selectTopic?.("live"); });
  expect(result.current.snapshot?.injection?.state).toBe("sent");
});

for (const status of ["cancelled", "error", "interrupted"] as const) {
 it(`continues ${status} BTW history with its images without replacing it with a new topic`, async () => {
  const image = { type: "image" as const, mimeType: "image/png" as const, data: "aW1hZ2U=" };
  vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
   if (kind === "btw.history.list") return { sessionId: "parent", topics: [] };
   if (kind === "btw.history.read") return { sessionId: "parent", topicId: "topic", turns: [{ question: "first", images: [image], answer: "partial", status, createdAt: 1, updatedAt: 2 }] };
   if (kind === "btw.followUp") return { ephemeralId: "next", status: "running" };
   throw Error(kind);
  });
  const client = { command: vi.fn() } as unknown as StudioClient;
  const { result } = renderHook(() => useBtwSession({ snapshot: null, client, preview: false, sessionId: "parent", canCommand: true }));
  await act(async () => { await result.current.selectTopic?.("topic"); });
  expect(result.current.questionImages).toEqual([image]);
  await act(async () => { expect(await result.current.ask("continue", false, [image])).toBe(true); });
  expect(result.current.snapshot).toMatchObject({ question: "continue", status: "running", text: "", turnIndex: 1 });
  expect(result.current.turns?.[0]?.status).toBe(status);
  expect(invokeUpgrade).toHaveBeenCalledWith(client, "btw.followUp", { topicId: "topic", question: "continue", images: [image] });
  expect(client.command).not.toHaveBeenCalled();
 });
}
it("real model mentions request current Runtime candidates instead of the file/agent menus",async()=>{
 vi.mocked(invokeUpgrade).mockResolvedValue({sessionId:"parent",mentions:[],available:[{selector:"provider/model",name:"Model",image:true}],activeModelImage:true});
 const client={query:vi.fn()} as unknown as StudioClient;
 expect(await loadMentions(client,"^","model")).toEqual([{kind:"model",id:"provider/model",name:"provider/model",label:"Model",detail:"provider/model"}]);
 expect(invokeUpgrade).toHaveBeenCalledWith(client,"session.models.mentions",{});
 expect(client.query).not.toHaveBeenCalled();
});
it("a selected historical BTW topic dispatches a follow-up and does not overwrite it with a new ask",async()=>{
 vi.mocked(invokeUpgrade).mockImplementation(async (_client,kind) => {
  if(kind==="btw.history.list")return {sessionId:"parent",topics:[]};
  if(kind==="btw.history.read")return {sessionId:"parent",topicId:"topic",turns:[{question:"first",answer:"answer",status:"complete",createdAt:1,updatedAt:2}]};
  if(kind==="btw.followUp")return {ephemeralId:"next",status:"running"};
  throw new Error("Unexpected operation "+kind);
 });
 const client={command:vi.fn()} as unknown as StudioClient;
 const {result}=renderHook(()=>useBtwSession({snapshot:null,client,preview:false,sessionId:"parent",canCommand:true}));
 await act(async()=>{await result.current.selectTopic?.("topic");});
 await waitFor(()=>expect(result.current.snapshot?.status).toBe("completed"));
 await act(async()=>{expect(await result.current.ask("next question")).toBe(true);});
 expect(invokeUpgrade).toHaveBeenCalledWith(client,"btw.followUp",{topicId:"topic",question:"next question"});
 expect(client.command).not.toHaveBeenCalled();
});

it("keeps legacy BTW snapshots visible when the Runtime has no history capability", async () => {
 upgradeState.available = false;
 vi.mocked(waitReceipt).mockResolvedValue({ ephemeralId: "legacy", branchToken: "branch", status: "running" });
 const client = { command: vi.fn().mockResolvedValue({ requestId: "ask" }) } as unknown as StudioClient;
 const initial = { snapshot: { ephemeralId: "legacy", status: "completed" as const, text: "legacy answer" }, client, preview: false, sessionId: "parent", canCommand: true };
 const { result } = renderHook(() => useBtwSession(initial));
 await act(async () => { expect(await result.current.ask("question")).toBe(true); });
 expect(result.current.snapshot?.text).toBe("legacy answer");
 expect(result.current.canBranch).toBe(true);
});

it("retains the new branch token while its receipt is ahead of the first live snapshot", async () => {
 vi.mocked(invokeUpgrade).mockResolvedValue({ sessionId: "parent", topics: [] });
 vi.mocked(waitReceipt).mockResolvedValue({ ephemeralId: "next", branchToken: "next-token", status: "running" });
 const client = { command: vi.fn().mockResolvedValue({ requestId: "ask" }) } as unknown as StudioClient;
 const old: BtwSnapshot = { ephemeralId: "old", topicId: "old", sessionId: "parent", status: "completed", text: "previous answer" };
 const { result, rerender } = renderHook(({ snapshot }: { snapshot: BtwSnapshot }) => useBtwSession({ snapshot, client, preview: false, sessionId: "parent", canCommand: true }), { initialProps: { snapshot: old } });
 await act(async () => { expect(await result.current.ask("next question", true)).toBe(true); });
 expect(result.current.startedAt).not.toBeNull();
 rerender({ snapshot: { ephemeralId: "next", topicId: "next", sessionId: "parent", status: "completed", text: "next answer" } });
 expect(result.current.canBranch).toBe(true);
});

it("waits for the active session before loading BTW history once per switch", async () => {
 const client = {} as StudioClient;
 const topics = [{ topicId: "local", question: "Local question", status: "complete" as const, updatedAt: 1, turnCount: 1 }];
 vi.mocked(invokeUpgrade).mockResolvedValue({ sessionId: "ready", topics });
 const { result, rerender } = renderHook(({ sessionId, canCommand }) => useBtwSession({
  snapshot: null, client, preview: false, sessionId, canCommand,
 }), { initialProps: { sessionId: "opening", canCommand: false } });
 expect(invokeUpgrade).not.toHaveBeenCalled();
 rerender({ sessionId: "ready", canCommand: true });
 await waitFor(() => expect(result.current.topics).toEqual(topics));
 expect(invokeUpgrade).toHaveBeenCalledOnce();
});

it("clears the previous session's topic list while the next history request is pending", async () => {
 vi.mocked(invokeUpgrade).mockResolvedValue({ sessionId: "parent", topics: [{ topicId: "old", question: "old question", status: "complete", updatedAt: 1, turnCount: 1 }] });
 const client = {} as StudioClient;
 const { result, rerender } = renderHook(({ sessionId }) => useBtwSession({ snapshot: null, client, preview: false, sessionId, canCommand: true }), { initialProps: { sessionId: "parent" } });
 await waitFor(() => expect(result.current.topics).toHaveLength(1));
 vi.mocked(invokeUpgrade).mockReturnValue(new Promise(() => {}) as never);
 rerender({ sessionId: "other" });
 expect(result.current.topics).toEqual([]);
});

for (const followUp of [false, true]) {
 it(`ignores a delayed ${followUp ? "follow-up" : "ask"} receipt after switching sessions`, async () => {
  let complete!: (value: unknown) => void;
  const delayed = new Promise(resolve => { complete = resolve; });
  vi.mocked(invokeUpgrade).mockImplementation(async (_client, kind) => {
   if (kind === "btw.history.list") return { sessionId: "parent", topics: [] };
   if (kind === "btw.history.read") return { sessionId: "parent", topicId: "topic", turns: [{ question: "first", answer: "answer", status: "complete", createdAt: 1, updatedAt: 2 }] };
   if (kind === "btw.followUp") return delayed as never;
   throw new Error("Unexpected operation");
  });
  vi.mocked(waitReceipt).mockReturnValue(delayed);
  const client = { command: vi.fn().mockResolvedValue({ requestId: "ask" }) } as unknown as StudioClient;
  const { result, rerender } = renderHook(({ sessionId }) => useBtwSession({ snapshot: null, client, preview: false, sessionId, canCommand: true }), { initialProps: { sessionId: "parent" } });
  if (followUp) await act(async () => { await result.current.selectTopic?.("topic"); });
  let sent!: Promise<boolean>;
  act(() => { sent = result.current.ask("late question"); });
  rerender({ sessionId: "other" });
  await act(async () => {
   complete({ ephemeralId: "late", branchToken: "old-token", status: "running" });
   expect(await sent).toBe(false);
  });
  expect(result.current.selectedTopicId).toBeNull();
  expect(result.current.turns).toEqual([]);
  expect(result.current.canBranch).toBe(false);
  expect(result.current.question).toBe("");
 });
}
