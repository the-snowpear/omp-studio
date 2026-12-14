/**
 * Managed Runtime install seam: local signed artifacts only.
 * Does not spawn a real OMP process or touch the user's AppData runtimes tree.
 */

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";

import { isInside, RuntimeInstaller } from "@omp-studio/runtime-installer";
import type { RuntimeInstallationManifest } from "@omp-studio/studio-protocol";

import {
  collectManagedRuntimeArtifactRoots,
  createDesktopRuntimeInstallService,
  createManagedArtifactLocator,
  createPendingArtifactRegistry,
  loadInstallerTrustedKeys,
  locateManagedRuntimeArtifact,
  packagedRuntimeInstallLayout,
  probeManagedRuntimeInstall,
  resolveManagedRuntimeInstallDirectory,
  resolveManagedRuntimeInstallState,
  seedManagedRuntimeFromArtifact,
} from "../src/runtime-install.js";
import { createStartupProgress } from "../src/startup-progress.js";

const passingSelfCheck = { run: async () => undefined };
const { privateKey: signingKey, publicKey } = generateKeyPairSync("ed25519");
const trustedPublicKey = publicKey.export({ type: "spki", format: "pem" });

async function writeSignature(directory: string, manifest: string, checksums: string): Promise<void> {
  const payload = Buffer.concat([Buffer.from(manifest), Buffer.from("\0"), Buffer.from(checksums)]);
  await writeFile(
    join(directory, "runtime-signature.json"),
    `${JSON.stringify({
      algorithm: "ed25519",
      keyId: "test-key",
      payloadSha256: createHash("sha256").update(payload).digest("hex"),
      signature: sign(null, payload, signingKey).toString("base64url"),
    })}\n`,
  );
}

async function writeArtifact(
  parent: string,
  version: string,
  channel: "stable" | "canary" = "stable",
  content = `omp-${version}`,
  platform = "win32-x64",
): Promise<string> {
  const directory = join(parent, version);
  const entrypoint = platform.startsWith("win32-") ? "omp.exe" : "omp";
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, entrypoint), content);
  const manifest = `${JSON.stringify({
    runtimeVersion: version,
    upstreamVersion: "0.0.0",
    upstreamCommit: "45e12e5bb758198a920c6070e7e64cb33b21beac",
    patchsetVersion: "0.1.0",
    studioProtocol: { min: 1, max: 1 },
    profile: "limited",
    capabilityHash: "capability-fixture",
    commandManifestHash: "command-fixture",
    platform,
    entrypoint,
    channel,
  })}\n`;
  await writeFile(join(directory, "runtime-manifest.json"), manifest);
  const checksums = `${JSON.stringify({
    algorithm: "sha256",
    files: {
      [entrypoint]: createHash("sha256").update(content).digest("hex"),
      "runtime-manifest.json": createHash("sha256").update(manifest).digest("hex"),
    },
  })}\n`;
  await writeFile(join(directory, "checksums.json"), checksums);
  await writeSignature(directory, manifest, checksums);
  return directory;
}

