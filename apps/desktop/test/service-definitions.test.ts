import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SecureStorageLockedError, ServiceDefinitionStore } from "../src/service-definitions.js";
import { testSecretCodec } from "./fixtures/secret-codec.js";

test("service definitions are encrypted, scoped, and revision-fenced", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-service-defs-"));
  try {
    const file = join(directory, "services.enc");
    const store = new ServiceDefinitionStore(file, testSecretCodec());
    const original = await store.save({ workspaceId: "workspace-a", spec: { name: "server", command: "npm run dev", env: { TEST_SECRET: "secret-value" } } });
    assert.equal((await readFile(file)).includes("secret-value"), false);
    assert.deepEqual(await store.list("workspace-b"), []);
    assert.equal((await store.list("workspace-a"))[0]!.spec.env!.TEST_SECRET, "secret-value");
    const inputs = { workspaceId: "workspace-a", id: original.id, revision: original.revision, spec: { name: "server", command: "npm run preview" } };
    const outcomes = await Promise.allSettled([store.save(inputs), store.save(inputs)]);
    assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
    await assert.rejects(store.remove({ workspaceId: "workspace-b", id: original.id, revision: 2 }), /changed/);
    await store.remove({ workspaceId: "workspace-a", id: original.id, revision: 2 });
    assert.deepEqual(await store.list("workspace-a"), []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
test("unavailable secret storage fails without writing plaintext", async () => {
  const store = new ServiceDefinitionStore("unused", { ...testSecretCodec(), available: async () => false });
  await assert.rejects(store.save({ workspaceId: "w", spec: { name: "s", command: "echo hi" } }), /unavailable/);
});
test("a locked Keychain fails recoverably and never rewrites the stored configurations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "studio-service-defs-"));
  try {
    const file = join(directory, "services.enc");
    const working = testSecretCodec();
    await new ServiceDefinitionStore(file, working).save({ workspaceId: "w", spec: { name: "server", command: "npm run dev" } });
    const before = await readFile(file);
    const locked = new ServiceDefinitionStore(file, { ...working, decrypt: async () => { throw new Error("Keychain locked"); } });
    await assert.rejects(locked.list("w"), SecureStorageLockedError);
    await assert.rejects(locked.save({ workspaceId: "w", spec: { name: "other", command: "echo hi" } }), SecureStorageLockedError);
    assert.deepEqual(await readFile(file), before);
    assert.equal((await new ServiceDefinitionStore(file, working).list("w")).length, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
