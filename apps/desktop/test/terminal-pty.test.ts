import assert from "node:assert/strict";
import { test } from "node:test";

import { getDesktopLanguage, setDesktopLanguage } from "../src/desktop-language-shared.js";
import { createNodePtySpawner, type PtySpawnOptions } from "../src/terminal-pty.js";

const options: PtySpawnOptions = { file: "test-shell", name: "test-shell", cwd: "/valid", cols: 80, rows: 24 };

function fakeProcess() {
  return {
    write() {},
    resize() {},
    kill() {},
    pause() {},
    resume() {},
    onData() {},
    onExit() {},
  };
}

for (const requirePty of [false, true]) {
  test(`a failed spawn does not disable later PTY requests (requirePty=${requirePty})`, () => {
    const failed = new Error("working directory does not exist");
    const native = fakeProcess();
    const pipes = { ...fakeProcess(), backend: "pipes" as const };
    const nativeCwds: Array<string | undefined> = [];
    const fallbackCwds: string[] = [];
    const spawner = createNodePtySpawner(requirePty, {
      loadNodePty: () => ({ spawn(_file, _args, { cwd }) {
        nativeCwds.push(cwd);
        if (cwd === "/missing") throw failed;
        return native;
      } }),
      spawnWithPipes: input => {
        fallbackCwds.push(input.cwd);
        return pipes;
      },
    });

    const invalid = { ...options, cwd: "/missing" };
    if (requirePty) assert.throws(() => spawner.spawn(invalid), error => error === failed);
    else assert.equal(spawner.spawn(invalid), pipes);

    assert.equal(spawner.spawn(options).backend, "pty");
    assert.deepEqual(nativeCwds, ["/missing", "/valid"]);
    assert.deepEqual(fallbackCwds, requirePty ? [] : ["/missing"]);
  });
}

test("a native module loading failure keeps the pipes fallback available", () => {
  let loads = 0;
  const fallbackCwds: string[] = [];
  const pipes = { ...fakeProcess(), backend: "pipes" as const };
  const spawner = createNodePtySpawner(false, {
    loadNodePty: () => {
      loads++;
      throw new Error("native module could not be loaded");
    },
    spawnWithPipes: input => {
      fallbackCwds.push(input.cwd);
      return pipes;
    },
  });

  assert.equal(spawner.spawn(options), pipes);
  assert.equal(spawner.spawn({ ...options, cwd: "/other" }), pipes);
  assert.equal(loads, 1);
  assert.deepEqual(fallbackCwds, ["/valid", "/other"]);
});

test("PTY-only loading failures never fall back and the cached error follows the current language", t => {
  const locale = getDesktopLanguage();
  const env = process.env.OMP_STUDIO_LOCALE;
  t.after(() => {
    setDesktopLanguage(locale);
    if (env === undefined) delete process.env.OMP_STUDIO_LOCALE;
    else process.env.OMP_STUDIO_LOCALE = env;
  });
  const failed = new Error("native module could not be loaded");
  let loads = 0;
  let fallbacks = 0;
  const spawner = createNodePtySpawner(true, {
    loadNodePty: () => {
      loads++;
      throw failed;
    },
    spawnWithPipes: () => {
      fallbacks++;
      return fakeProcess();
    },
  });

  assert.throws(() => spawner.spawn(options), error => error === failed);
  for (const [language, message] of [
    ["zh", "终端需要可用的 PTY 后端"],
    ["en", "Terminal requires a working PTY backend"],
    ["zh", "终端需要可用的 PTY 后端"],
  ] as const) {
    setDesktopLanguage(language);
    assert.throws(
      () => spawner.spawn(options),
      error => error instanceof Error && error.message === message && error.cause === failed,
    );
  }
  assert.equal(loads, 1);
  assert.equal(fallbacks, 0);
});

test("an absent native module fails PTY-only requests without calling the pipes backend", () => {
  const spawner = createNodePtySpawner(true, {
    loadNodePty: () => null,
    spawnWithPipes: () => assert.fail("PTY-only terminals must not use pipes"),
  });

  assert.throws(() => spawner.spawn(options), /PTY/);
});

test("pipes fallback handles an invalid cwd without an uncaught child error event", async () => {
  const spawner = createNodePtySpawner(false, { loadNodePty: () => null });
  const uncaught: unknown[] = [];
  const onUncaught = (error: unknown) => { uncaught.push(error); };
  process.on("uncaughtException", onUncaught);
  try {
    let spawned: ReturnType<typeof spawner.spawn> | undefined;
    let threw = false;
    try {
      spawned = spawner.spawn({
        file: process.execPath,
        args: ["-e", "process.exit(0)"],
        name: "node",
        cwd: "/__omp_nonexistent_terminal_cwd_path__",
        cols: 80,
        rows: 24,
      });
    } catch {
      threw = true;
    }
    const exited = spawned === undefined
      ? Promise.resolve()
      : new Promise<void>(resolve => {
          spawned!.onExit(() => resolve());
        });
    await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 100))]);
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(threw || spawned !== undefined, true);
    assert.deepEqual(uncaught, []);
  } finally {
    process.off("uncaughtException", onUncaught);
  }
});
