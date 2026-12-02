import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { basename } from "node:path";
import test from "node:test";
import { createWindowsBridgeAclPort, resolveCurrentWindowsUserSid } from "../src/bridge-auth.js";

test("concurrent default Windows ACL providers share the SID lookup and retry after failure", async t => {
  const sid = "S-1-5-21-1101";
  let lookups = 0;
  const grants: string[] = [];
  t.mock.method(childProcess, "execFile", (
    file: string, args: string[], _options: unknown, done: (error: Error | null, stdout: string) => void,
  ) => {
    if (basename(file) === "whoami.exe") {
      lookups++;
      done(lookups === 1 ? new Error("SID lookup failed") : null, `"operator","${sid}"`);
    } else {
      assert.equal(basename(file), "icacls.exe");
      grants.push(args.at(-1)!);
      done(null, "");
    }
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const first = createWindowsBridgeAclPort();
  const second = createWindowsBridgeAclPort();
  await Promise.all([
    assert.rejects(first.secureDirectory("first"), /SID lookup failed/u),
    assert.rejects(second.secureDirectory("second"), /SID lookup failed/u),
  ]);
  assert.equal(lookups, 1);
  assert.deepEqual(grants, []);

  const [currentSid] = await Promise.all([
    resolveCurrentWindowsUserSid(), first.secureDirectory("first"), second.secureDirectory("second"),
  ]);
  assert.equal(currentSid, sid);
  assert.equal(await resolveCurrentWindowsUserSid(), sid);
  assert.equal(lookups, 2);
  assert.deepEqual(grants, [`*${sid}:(OI)(CI)F`, `*${sid}:(OI)(CI)F`]);
});

test("custom Windows ACL providers query their injected runner independently", async () => {
  let lookups = 0;
  const grants: string[] = [];
  const run = async (file: string, args: readonly string[]) => {
    if (file === "whoami.exe") return `"operator","S-1-5-21-${++lookups}"`;
    grants.push(args.at(-1)!);
    return "";
  };
  await createWindowsBridgeAclPort(run).secureDirectory("first");
  await createWindowsBridgeAclPort(run).secureDirectory("second");
  assert.deepEqual(grants, ["*S-1-5-21-1:(OI)(CI)F", "*S-1-5-21-2:(OI)(CI)F"]);
});
