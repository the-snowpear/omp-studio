import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readFileDigests, readFileDigestsInWorker } from "../src/file-digests.js";

test("worker verification preserves complete file digests, prefixes and the final partial block", async context => {
  const directory = await mkdtemp(join(tmpdir(), "omp-file-digests-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "runtime.bin");
  const content = Buffer.from("Runtime 字节\n".repeat(180_001) + "final bytes");
  const prefixes = ["win32\0", "darwin\0", ""];
  await writeFile(file, content);
  const expected = {
    digests: prefixes.map(prefix => createHash("sha256").update(prefix).update(content).digest("hex")),
    bytes: content.length,
  };
  assert.deepEqual(await readFileDigestsInWorker(file, prefixes), expected);
  assert.deepEqual(await readFileDigests(file, prefixes), expected);
  content[content.length - 1] = content[content.length - 1]! ^ 1;
  await writeFile(file, content);
  const changed = await readFileDigestsInWorker(file, prefixes);
  assert.notDeepEqual(changed.digests, expected.digests);
  assert.equal(changed.bytes, expected.bytes);
  await rm(file); // The returned result must not leave a file handle held by the Worker.
});

test("stream and worker report actual cumulative bytes without affecting the digest or retaining the file", async context => {
  const directory = await mkdtemp(join(tmpdir(), "omp-file-progress-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "runtime.bin");
  const block = 1024 * 1024;
  const content = Buffer.alloc(32 * block + 17, 0x41);
  await writeFile(file, content);
  const expected = await readFileDigests(file);
  assert.equal(expected.bytes, content.length);
  for (const scan of [readFileDigests, readFileDigestsInWorker]) {
    const readings: number[] = [];
    const result = await scan(file, [""], bytes => {
      readings.push(bytes);
      throw new Error("observer unavailable");
    });
    assert.deepEqual(result, expected);
    assert.equal(readings[0], block);
    assert.equal(readings.at(-1), content.length);
    assert.ok(readings.every((value, i) => i === 0 || value > readings[i - 1]!));
  }
  await rm(file);
});

test("worker read failures propagate and a later verification can still succeed", async context => {
  const directory = await mkdtemp(join(tmpdir(), "omp-file-digests-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "runtime.bin");
  await assert.rejects(readFileDigestsInWorker(file, [""]), { code: "ENOENT" });
  await writeFile(file, "");
  assert.deepEqual(await readFileDigestsInWorker(file, [""]), {
    digests: [createHash("sha256").digest("hex")], bytes: 0,
  });
});
