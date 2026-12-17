// After check --production, run node scripts/first-send-probe.cjs [send|warm|rapid|cancel|failure|visual] [count].
// Uses an offline sandboxed production Renderer and a fresh profile for each run.
// The Host runs the production coordinator and SQLite journal against a
// deterministic delayed Runtime. No provider, real workspace or credentials.
if (!process.type) {
  const { spawnSync } = require("node:child_process");
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const result = spawnSync(require("electron"), [__filename, ...process.argv.slice(2)], {
    env,
    windowsHide: true,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else if (process.type === "renderer") {
  const { contextBridge, ipcRenderer } = require("electron");
  localStorage.setItem("omp.onboarding.completed", "workbench-0.2.0");
  localStorage.setItem("omp.startupNotice.dismissed", "incomplete-v1");
  localStorage.setItem(
    "omp.appSettings",
    JSON.stringify({ language: "zh", restoreLastSession: false, startupPage: "workbench" }),
  );
  const invoke = (...args) => ipcRenderer.invoke("probe:host", ...args);
  const signals = [];
  ipcRenderer.on("probe:mark", (_, kind, at) => signals.push({ kind, at: at - performance.timeOrigin }));
  contextBridge.exposeInMainWorld("probeSignals", () => signals.slice());
  contextBridge.exposeInMainWorld("ompStudio", {
    openContext: (scope) => invoke("context.open", scope),
    bootstrap: (context) => invoke("bootstrap", null, context),
    query: (request, context) => invoke("query", request, context),
    command: (request, context) => invoke("command", request, context),
    subscribe: (_, listener, context) => {
      const send = (_event, id, event) => {
        if ((context || "") === id) listener(event);
      };
      ipcRenderer.on("probe:event", send);
      return () => ipcRenderer.off("probe:event", send);
    },
    close: (context) => invoke("close", null, context),
  });
} else {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const fs = require("node:fs"),
    path = require("node:path");
  const { setTimeout: delay } = require("node:timers/promises");
  const { randomUUID } = require("node:crypto");
  const root = path.resolve(__dirname, "..");
  const [scenario = "send", size] = process.argv.slice(2);
  const count = scenario === "visual" ? 1 : Number(size ?? 30);
  if (
    !["send", "warm", "rapid", "cancel", "failure", "visual"].includes(scenario) ||
    !Number.isSafeInteger(count) ||
    count < 1
  )
    throw new Error("Choose a supported scenario and a positive sample count");
  fs.mkdirSync(path.join(root, "tmp"), { recursive: true });
  const base = fs.mkdtempSync(path.join(root, "tmp", "first-send-"));
  app.setPath("appData", base);
  app.setPath("userData", base);
  const deadline = setTimeout(() => app.exit(2), Math.max(120000, Number(count) * 8100));
  const now = () => performance.timeOrigin + performance.now();
  async function run() {
    const { contractFixtures } = await import("@omp-studio/testkit");
    const { MemoryClientTransport } = await import("@omp-studio/client");
    const { ConversationCoordinator } = await import("../apps/desktop/dist/src/conversation-coordinator.js");
    const { DeliveryJournal } = await import("../apps/desktop/dist/src/delivery-journal.js");
    const { snapshot, stateVersion, residents, cursor, ...fixture } = contractFixtures.bootstrap;
    const workspaceId = residents.residents[0].workspaceId;
    const manifest = {
      ...fixture.capabilityManifest,
      capabilities: [
        ...fixture.capabilityManifest.capabilities.filter((row) => row.id !== "turn.submit"),
        { id: "turn.submit", version: 3, grade: "stable" },
        { id: "composer.image.stage", version: 1, grade: "stable" },
      ],
    };
    const sessions = new Map();
    const makeBoot = (scope = {}, index = 0) => {
      const sessionId = scope.sessionId;
      return {
        ...fixture,
        conversationSubmit: true,
        conversationCancel: true,
        conversationReconcile: true,
        literalPrompt: true,
        worktreeLaunch: true,
        selected: { workspaceId, ...(sessionId && { sessionId, threadId: "thread:" + sessionId }) },
        capabilityManifest: manifest,
        cursor: String(index),
        ...(sessionId && {
          stateVersion,
          snapshot: {
            ...snapshot,
            sessionId,
            isStreaming: false,
            isCompacting: false,
            pendingMessages: 0,
            agents: [],
            jobs: [],
          },
        }),
      };
    };
    await app.whenReady();
    const window = new BrowserWindow({
      show: false,
      width: 1420,
      height: 950,
      skipTaskbar: true,
      opacity: 0,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, preload: __filename },
    });
    window.setIgnoreMouseEvents(true);
    window.showInactive();
    const web = window.webContents;
    web.session.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (_details, callback) =>
      callback({ cancel: true }),
    );
    web.on("console-message", (_event, details) => {
      if (details.level === "error") console.error("renderer", String(details.message).slice(0, 240));
    });
    web.on("preload-error", (_e, _path, error) => console.error(error));
    const captures = [];
    const mark = (kind) => {
      web.send("probe:mark", kind, now());
      if (scenario === "visual" && ["preparing", "submitted"].includes(kind)) {
        captures.push(
          delay(250).then(async () => {
            const info =
              await web.executeJavaScript(`[...document.querySelectorAll(".ev-user[data-item-id] .ev-body")].map(el=>({
            box:el.getBoundingClientRect().toJSON(),
            photos:[...el.closest(".ev-user").querySelectorAll("img")].map(img=>[img.alt,img.naturalWidth,img.naturalHeight,img.currentSrc || img.src]),
            status:el.parentElement.querySelector(".user-message-status")?.textContent,
            pending:el.closest(".ev-user").dataset.itemId.startsWith("pending:")
          }))`);
            fs.writeFileSync(path.join(base, kind + ".png"), (await web.capturePage()).toPNG());
            return info[0];
          }),
        );
      }
    };
    const peers = new Map([["", { scope: {}, sequence: 0 }]]);
    const emit = (id, row) => {
      const peer = peers.get(id);
      if (!peer) return;
      web.send("probe:event", id, {
        ...row,
        authorityEpoch: fixture.authority.authorityEpoch,
        cursor: String(++peer.sequence),
        occurredAt: new Date().toISOString(),
      });
    };
    const commandReceipt = ({ commandName, requestId }, result) => ({
      kind: "command.receipt",
      receipt: { commandName, requestId, result, status: "completed", observedAt: new Date().toISOString() },
    });
    const accepted = ({ commandName, requestId }) => ({
      commandName,
      requestId,
      status: "accepted",
      acceptedAt: new Date().toISOString(),
    });
    let issued = 0,
      written = 0,
      aborted = 0;
    const coordinator = new ConversationCoordinator(
      async (scope, signal) => {
        let sequence = 0;
        const push = (row) =>
          transport.emit({
            ...row,
            authorityEpoch: fixture.authority.authorityEpoch,
            cursor: String(++sequence),
            occurredAt: new Date().toISOString(),
          });
        const transport = new MemoryClientTransport({
          bootstrap: () => makeBoot(scope, sequence),
          query: ({ queryName }) => ({ ok: true, queryName, result: manifest }),
          command: async (request) => {
            const { input, commandName } = request;
            let result = {};
            if (commandName === "session.create") {
              mark("preparing");
              await delay(scenario === "cancel" ? 10000 : scenario === "visual" ? 1150 : 360, undefined, { signal });
              scope = { ...scope, sessionId: input.sessionId };
              result = makeBoot(scope).snapshot;
              sessions.set(input.sessionId, []);
              push({ kind: "snapshot", snapshot: result });
            } else if (commandName === "turn.submit") {
              const { clientSubmissionId, text, richText, sessionId } = input;
              mark("dispatch");
              if (scenario === "warm") await delay(320);
              const item = {
                kind: "message",
                role: "user",
                itemId: randomUUID(),
                clientSubmissionId,
                parentId: null,
                createdAt: new Date().toISOString(),
                content: [{ type: "text", text }],
                ...(richText && { richText }),
              };
              const failure = scenario === "failure";
              if (!failure) {
                sessions.get(sessionId).push(item);
                written++;
                mark("row");
                const saved = sessions.get(sessionId).length;
                const event = {
                  kind: "conversation.changed",
                  sessionId,
                  streamSeq: saved,
                  eventSeq: saved,
                  update: {
                    kind: "conversation.message.completed",
                    sessionId,
                    turnId: randomUUID(),
                    messageId: item.itemId,
                    item,
                  },
                };
                for (const [id, view] of peers) if (view.scope.sessionId === sessionId) emit(id, event);
                push(event);
              }
              result = {
                ...makeBoot(scope).snapshot,
                submission: {
                  clientSubmissionId,
                  delivery: failure ? "not-written" : "written",
                  ...(failure ? { error: "Model offline" } : { itemId: item.itemId }),
                },
              };
            } else throw Error(commandName);
            push(commandReceipt(request, result));
            return accepted(request);
          },
        });
        return transport;
      },
      await DeliveryJournal.open(base),
    );
    coordinator.subscribe((entry) => {
      if (entry.phase === "cancelled") {
        aborted++;
        mark("cancelled");
      }
      if (entry.phase === "submitted" || entry.phase === "failed") mark(entry.phase);
      for (const id of peers.keys()) emit(id, { kind: "conversation.outbox.changed", entry });
    });
    ipcMain.handle("probe:host", async (_event, action, request, id = "") => {
      if (action === "context.open") {
        const cid = randomUUID();
        peers.set(cid, { scope: request, sequence: 0 });
        return cid;
      }
      const view = peers.get(id);
      if (!view) throw Error("closed probe view");
      if (action === "close") {
        if (id) peers.delete(id);
        return;
      }
      if (action === "bootstrap") return makeBoot(view.scope, view.sequence);
      const { input, queryName, commandName } = request;
      if (action === "query") {
        let result;
        const sid = input.sessionId || input.target?.sessionId || view.scope.sessionId;
        switch (queryName) {
          case "capabilities.get":
            result = manifest;
            break;
          case "projects.list":
            result = {
              activeWorkspaceId: workspaceId,
              workspaces: [{ workspaceId, name: "Probe", active: true, lastOpenedAt: "2026-12-01T00:00:00Z" }],
            };
            break;
          case "history.list":
            result = { entries: [], total: 0 };
            break;
          case "conversation.outbox.get":
            result = coordinator.list();
            break;
          case "conversation.image.stage":
            result = coordinator.stage(view, input);
            break;
          case "conversation.open":
          case "session.transcript.readPage": {
            const page = {
              sessionId: sid,
              items: sessions.get(sid) || [],
              headCursor: "probe",
              hasMoreBefore: false,
              branchLeafId: null,
            };
            result =
              queryName === "conversation.open"
                ? {
                    target: { kind: "session", sessionId: sid, conversationSessionId: sid },
                    page,
                    live: { status: "complete", watermark: page.items.length, events: [] },
                  }
                : page;
            break;
          }
          default:
            return (
              contractFixtures.queryResponses[queryName] || {
                ok: false,
                queryName,
                error: { code: "UNAVAILABLE", message: "Offline probe" },
              }
            );
        }
        return { ok: true, queryName, result };
      }
      let result = {};
      if (commandName === "conversation.submit") {
        issued++;
        mark("received");
        result = await coordinator.admit(view, input);
      } else if (commandName === "conversation.outbox.control") {
        mark("control");
        result = await coordinator.decide(view, input);
      }
      emit(id, commandReceipt(request, result));
      return accepted(request);
    });
    try {
      await window.loadFile(path.join(root, "apps/renderer/dist/index.html"));
      const result = await web.executeJavaScript("(" + measure + ")(" + JSON.stringify(scenario) + "," + count + ")");
      Object.assign(result, { issued, written, aborted, conversations: sessions.size });
      if (scenario === "visual") {
        const [pending, saved] = await Promise.all(captures);
        if (!pending?.pending || !pending.status || !saved || saved.pending || !pending.photos[0]?.[1])
          throw Error("Missing photo, pending action or authoritative row");
        result.bubbleShift = Math.max(
          ...["x", "y", "width", "height"].map((key) => Math.abs(pending.box[key] - saved.box[key])),
        );
        if (result.bubbleShift > 1) throw Error("The first message moved by " + result.bubbleShift + " CSS px");
        if (JSON.stringify(pending.photos) !== JSON.stringify(saved.photos))
          throw Error("The first attachment changed or disappeared on confirmation");
        const { checked, missing, lostPhoto } = result.results[0];
        if (missing || lostPhoto) throw Error("User row continuity " + JSON.stringify({ checked, missing, lostPhoto }));
      }
      console.log(
        JSON.stringify({
          ...result,
          longFrames: result.longFrames.length,
          worstLongFrame: Math.max(0, ...result.longFrames.map((row) => row.ms)),
          results: undefined,
        }),
      );
      fs.writeFileSync(path.join(base, "result.json"), JSON.stringify(result));
      // Warm sessions start with one unmeasured cold turn.
      const expected = count + (scenario === "warm" ? 1 : 0);
      if (
        issued !== expected ||
        written !== (["cancel", "failure"].includes(scenario) ? 0 : expected) ||
        aborted !== (scenario === "cancel" ? count : 0) ||
        result.focusLoss ||
        sessions.size !== (scenario === "warm" ? 1 : scenario === "cancel" ? 0 : count)
      )
        throw Error("Unexpected submission, focus or session count");
    } finally {
      await coordinator.close();
      window.destroy();
    }
  }
  console.log("first-send", base, scenario, count);
  run().then(
    () => {
      clearTimeout(deadline);
      app.exit(0);
    },
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
}

async function measure(scenario, count) {
  const nap = (ms) => new Promise((done) => setTimeout(done, ms));
  const frame = () => new Promise((done) => requestAnimationFrame(done));
  const visible = (el) =>
    el &&
    el.getClientRects().length &&
    !el.closest("[inert]") &&
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const inView = (el) => {
    if (!visible(el)) return false;
    const box = el.getBoundingClientRect(),
      view = el.closest(".convo-scroll")?.getBoundingClientRect();
    return box.bottom > (view?.top ?? 0) && box.top < (view?.bottom ?? innerHeight);
  };
  const find = (selector) => [...document.querySelectorAll(selector)].find(visible);
  const editor = () => find(".cw-main-conversation .chip-composer-editor[contenteditable=true]");
  const wait = async (condition, label, timeout = 8000) => {
    const start = performance.now();
    while (!condition()) {
      if (performance.now() - start > timeout) throw Error("Timed out waiting for " + label);
      await frame();
    }
    return condition();
  };
  const long = [];
  new PerformanceObserver((list) =>
    list.getEntries().forEach((row) =>
      long.push({
        at: row.startTime,
        ms: row.duration,
        style: row.styleAndLayoutStart ? row.startTime + row.duration - row.styleAndLayoutStart : 0,
        scripts: row.scripts.map((s) => [s.invoker, s.duration, s.forcedStyleAndLayoutDuration]),
      }),
    ),
  ).observe({ type: "long-animation-frame" });
  await wait(editor, "editor", 25000);
  await nap(1200);
  const warm = scenario === "warm";
  const rapid = scenario === "rapid";
  const results = [];
  let start;
  for (let i = warm ? -1 : 0; i < count; ++i) {
    const first = performance.now();
    if (i === 0) start = first;
    if (!warm || i === -1) find(".new-convo-btn").click();
    const clicked = performance.now();
    const ed = await wait(editor, "new draft");
    const focusedAtEntry = document.activeElement === ed;
    if (!focusedAtEntry) ed.focus();
    const insert = (text) => {
      ed.textContent = text;
      const caret = document.createRange();
      caret.selectNodeContents(ed);
      caret.collapse(false);
      getSelection().removeAllRanges();
      getSelection().addRange(caret);
      ed.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
    };
    const enter = (ime) =>
      ed.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", code: "Enter", isComposing: ime, bubbles: true, cancelable: true }),
      );
    insert("测");
    await frame();
    const reading = performance.now() - first;
    if (ed.textContent !== "测") throw Error("first character lost");
    const text = "测试 " + i + " · **Hello**\n\n```js\nconst answer = 42;\n```\n";
    ed.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    insert("测试");
    enter(true);
    ed.dispatchEvent(new CompositionEvent("compositionend", { data: "测试", bubbles: true }));
    await frame();
    await nap(55);
    insert(text);
    if (rapid || i % 2 === 0) {
      const buffer = Uint8Array.from(
        atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aIWkAAAAASUVORK5CYII="),
        (c) => c.charCodeAt(0),
      );
      const data = new DataTransfer();
      data.items.add(new File([buffer], "photo.png", { type: "image/png" }));
      ed.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      if (!rapid) await wait(() => ed.querySelector(".cm-chip-image[data-chip]:not([data-loading])"), "attachment");
    }
    if (!rapid) await nap(80);
    const sent = performance.now(),
      offset = window.probeSignals().length;
    let committed;
    const mounted = new MutationObserver(() => {
      if (!committed && document.querySelector('[data-item-id^="pending:"] .ev-body')) committed = performance.now();
    });
    mounted.observe(document.body, { childList: true, subtree: true });
    enter(false);
    const keyDuration = performance.now() - sent;
    // rAF plus layout, viewport and CSS visibility. This is not a native
    // IME or display latency measurement. In particular, a moving clone
    // does not count as a visible interactive user row.
    const bubble = await wait(
      () =>
        [...document.querySelectorAll(".ev-user[data-item-id] .ev-copy-host > .ev-body")].find(
          (el) => el.textContent.includes("测试 " + i + " ·") && inView(el),
        ),
      "first user bubble",
    );
    const shown = performance.now() - sent;
    if (!bubble.textContent.includes("Hello")) throw Error("wrong pending message");
    if ((rapid || i % 2 === 0) && !bubble.closest(".ev-user").querySelector("img")) throw Error("missing pending attachment");
    if (ed.textContent.trim()) throw Error("composer did not clear after Enter");
    mounted.disconnect();
    let visualFrame = 0,
      checked = 0,
      missing = 0,
      lostPhoto = 0;
    if (scenario === "visual") {
      const source = bubble.closest(".ev-user").querySelector(".ev-thumbs img").src;
      const inspect = () => {
        const row = find(".ev-user[data-item-id]");
        checked++;
        if (!row || !inView(row.querySelector(".ev-body"))) missing++;
        else if (row.querySelector(".ev-thumbs img")?.src !== source) lostPhoto++;
        visualFrame = requestAnimationFrame(inspect);
      };
      inspect();
    }
    const sample = {
      focusedAtEntry,
      pending: bubble.closest(".ev-user").dataset.itemId.startsWith("pending:"),
      t0: first,
      key: sent,
      click: clicked - first,
      first: reading,
      shown,
      commit: committed - sent,
      keyDuration,
      focus: document.activeElement === ed,
    };
    const mark = (kind) =>
      window
        .probeSignals()
        .slice(offset)
        .find((row) => row.kind === kind)?.at;
    await wait(() => mark("preparing") || mark("dispatch"), "preparing");
    sample.toHost = mark("received") - sent;
    if (scenario === "cancel") {
      const cancel = await wait(() => find(".submission-action"), "cancel button");
      const before = performance.now();
      const observer = new MutationObserver(() => {
        if (!sample.intent && document.querySelector('.submission-progress[data-phase="cancelling"]'))
          sample.intent = performance.now() - before;
      });
      observer.observe(document.body, { attributes: true, childList: true, subtree: true });
      cancel.click();
      await wait(() => mark("cancelled"), "Host cancel");
      sample.hostCancel = mark("cancelled") - before;
      await wait(() => editor()?.textContent.includes("Hello"), "draft return");
      sample.returned = performance.now() - before;
      observer.disconnect();
      if (i % 2 === 0 && !editor().querySelector(".cm-chip-image")) throw Error("photo lost");
    } else {
      if (scenario !== "failure") insert("第二条草稿 " + i);
      await wait(() => mark(scenario === "failure" ? "failed" : "submitted"), "receipt");
      sample.dispatch = mark("dispatch") - sent;
      if (scenario === "failure") {
        await wait(() => editor()?.textContent.includes("Hello"), "failed draft return");
        if (i % 2 === 0 && !editor().querySelector(".cm-chip-image")) throw Error("photo lost on failure");
        sample.returned = performance.now() - sent;
      } else {
        sample.row = mark("row") - sent;
        sample.receipt = mark("submitted") - sent;
        await wait(
          () =>
            [...document.querySelectorAll('.ev-user[data-item-id]:not([data-item-id^="pending:"]) .ev-body')].some(
              (el) => el.textContent.includes("测试 " + i + " ·") && visible(el),
            ),
          "saved row",
        );
        await nap(scenario === "visual" ? 900 : 160);
        if (editor()?.textContent !== "第二条草稿 " + i) throw Error("later draft lost");
      }
    }
    if (visualFrame) {
      cancelAnimationFrame(visualFrame);
      Object.assign(sample, { checked, missing, lostPhoto });
    }
    if (i >= 0) results.push(sample);
    await nap(300);
  }
  const stats = {};
  for (const key of Object.keys(results[0] || {})) {
    if (key === "t0" || key === "key") continue;
    const values = results
      .map((row) => row[key])
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const pct = (p) => Number(values[Math.ceil(p * values.length) - 1]?.toFixed(2));
    if (values.length) stats[key] = { n: values.length, p50: pct(0.5), p95: pct(0.95), max: pct(1) };
  }
  return {
    scenario,
    count,
    stats,
    focusNeeded: results.filter((row) => !row.focusedAtEntry).length,
    pendingBypassed: results.filter((row) => !row.pending).length,
    focusLoss: results.filter((r) => !r.focus).length,
    longFrames: long.filter((row) => row.at >= start),
    results,
  };
}
