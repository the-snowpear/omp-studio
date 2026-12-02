import assert from "node:assert/strict";
import { test } from "node:test";
import { configureStartupChromiumSwitches } from "../src/startup-switches.js";

function commandLine(initial = "") {
  const writes: string[] = [];
  return {
    writes,
    getSwitchValue: () => writes.at(-1) ?? initial,
    appendSwitch(name: string, value: string) {
      assert.equal(name, "enable-features");
      writes.push(value);
    },
  };
}

test("Windows enables the in-process network service exactly once alongside existing features", () => {
  for (const existing of ["", "Existing,Another:option/value"]) {
    const line = commandLine(existing);
    const options = { platform: "win32", env: {} } as const;
    configureStartupChromiumSwitches(line, options);
    configureStartupChromiumSwitches(line, options);
    assert.deepEqual(line.writes, [[existing, "NetworkServiceInProcess2"].filter(Boolean).join(",")]);
  }
});

test("other platforms, the diagnostic override and an existing feature trial keep their switches", () => {
  for (const platform of ["win32", "darwin", "linux"] as const) {
    const line = commandLine("Existing");
    configureStartupChromiumSwitches(line, { platform, env: platform === "win32" ? { OMP_STUDIO_OUT_OF_PROCESS_NETWORK: "1" } : {} });
    assert.deepEqual(line.writes, []);
  }
  const line = commandLine("Existing,NetworkServiceInProcess2<Trial");
  configureStartupChromiumSwitches(line, { platform: "win32", env: {} });
  assert.deepEqual(line.writes, []);
});
