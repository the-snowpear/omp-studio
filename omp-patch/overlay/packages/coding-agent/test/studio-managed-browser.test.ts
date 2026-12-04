import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { AgentSession } from "../src/session/agent-session";
import { StudioManagedBrowserService } from "../src/studio/services/managed-browser-service";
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
