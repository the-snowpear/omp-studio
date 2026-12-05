import { expect, mock, spyOn, test } from "bun:test";
import type { EvalPreludeDefinition } from "../src/eval/preludes";
import type { ToolSession } from "../src/tools";
import * as tabSupervisor from "../src/tools/browser/tab-supervisor";
import type { TabSession } from "../src/tools/browser/tab-supervisor";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentSession } from "../src/session/agent-session";
import { StudioBrowserActivity, StudioManagedBrowserService } from "../src/studio/services/managed-browser-service";
import { ownsPage } from "../src/tools/browser/tab-protocol";
import { DownloadManager } from "../src/tools/browser/downloads";
import type { Browser, Page } from "puppeteer-core";

test("managed relay waits for in-flight actions before handing the chat to the user", async () => {
	const directory = await fs.mkdtemp(path.join(os.tmpdir(), "studio-managed-browser-"));
	const service = new StudioManagedBrowserService({ sessionId: "browser-test-chat" } as AgentSession, {
		enabled: true,
		directory,
	});
	let socket: WebSocket | undefined;
	try {
		const prepared = await service.prepare("browser-test-chat");
		expect(prepared.descriptorId).not.toContain("managed/");
		const descriptor = JSON.parse(
			await fs.readFile(path.join(directory, "managed-browser", prepared.descriptorId), "utf8"),
		);
		expect(new URL(descriptor.endpoint).port).not.toBe("0");
		expect((await fetch(new URL("/json/version", descriptor.endpoint))).status).toBe(404);
		socket = new WebSocket(descriptor.endpoint.replace("http:", "ws:") + "/ext");
		const opened = Promise.withResolvers<void>();
		socket.addEventListener("open", () => opened.resolve());
		await opened.promise;
		socket.send(
			JSON.stringify({
				t: "hello",
				userAgent: "test",
				browserVersion: "130.0.0",
				tabs: [],
				attachedTabIds: [],
				discardedTabsProtocol: 1,
				instanceId: "studio-test",
				browserSession: "run-one",
			}),
		);
		const replies = new Map<number, PromiseWithResolvers<void>>();
		socket.addEventListener("message", event => {
			const message = JSON.parse(String(event.data));
			if (message.t === "studioControlResult") replies.get(message.id)?.resolve();
		});
		const control = (mode: string, id: number) => {
			const reply = Promise.withResolvers<void>();
			replies.set(id, reply);
			socket!.send(JSON.stringify({ t: "studioControl", id, control: mode }));
			return reply.promise;
		};
		await control("agent", 1);
		const release = await service.begin();
		let completed = false;
		const taking = control("human", 2).then(() => {
			completed = true;
		});
		await Bun.sleep(30);
		expect(completed).toBe(false);
		await expect(service.begin()).rejects.toThrow("user controls");
		release();
		await taking;
		await expect(service.begin()).rejects.toThrow("user controls");
		await control("agent", 3);
		(await service.begin())();
	} finally {
		socket?.close();
		service.dispose();
		await Bun.sleep(20);
		await fs.rm(directory, { recursive: true, force: true });
	}
});

test("managed Runtime workers borrow pages so cleanup cannot close Desktop state", () => {
	const base = {
		mode: "attach" as const,
		browserWSEndpoint: "ws://local",
		safeDir: "/tmp",
		uploadDir: "/tmp/uploads",
		page: { kind: "create" as const },
	};
	expect(ownsPage({ ...base, studioManaged: true })).toBe(false);
	expect(ownsPage(base)).toBe(true);
});

test("embedded download waits settle from native relay events for the selected target", async () => {
	const connection = new EventEmitter();
	const page = new EventEmitter();
	const sent: string[] = [];
	const browser = {
		_connection: Object.assign(connection, {
			createSession() {
				throw new Error("Relay downloads use the root connection");
			},
			send: async (method: string) => {
				sent.push(method);
				return { setting: null };
			},
		}),
	} as unknown as Browser;
	const downloads = new DownloadManager(browser, page as unknown as Page, "embedded-page", {
		perTab: false,
		relay: true,
		notice: () => false,
	});
	await downloads.start();
	const waiting = downloads.wait();
	await Bun.sleep(0);
	const item = {
		id: 1,
		url: "https://example.test/report",
		finalUrl: "https://example.test/report",
		filename: "report.txt",
		suggestedFilename: "report.txt",
		mime: "text/plain",
		totalBytes: 5,
		fileSize: 5,
		bytesReceived: 5,
		state: "complete",
	};
	try {
		connection.emit("OMP.download", { targetId: "different-page", download: item });
		expect(downloads.list()).toEqual([]);
		connection.emit("OMP.download", { targetId: "embedded-page", download: item });
		expect(await waiting).toMatchObject({ path: "report.txt", bytes: 5, state: "complete" });
		expect(sent).toContain("OMP.armDownloads");
	} finally {
		await downloads.close();
	}
});