test("locateManagedRuntimeArtifact picks the newest matching channel", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-art-"));
  try {
    await writeArtifact(root, "1.0.0-studio.1", "stable");
    await writeArtifact(root, "1.0.1-studio.1", "canary");
    await writeArtifact(root, "1.0.2-studio.1", "stable");
    await writeArtifact(root, "1.0.9-studio.1", "stable");
    await writeArtifact(root, "1.0.10-studio.1", "stable");
    await writeArtifact(root, "9.0.0-studio.1", "canary");
    const defaultStable = await locateManagedRuntimeArtifact({
      platform: "win32-x64",
      roots: [root],
    });
    assert.equal(defaultStable, join(root, "1.0.10-studio.1"));
    const stable = await locateManagedRuntimeArtifact({
      platform: "win32-x64",
      channel: "stable",
      roots: [root],
    });
    assert.equal(stable, join(root, "1.0.10-studio.1"));
    const canary = await locateManagedRuntimeArtifact({
      platform: "win32-x64",
      channel: "canary",
      roots: [root],
    });
    assert.equal(canary, join(root, "9.0.0-studio.1"));
    const missing = await locateManagedRuntimeArtifact({
      platform: "darwin-arm64",
      roots: [root],
    });
    assert.equal(missing, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("locateManagedRuntimeArtifact keeps safe legacy runtime versions discoverable", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-art-invalid-"));
  try {
    await writeArtifact(root, "v1", "stable");
    assert.equal(
      await locateManagedRuntimeArtifact({ platform: "win32-x64", roots: [root] }),
      join(root, "v1"),
    );
    assert.deepEqual(
      resolveManagedRuntimeInstallState({ availableVersion: "v1" }),
      { status: "not-installed", signature: "unknown", availableVersion: "v1" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("locateManagedRuntimeArtifact walks ancestors of a nested seed", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-art-walk-"));
  try {
    const platformRoot = join(root, "packages", "runtime-installer", "dist", "artifacts", "win32-x64");
    await writeArtifact(platformRoot, "3.0.0-studio.1", "stable");
    const nested = join(root, "apps", "desktop");
    await mkdir(nested, { recursive: true });
    const roots = collectManagedRuntimeArtifactRoots({
      platform: "win32-x64",
      seeds: [nested],
    });
    assert.equal(roots.includes(resolve(platformRoot)), true);
    const found = await locateManagedRuntimeArtifact({
      platform: "win32-x64",
      channel: "stable",
      // The temporary directory may itself live below a checkout with built artifacts.
      roots: roots.filter(candidate => isInside(root, candidate)),
    });
    assert.equal(found, join(platformRoot, "3.0.0-studio.1"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("loadInstallerTrustedKeys reads a local keys directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-keys-"));
  try {
    assert.equal(await loadInstallerTrustedKeys(directory), undefined);
    await writeFile(join(directory, "key-id.txt"), "omp-studio-local\n");
    await writeFile(join(directory, "trusted-public.pem"), trustedPublicKey);
    const loaded = await loadInstallerTrustedKeys(directory);
    assert.ok(loaded);
    assert.deepEqual([...Object.keys(loaded.trustedKeys)], ["omp-studio-local"]);
    assert.equal(loaded.trustedKeys["omp-studio-local"]?.equals(Buffer.from(trustedPublicKey)), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("loadInstallerTrustedKeys loads multi-key trusted-keys.json", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-keys-multi-"));
  try {
    const { publicKey: pk2 } = generateKeyPairSync("ed25519");
    const pem2 = pk2.export({ type: "spki", format: "pem" });
    await writeFile(join(directory, "key-1.pem"), trustedPublicKey);
    await writeFile(join(directory, "key-2.pem"), pem2);
    await writeFile(
      join(directory, "trusted-keys.json"),
      JSON.stringify({
        schema: 1,
        activeKeyId: "key-1",
        keys: {
          "key-1": "key-1.pem",
          "key-2": "key-2.pem",
        },
      }),
    );

    const loaded = await loadInstallerTrustedKeys(directory);
    assert.ok(loaded);
    assert.deepEqual(Object.keys(loaded.trustedKeys).sort(), ["key-1", "key-2"]);
    assert.equal(loaded.trustedKeys["key-1"]?.equals(Buffer.from(trustedPublicKey)), true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("loadInstallerTrustedKeys skips bad entries in trusted-keys.json without failing the table", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-keys-bad-entry-"));
  try {
    await writeFile(join(directory, "key-good.pem"), trustedPublicKey);
    await writeFile(
      join(directory, "trusted-keys.json"),
      JSON.stringify({
        schema: 1,
        activeKeyId: "key-good",
        keys: {
          "key-good": "key-good.pem",
          "key-missing": "non-existent.pem",
        },
      }),
    );

    const loaded = await loadInstallerTrustedKeys(directory);
    assert.ok(loaded);
    assert.deepEqual(Object.keys(loaded.trustedKeys), ["key-good"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("loadInstallerTrustedKeys rejects escaping filenames in trusted-keys.json", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-keys-escape-"));
  try {
    await writeFile(join(directory, "key-good.pem"), trustedPublicKey);
    await writeFile(
      join(directory, "trusted-keys.json"),
      JSON.stringify({
        schema: 1,
        activeKeyId: "key-good",
        keys: {
          "key-good": "key-good.pem",
          "key-escaped": "../escaped.pem",
        },
      }),
    );

    const loaded = await loadInstallerTrustedKeys(directory);
    assert.ok(loaded);
    assert.deepEqual(Object.keys(loaded.trustedKeys), ["key-good"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("loadInstallerTrustedKeys honors environment override over directory files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-keys-env-"));
  const envKeyFile = join(directory, "env-key.pem");
  await writeFile(envKeyFile, trustedPublicKey);
  await writeFile(join(directory, "key-id.txt"), "dir-key\n");
  await writeFile(join(directory, "trusted-public.pem"), "dir-content");

  const originalPath = process.env.OMP_RUNTIME_TRUSTED_PUBLIC_KEY;
  const originalId = process.env.OMP_RUNTIME_SIGNING_KEY_ID;
  try {
    process.env.OMP_RUNTIME_TRUSTED_PUBLIC_KEY = envKeyFile;
    process.env.OMP_RUNTIME_SIGNING_KEY_ID = "env-id";

    const loaded = await loadInstallerTrustedKeys(directory);
    assert.ok(loaded);
    assert.deepEqual(Object.keys(loaded.trustedKeys), ["env-id"]);
    assert.equal(loaded.trustedKeys["env-id"]?.equals(Buffer.from(trustedPublicKey)), true);
    // Packaged builds ignore the override and trust only the keys they ship.
    const packaged = await loadInstallerTrustedKeys(directory, { environment: false });
    assert.ok(packaged);
    assert.deepEqual(Object.keys(packaged.trustedKeys), ["dir-key"]);
  } finally {
    if (originalPath === undefined) delete process.env.OMP_RUNTIME_TRUSTED_PUBLIC_KEY;
    else process.env.OMP_RUNTIME_TRUSTED_PUBLIC_KEY = originalPath;
    if (originalId === undefined) delete process.env.OMP_RUNTIME_SIGNING_KEY_ID;
    else process.env.OMP_RUNTIME_SIGNING_KEY_ID = originalId;
    await rm(directory, { recursive: true, force: true });
  }
});

test("install service fail-closes without a trusted key or artifact", async () => {
  const noKey = createDesktopRuntimeInstallService({
    backend: {
      install: async () => {
        throw new Error("must not install");
      },
      activate: async () => {
        throw new Error("must not activate");
      },
    },
    platform: "win32-x64",
    hasTrustedKey: false,
    locateArtifact: async () => undefined,
  });
  await assert.rejects(() => Promise.resolve(noKey()), /OMP_RUNTIME_TRUSTED_PUBLIC_KEY/u);

  const noArtifact = createDesktopRuntimeInstallService({
    backend: {
      install: async () => {
        throw new Error("must not install");
      },
      activate: async () => {
        throw new Error("must not activate");
      },
    },
    platform: "win32-x64",
    hasTrustedKey: true,
    locateArtifact: async () => undefined,
  });
  await assert.rejects(() => Promise.resolve(noArtifact()), /No managed Runtime artifact was found/u);
});

test("install service copies a signed artifact and activates it", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-inst-"));
  try {
    const artifact = await writeArtifact(root, "1.2.3-studio.4");
    const installer = new RuntimeInstaller(join(root, "runtimes"), {
      trustedKeys: { "test-key": trustedPublicKey },
    });
    const activated: string[] = [];
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: (directory) => installer.install(directory),
        activate: async (version, activateOptions) => {
          activated.push(version);
          return installer.activate(version, activateOptions ?? { selfCheck: passingSelfCheck });
        },
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async () => artifact,
      activateOptions: { selfCheck: passingSelfCheck },
    });
    const state = await service("stable");
    assert.equal(state.status, "installed");
    assert.equal(state.version, "1.2.3-studio.4");
    assert.equal(state.signature, "verified");
    assert.deepEqual(activated, ["1.2.3-studio.4"]);
    const current = await installer.currentManifest();
    assert.equal(current?.manifest.runtimeVersion, "1.2.3-studio.4");
    assert.equal(current?.manifest.entrypoint, "omp.exe");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("resolveManagedRuntimeInstallState reports local artifact updates", () => {
  assert.deepEqual(resolveManagedRuntimeInstallState({}), { status: "not-installed", signature: "unknown" });
  assert.deepEqual(resolveManagedRuntimeInstallState({ availableVersion: "1.0.1-studio.1" }), {
    status: "not-installed",
    signature: "unknown",
    availableVersion: "1.0.1-studio.1",
  });
  assert.deepEqual(resolveManagedRuntimeInstallState({ installedVersion: "1.0.1-studio.1" }), {
    status: "installed",
    version: "1.0.1-studio.1",
    signature: "unknown",
  });
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.1-studio.1", availableVersion: "1.0.1-studio.1" }),
    { status: "installed", version: "1.0.1-studio.1", signature: "unknown" },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "v1", availableVersion: "v2" }),
    { status: "installed", version: "v1", availableVersion: "v2", signature: "unknown" },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "v1", availableVersion: "1.0.2-studio.1" }),
    { status: "installed", version: "v1", availableVersion: "1.0.2-studio.1", signature: "unknown" },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.2-studio.1", availableVersion: "v1" }),
    { status: "installed", version: "1.0.2-studio.1", availableVersion: "v1", signature: "unknown" },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.0-studio.1", availableVersion: "1.0.2-studio.1" }),
    {
      status: "update-available",
      version: "1.0.0-studio.1",
      availableVersion: "1.0.2-studio.1",
      signature: "unknown",
    },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.9-studio.1", availableVersion: "1.0.10-studio.1" }),
    {
      status: "update-available",
      version: "1.0.9-studio.1",
      availableVersion: "1.0.10-studio.1",
      signature: "unknown",
    },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.10-studio.1", availableVersion: "1.0.9-studio.1" }),
    { status: "installed", version: "1.0.10-studio.1", signature: "unknown" },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({ installedVersion: "1.0.0-studio.2", availableVersion: "1.0.0-studio.10" }),
    {
      status: "update-available",
      version: "1.0.0-studio.2",
      availableVersion: "1.0.0-studio.10",
      signature: "unknown",
    },
  );
  assert.deepEqual(
    resolveManagedRuntimeInstallState({
      installedVersion: "1.0.1-studio.1",
      signature: "verified",
    }),
    { status: "installed", version: "1.0.1-studio.1", signature: "verified" },
  );
});

test("probeManagedRuntimeInstall compares the newest local artifact to the installed version", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-probe-"));
  try {
    await writeArtifact(root, "1.0.0-studio.1", "stable");
    await writeArtifact(root, "1.0.2-studio.1", "stable");
    const requestedChannels: Array<string | undefined> = [];
    const locate = async (input: { readonly platform: string; readonly channel?: "stable" | "canary" }) => {
      requestedChannels.push(input.channel);
      return locateManagedRuntimeArtifact({
        platform: input.platform,
        roots: [root],
        ...(input.channel === undefined ? {} : { channel: input.channel }),
      });
    };
    const update = await probeManagedRuntimeInstall({
      platform: "win32-x64",
      currentVersion: "1.0.0-studio.1",
      locateArtifact: locate,
    });
    assert.equal(update.status, "update-available");
    assert.equal(update.version, "1.0.0-studio.1");
    assert.equal(update.availableVersion, "1.0.2-studio.1");

    const current = await probeManagedRuntimeInstall({
      platform: "win32-x64",
      currentVersion: "1.0.2-studio.1",
      locateArtifact: locate,
    });
    assert.equal(current.status, "installed");
    assert.equal(current.availableVersion, undefined);

    const missing = await probeManagedRuntimeInstall({
      platform: "win32-x64",
      locateArtifact: locate,
    });
    assert.equal(missing.status, "not-installed");
    assert.equal(missing.availableVersion, "1.0.2-studio.1");
    assert.deepEqual(requestedChannels, ["stable", "stable", "stable"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("install service reports failed when afterActivate throws", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-afteract-"));
  try {
    const artifact = await writeArtifact(root, "3.0.0-studio.1");
    const installer = new RuntimeInstaller(join(root, "runtimes"), {
      trustedKeys: { "test-key": trustedPublicKey },
    });
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: (directory) => installer.install(directory),
        activate: async (version, activateOptions) =>
          installer.activate(version, activateOptions ?? { selfCheck: passingSelfCheck }),
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async () => artifact,
      activateOptions: { selfCheck: passingSelfCheck },
      afterActivate: async () => {
        throw new Error("Runtime did not start");
      },
    });
    const state = await service("stable");
    assert.equal(state.status, "failed");
    assert.equal(state.version, "3.0.0-studio.1");
    assert.equal(state.signature, "verified");
    assert.equal(state.message, "Runtime did not start");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("install service reactivates an already-installed version", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-reinst-"));
  try {
    const artifact = await writeArtifact(root, "2.0.0-studio.1");
    const installer = new RuntimeInstaller(join(root, "runtimes"), {
      trustedKeys: { "test-key": trustedPublicKey },
    });
    const manifest: RuntimeInstallationManifest = await installer.install(artifact);
    await installer.activate(manifest.runtimeVersion, { selfCheck: passingSelfCheck });
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: (directory) => installer.install(directory),
        activate: async (version, activateOptions) =>
          installer.activate(version, activateOptions ?? { selfCheck: passingSelfCheck }),
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async () => artifact,
      activateOptions: { selfCheck: passingSelfCheck },
    });
    const state = await service();
    assert.equal(state.status, "installed");
    assert.equal(state.version, "2.0.0-studio.1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("install service repairs a corrupt referenced version inside maintenance and preserves rollback", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-service-repair-"));
  try {
    const artifact = await writeArtifact(root, "2.0.0-studio.1");
    const installerRoot = join(root, "runtimes");
    const installer = new RuntimeInstaller(installerRoot, {
      trustedKeys: { "test-key": trustedPublicKey },
      isRuntimeReferenced: () => true,
    });
    await installer.install(await writeArtifact(root, "1.0.0-studio.1"));
    await installer.activate("1.0.0-studio.1", { selfCheck: passingSelfCheck });
    await installer.install(artifact);
    await installer.activate("2.0.0-studio.1", { selfCheck: passingSelfCheck });
    const entrypoint = join(installerRoot, "versions", "2.0.0-studio.1", "omp.exe");
    await writeFile(entrypoint, "broken-installed-runtime");
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: (directory, installOptions) => installer.install(directory, installOptions),
        activate: (version, activateOptions) => installer.activate(version, activateOptions),
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async () => artifact,
      activateOptions: { selfCheck: passingSelfCheck },
      installOptions: { allowReferencedRepair: true },
    });
    assert.equal((await service()).status, "installed");
    assert.equal(await readFile(entrypoint, "utf8"), await readFile(join(artifact, "omp.exe"), "utf8"));
    assert.equal((await installer.current())?.previousRuntimeVersion, "1.0.0-studio.1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("install service does not interpret an arbitrary already-installed error as trusted metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-service-error-"));
  try {
    const artifact = await writeArtifact(root, "2.0.0-studio.1");
    let activated = false;
    const failure = new Error("already installed, but validation failed");
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: async () => { throw failure; },
        activate: async () => { activated = true; throw new Error("must not activate"); },
      },
      platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => artifact,
    });
    await assert.rejects(async () => await service(), (error: unknown) => error === failure);
    assert.equal(activated, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("packagedRuntimeInstallLayout separates writable user Runtime from bundled seed", () => {
  assert.equal(packagedRuntimeInstallLayout({ isPackaged: false, execPath: join("C:", "dev", "OMP Studio.exe") }), undefined);
  const layout = packagedRuntimeInstallLayout({
    isPackaged: true,
    platform: "win32",
    execPath: "C:\\Program Files\\OMP Studio\\OMP Studio.exe",
    localAppData: "C:\\Users\\fixture\\AppData\\Local",
  });
  assert.deepEqual(layout, {
    installDirectory: "C:\\Users\\fixture\\AppData\\Local\\omp-studio\\runtimes",
    artifactRoot: "C:\\Program Files\\OMP Studio\\runtime\\versions",
    keysDirectory: "C:\\Program Files\\OMP Studio\\runtime-keys",
  });
});

test("packagedRuntimeInstallLayout reads the macOS seed from the bundle and writes outside it", () => {
  const layout = packagedRuntimeInstallLayout({
    isPackaged: true,
    platform: "darwin",
    execPath: "/Applications/OMP Studio.app/Contents/MacOS/OMP Studio",
    resourcesPath: "/Applications/OMP Studio.app/Contents/Resources",
  });
  assert.equal(layout?.artifactRoot, "/Applications/OMP Studio.app/Contents/Resources/runtime/versions");
  assert.equal(layout?.keysDirectory, "/Applications/OMP Studio.app/Contents/Resources/runtime-keys");
  assert.match(layout?.installDirectory ?? "", /\/Library\/Application Support\/omp-studio\/runtimes$/u);
  assert.ok(!(layout?.installDirectory ?? "").includes(".app/"), "the writable store must never live inside the signed bundle");
});

test("resolveManagedRuntimeInstallDirectory prefers the packaged override", () => {
  const profile = join("C:", "Users", "me", "AppData", "Roaming", "omp-studio");
  assert.equal(resolveManagedRuntimeInstallDirectory({ stateDirectory: profile }), join(profile, "runtimes"));
  assert.equal(
    resolveManagedRuntimeInstallDirectory({
      stateDirectory: profile,
      installDirectory: join("C:", "Program Files", "OMP Studio", "runtime"),
    }),
    join("C:", "Program Files", "OMP Studio", "runtime"),
  );
});

test("loadInstallerTrustedKeys tries bundled keys before the profile directory", async () => {
  const bundled = await mkdtemp(join(tmpdir(), "omp-keys-bundled-"));
  const profile = await mkdtemp(join(tmpdir(), "omp-keys-profile-"));
  try {
    await writeFile(join(profile, "key-id.txt"), "profile-key\n");
    await writeFile(join(profile, "trusted-public.pem"), trustedPublicKey);
    const missingBundled = await loadInstallerTrustedKeys([bundled, profile]);
    assert.ok(missingBundled);
    assert.deepEqual([...Object.keys(missingBundled.trustedKeys)], ["profile-key"]);
    await writeFile(join(bundled, "key-id.txt"), "bundled-key\n");
    await writeFile(join(bundled, "trusted-public.pem"), trustedPublicKey);
    const fromBundled = await loadInstallerTrustedKeys([bundled, profile]);
    assert.ok(fromBundled);
    assert.deepEqual([...Object.keys(fromBundled.trustedKeys)], ["bundled-key"]);
  } finally {
    await rm(bundled, { recursive: true, force: true });
    await rm(profile, { recursive: true, force: true });
  }
});

test("createManagedArtifactLocator reads extraFiles-style runtime root", async () => {
  const extra = await mkdtemp(join(tmpdir(), "omp-extra-runtime-"));
  try {
    await writeArtifact(extra, "4.1.0-studio.1");
    const locate = createManagedArtifactLocator({
      locateArtifact: async (input) => locateManagedRuntimeArtifact({ ...input, roots: [extra] }),
    });
    const found = await locate({ platform: "win32-x64" });
    assert.equal(found, join(extra, "4.1.0-studio.1"));
  } finally {
    await rm(extra, { recursive: true, force: true });
  }
});

test("seedManagedRuntimeFromArtifact skips without a key or artifact", async () => {
  const calls: string[] = [];
  const skippedKey = await seedManagedRuntimeFromArtifact({
    backend: {
      installer: { currentManifest: async () => {
        calls.push("current");
        return undefined;
      }, isArtifactRejected: async () => false, pruneQuarantined: async () => [] },
      install: async () => {
        calls.push("install");
        throw new Error("must not install");
      },
      activate: async () => {
        calls.push("activate");
        throw new Error("must not activate");
      },
    },
    platform: "win32-x64",
    hasTrustedKey: false,
  });
  assert.equal(skippedKey, "skipped");
  assert.deepEqual(calls, []);

  const skippedArtifact = await seedManagedRuntimeFromArtifact({
    backend: {
      installer: { currentManifest: async () => undefined, isArtifactRejected: async () => false, pruneQuarantined: async () => [] },
      install: async () => {
        throw new Error("must not install");
      },
      activate: async () => {
        throw new Error("must not activate");
      },
    },
    platform: "win32-x64",
    hasTrustedKey: true,
    locateArtifact: async () => undefined,
  });
  assert.equal(skippedArtifact, "skipped");

});

test("cold startup reports the active entrypoint scan, without inventing progress on a cache hit", async t => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-active-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const size = 32 * 1024 * 1024 + 17;
  const source = await writeArtifact(root, "1.0.0-studio.1", "stable", "x".repeat(size));
  const installer = new RuntimeInstaller(join(root, "installed"), { trustedKeys: { "test-key": trustedPublicKey } });
  const installed = await installer.install(source);
  await installer.activate(installed.runtimeVersion, { selfCheck: passingSelfCheck });
  const readings: number[] = [];
  const seed = () => seedManagedRuntimeFromArtifact({
    backend: { installer, install: installer.install.bind(installer), activate: installer.activate.bind(installer) },
    platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => source,
    reportStartup: (stage, _, bytes, total) => {
      if (stage === "check" && total === size && bytes !== undefined) readings.push(bytes);
    },
  });
  assert.equal(await seed(), "already-installed");
  assert.ok(readings.some(bytes => bytes > 0 && bytes < size));
  assert.equal(readings.at(-1), size);
  readings.length = 0;
  assert.equal(await seed(), "already-installed");
  assert.deepEqual(readings, []);
});

test("startup upgrades an older Runtime but preserves equal/newer versions and rollback choices", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-upgrade-"));
  try {
    const older = await writeArtifact(root, "18.12.6-studio.9");
    const bundled = await writeArtifact(root, "18.13.2-studio.10");
    const newer = await writeArtifact(root, "18.14.0-studio.11");
    for (const scenario of ["upgrade", "equal", "newer", "rollback", "failed"] as const) {
      const installer = new RuntimeInstaller(join(root, scenario), { trustedKeys: { "test-key": trustedPublicKey } });
      const initial = scenario === "newer" ? newer : scenario === "equal" ? bundled : older;
      const installed = await installer.install(initial);
      await installer.activate(installed.runtimeVersion, { selfCheck: passingSelfCheck });
      if (scenario === "rollback") {
        const next = await installer.install(bundled);
        await installer.activate(next.runtimeVersion, { selfCheck: passingSelfCheck });
        await installer.rollback();
      }
      const before = await installer.current();
      const stages: string[] = [];
      const progress = createStartupProgress(({ mode, stage }) => stages.push(`${mode}:${stage}`));
      const seed = () => seedManagedRuntimeFromArtifact({
        reportStartup: progress.report,
        backend: { installer, install: (directory, options) => installer.install(directory, options), activate: (version, options) => installer.activate(version, options) },
        platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => bundled,
        activateOptions: { selfCheck: scenario === "failed" ? { run: async () => { throw Error("self-check failed"); } } : passingSelfCheck },
      });
      if (scenario === "failed") {
        await assert.rejects(seed, /self-check failed/);
        assert.equal(stages.at(-1), "update:selfCheck");
        assert.deepEqual(await installer.current(), before);
      } else {
        assert.equal(await seed(), scenario === "upgrade" ? "seeded" : "already-installed");
        if (scenario === "upgrade") {
          assert.equal((await installer.current())?.runtimeVersion, "18.13.2-studio.10");
          assert.equal((await installer.current())?.previousRuntimeVersion, "18.12.6-studio.9");
          assert.deepEqual(stages, ["update:source", "update:copy", "update:staged", "update:activationCheck", "update:selfCheck", "update:activate"]);
        } else {
          assert.deepEqual(stages, []);
          assert.deepEqual(await installer.current(), before);
        }
      }
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("startup replaces a same-version Runtime carried over from Apple Silicon to Intel", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-platform-"));
  try {
    const version = "19.4.3-studio.1";
    const arm64 = await writeArtifact(join(root, "arm64"), version, "stable", "Apple Silicon Runtime", "darwin-arm64");
    const intelRoot = join(root, "x64");
    await writeArtifact(intelRoot, version, "stable", "Intel Runtime", "darwin-x64");
    const installer = new RuntimeInstaller(join(root, "installed"), {
      trustedKeys: { "test-key": trustedPublicKey },
      isRuntimeReferenced: candidate => candidate === version,
    });
    await installer.install(arm64);
    await installer.activate(version, { selfCheck: passingSelfCheck });

    const stages: string[] = [];
    const seed = () => seedManagedRuntimeFromArtifact({
      reportStartup: (stage, mode) => stages.push(mode ? `${mode}:${stage}` : stage),
      backend: { installer, install: (directory, options) => installer.install(directory, options), activate: (candidate, options) => installer.activate(candidate, options) },
      platform: "darwin-x64",
      hasTrustedKey: true,
      locateArtifact: createManagedArtifactLocator({ artifactRoot: intelRoot }),
      activateOptions: { selfCheck: passingSelfCheck },
    });
    assert.equal(await seed(), "seeded");
    const current = await installer.currentManifest();
    assert.ok(current);
    assert.equal(current.manifest.platform, "darwin-x64");
    assert.equal(current.manifest.runtimeVersion, version);
    assert.equal(await readFile(current.entrypointPath, "utf8"), "Intel Runtime");
    assert.equal(stages[0], "update:source");
    assert.ok(stages.includes("existing"));
    stages.length = 0;
    assert.equal(await seed(), "already-installed");
    assert.deepEqual(stages, []);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("startup does not re-copy or re-check rejected bundled bytes across launches; explicit install can retry", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-rejected-"));
  try {
    const bundled = await writeArtifact(root, "19.2.1-studio.4");
    const older = await writeArtifact(root, "19.0.1-studio.1");
    for (const hasCurrent of [false, true]) {
      const store = join(root, hasCurrent ? "upgrade" : "first-install");
      const open = () => new RuntimeInstaller(store, { trustedKeys: { "test-key": trustedPublicKey } });
      if (hasCurrent) {
        const installer = open();
        await installer.install(older);
        await installer.activate("19.0.1-studio.1", { selfCheck: passingSelfCheck });
      }
      const before = await open().current();
      let copies = 0, probes = 0;
      const stages: string[] = [];
      const seed = () => {
        const installer = open();
        return seedManagedRuntimeFromArtifact({
          reportStartup: stage => stages.push(stage),
          backend: {
            installer,
            install: directory => { copies++; return installer.install(directory); },
            activate: (version, options) => installer.activate(version, options),
          },
          platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => bundled,
          activateOptions: { selfCheck: { run: async () => { probes++; throw new Error("daemon probe failed"); } } },
        });
      };
      await assert.rejects(seed, /daemon probe failed/);
      stages.length = 0;
      assert.equal(await seed(), "skipped");
      assert.equal(await seed(), "skipped");
      assert.deepEqual(stages, []);
      assert.equal(copies, 1);
      assert.equal(probes, 1);
      assert.deepEqual(await open().current(), before);

      // The existing diagnostic install path is deliberately not suppressed,
      // even when there was never an active Runtime to fall back to.
      const installer = open();
      const install = createDesktopRuntimeInstallService({
        backend: { install: directory => installer.install(directory), activate: (version, options) => installer.activate(version, options) },
        platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => bundled,
        activateOptions: { selfCheck: passingSelfCheck },
      });
      assert.equal((await install()).status, "installed");
      assert.equal((await installer.current())?.runtimeVersion, "19.2.1-studio.4");
      assert.equal(await installer.isArtifactRejected(bundled), false);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("rollback activation does not re-seed a different rejected bundled payload on restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-rejected-rollback-"));
  try {
    const store = join(root, "installed");
    const open = () => new RuntimeInstaller(store, { trustedKeys: { "test-key": trustedPublicKey } });
    const installer = open();
    for (const version of ["19.0.1-studio.1", "19.1.0-studio.1"]) {
      await installer.install(await writeArtifact(root, version));
      await installer.activate(version, { selfCheck: passingSelfCheck });
    }
    const bundled = await writeArtifact(root, "19.2.1-studio.4");
    let copies = 0, probes = 0;
    const seed = () => {
      const current = open();
      return seedManagedRuntimeFromArtifact({
        backend: {
          installer: current,
          install: directory => { copies++; return current.install(directory); },
          activate: (version, options) => current.activate(version, options),
        },
        platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => bundled,
        activateOptions: { selfCheck: { run: async () => { probes++; throw new Error("bundled daemon probe failed"); } } },
      });
    };
    await assert.rejects(seed, /bundled daemon probe failed/);
    // The desktop rollback path activates the previous version, not installer.rollback().
    const previous = (await installer.current())!.previousRuntimeVersion!;
    await installer.activate(previous, { selfCheck: passingSelfCheck });
    const before = await open().current();
    assert.equal(before?.runtimeVersion, "19.0.1-studio.1");
    assert.equal(before?.previousRuntimeVersion, "19.1.0-studio.1");
    assert.equal(await seed(), "skipped");
    assert.equal(copies, 1);
    assert.equal(probes, 1);
    assert.deepEqual(await open().current(), before);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("startup automatically seeds new signed bytes or a new version after rejection", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-replacement-"));
  try {
    const rejected = await writeArtifact(root, "19.2.1-studio.4");
    const newVersion = await writeArtifact(root, "19.2.1-studio.5");
    const newBytes = await writeArtifact(join(root, "replacement"), "19.2.1-studio.4", "stable", "fixed signed executable");
    for (const [replacement, version] of [[newVersion, "19.2.1-studio.5"], [newBytes, "19.2.1-studio.4"]] as const) {
      const installer = new RuntimeInstaller(join(root, `installed-${version}`), { trustedKeys: { "test-key": trustedPublicKey } });
      await installer.install(rejected);
      await assert.rejects(() => installer.activate("19.2.1-studio.4", {
        selfCheck: { run: async () => { throw new Error("daemon probe failed"); } },
      }), /daemon probe failed/);
      assert.equal(await seedManagedRuntimeFromArtifact({
        backend: { installer, install: directory => installer.install(directory), activate: (version, options) => installer.activate(version, options) },
        platform: "win32-x64", hasTrustedKey: true, locateArtifact: async () => replacement,
        activateOptions: { selfCheck: passingSelfCheck },
      }), "seeded");
      assert.equal((await installer.current())?.runtimeVersion, version);
      assert.equal(await installer.isArtifactRejected(rejected), true);
      assert.equal(await installer.isArtifactRejected(replacement), false);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("seedManagedRuntimeFromArtifact installs and activates a located artifact", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-"));
  try {
    const artifact = await writeArtifact(root, "5.0.0-studio.1");
    const installer = new RuntimeInstaller(join(root, "runtimes"), {
      trustedKeys: { "test-key": trustedPublicKey },
    });
    let requestedChannel: "stable" | "canary" | undefined;
    const stages: string[] = [];
    const progress = createStartupProgress(({ mode, stage }) => stages.push(`${mode}:${stage}`));
    const result = await seedManagedRuntimeFromArtifact({
      reportStartup: progress.report,
      backend: {
        installer,
        install: (directory, options) => installer.install(directory, options),
        activate: (version, options) => installer.activate(version, options),
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async (input) => {
        requestedChannel = input.channel;
        return artifact;
      },
      activateOptions: { selfCheck: passingSelfCheck },
    });
    assert.equal(result, "seeded");
    assert.deepEqual(stages, ["install:source", "install:copy", "install:staged", "install:activationCheck", "install:selfCheck", "install:activate"]);
    assert.equal(requestedChannel, "stable");
    const current = await installer.currentManifest();
    assert.equal(current?.manifest.runtimeVersion, "5.0.0-studio.1");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("seedManagedRuntimeFromArtifact activates a versions tree already in the installer root", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-seed-inplace-"));
  try {
    const installerRoot = join(root, "runtime");
    const artifact = await writeArtifact(join(installerRoot, "versions"), "6.0.0-studio.1");
    const installer = new RuntimeInstaller(installerRoot, {
      trustedKeys: { "test-key": trustedPublicKey },
    });
    const result = await seedManagedRuntimeFromArtifact({
      backend: {
        installer,
        install: (directory) => installer.install(directory),
        activate: async (version, activateOptions) =>
          installer.activate(version, activateOptions ?? { selfCheck: passingSelfCheck }),
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      locateArtifact: async () => artifact,
      activateOptions: { selfCheck: passingSelfCheck },
    });
    assert.equal(result, "seeded");
    const current = await installer.currentManifest();
    assert.equal(current?.manifest.runtimeVersion, "6.0.0-studio.1");
    assert.equal(current?.entrypointPath, join(installerRoot, "versions", "6.0.0-studio.1", "omp.exe"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("createManagedArtifactLocator prefers matching pendingArtifact over artifactRoot", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-locator-pending-"));
  try {
    const diskArtifact = await writeArtifact(join(root, "roots"), "1.0.0");
    const pendingDir = await writeArtifact(join(root, "pending"), "2.0.0");
    const pending = createPendingArtifactRegistry();
    pending.set(pendingDir);

    const locator = createManagedArtifactLocator({
      artifactRoot: join(root, "roots"),
      pendingArtifact: pending,
    });

    const located = await locator({ platform: "win32-x64", channel: "stable" });
    assert.equal(located, pendingDir);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("createManagedArtifactLocator falls back to artifactRoot when pendingArtifact platform/channel mismatches", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-locator-fallback-"));
  try {
    const diskArtifact = await writeArtifact(join(root, "roots"), "1.0.0", "stable");
    const pendingDir = await writeArtifact(join(root, "pending"), "2.0.0", "canary");
    const pending = createPendingArtifactRegistry();
    pending.set(pendingDir);

    const locator = createManagedArtifactLocator({
      artifactRoot: join(root, "roots"),
      pendingArtifact: pending,
    });

    const located = await locator({ platform: "win32-x64", channel: "stable" });
    assert.equal(located, diskArtifact);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("createManagedArtifactLocator ignores pendingArtifact when explicit locateArtifact is injected", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-locator-override-"));
  try {
    const customArtifact = await writeArtifact(join(root, "custom"), "9.9.9");
    const pendingDir = await writeArtifact(join(root, "pending"), "2.0.0");
    const pending = createPendingArtifactRegistry();
    pending.set(pendingDir);

    const locator = createManagedArtifactLocator({
      locateArtifact: async () => customArtifact,
      pendingArtifact: pending,
    });

    const located = await locator({ platform: "win32-x64", channel: "stable" });
    assert.equal(located, customArtifact);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Runtime install clears only the pending artifact consumed by that invocation", async () => {
  const root = await mkdtemp(join(tmpdir(), "omp-install-pending-"));
  try {
    const artifact = await writeArtifact(root, "3.0.0");
    const pending = createPendingArtifactRegistry();
    pending.set(artifact);
    let replacePending = false;
    const service = createDesktopRuntimeInstallService({
      backend: {
        install: async () => ({ runtimeVersion: "3.0.0", channel: "stable" } as RuntimeInstallationManifest),
        activate: async () => {
          if (replacePending) pending.set(join(root, "next-artifact"));
          return { runtimeVersion: "3.0.0", activatedAt: new Date().toISOString() };
        },
      },
      platform: "win32-x64",
      hasTrustedKey: true,
      pendingArtifact: pending,
    });
    assert.equal((await service()).status, "installed");
    assert.equal(pending.peek(), undefined);

    pending.set(artifact);
    replacePending = true;
    assert.equal((await service()).status, "installed");
    assert.equal(pending.peek(), join(root, "next-artifact"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