test("browser activity observes existing act, expect and form results without making any extra paid calls", async () => {
	let value: unknown;
	let failure: Error | undefined;
	const original = mock(async () => {
		if (failure) throw failure;
		return { content: [{ type: "text" as const, text: "Native outcome" }], details: { value } };
	});
	const definition: EvalPreludeDefinition = {
		name: "browser",
		documentation: "",
		javascript: "",
		python: "",
		exports: ["browser"],
		invoke: original,
	};
	const toolSession = { getEvalPreludes: () => [definition] } as unknown as ToolSession;
	const session = {
		sessionId: "activity-chat",
		studioEvalKernelOwnerId: "activity-owner",
		studioToolSession: toolSession,
	} as unknown as AgentSession;
	const tab = { name: "activity-chat::main", ownerSessionId: "activity-owner" } as TabSession;
	const get = spyOn(tabSupervisor, "getTab").mockImplementation(name => (name === tab.name ? tab : undefined));
	const activity = new StudioBrowserActivity(session);
	const invoke = (parameters: unknown, toolCallId: string) =>
		definition.invoke!(parameters, { session: toolSession, toolCallId });
	try {
		expect(activity.read(tab)).toEqual([]);
		expect(original).not.toHaveBeenCalled();
		value = { ref: "e12", role: "button", label: "Export report", acted: "click", probability: 0.96 };
		const result = await invoke({ action: "act", app: "embedded", intent: "Open the report" }, "activity-act");
		expect(result.details).toEqual({ value });
		expect(activity.read(tab)).toMatchObject([
			{
				method: "act",
				intent: "Open the report",
				status: "completed",
				confidence: 0.96,
				matchedAction: { ref: "e12", role: "button", label: "Export report", action: "click" },
			},
		]);
		value = false;
		await invoke({ action: "expect", condition: "The report has downloaded" }, "activity-expect");
		expect(activity.read(tab).at(-1)).toMatchObject({
			method: "expect",
			pass: false,
			status: "rejected",
			rejection: "Native outcome",
		});
		expect(activity.read(tab).at(-1)).not.toHaveProperty("confidence");
		value = { selector: "#export", fields: [{ name: "format" }, { name: "scope" }] };
		await invoke({ action: "call", chain: [{ method: "form", args: ["#export"] }] }, "activity-form");
		expect(activity.read(tab).at(-1)).toMatchObject({
			method: "form",
			intent: "#export",
			fields: 2,
			status: "completed",
		});
		failure = new Error("Native action rejected: no matching element");
		await expect(invoke({ action: "act", intent: "Find a missing action" }, "activity-rejected")).rejects.toBe(
			failure,
		);
		expect(activity.read(tab).at(-1)).toMatchObject({
			status: "rejected",
			rejection: "Error: Native action rejected: no matching element",
		});
		expect(original).toHaveBeenCalledTimes(4);
		activity.read(tab);
		expect(original).toHaveBeenCalledTimes(4);
		activity.dispose();
		expect(definition.invoke).toBe(original);
	} finally {
		activity.dispose();
		get.mockRestore();
	}
});

test("browser activity does not record another chat's tab or change the original invocation", async () => {
	const original = mock(async () => ({ content: [], details: { value: true } }));
	const definition: EvalPreludeDefinition = {
		name: "browser",
		documentation: "",
		javascript: "",
		python: "",
		exports: ["browser"],
		invoke: original,
	};
	const toolSession = { getEvalPreludes: () => [definition] } as unknown as ToolSession;
	const tab = { name: "shared-tab", ownerSessionId: "other-chat" } as TabSession;
	const get = spyOn(tabSupervisor, "getTab").mockReturnValue(tab);
	const activity = new StudioBrowserActivity({
		sessionId: "this-chat",
		studioEvalKernelOwnerId: "this-owner",
		studioToolSession: toolSession,
	} as unknown as AgentSession);
	try {
		const parameters = { action: "expect", name: tab.name, condition: "Document ready" };
		const context = { session: toolSession, toolCallId: "foreign-activity" };
		await definition.invoke!(parameters, context);
		expect(original).toHaveBeenCalledTimes(1);
		expect(original).toHaveBeenCalledWith(parameters, context);
		expect(activity.read(tab)).toEqual([]);
	} finally {
		activity.dispose();
		get.mockRestore();
	}
});
