import {
  COMPUTER_WORKSPACE_QUERY_KINDS,
  CONTEXT_VIEW_KINDS,
  MODEL_SERVICES_COMMAND_KINDS,
  RUNTIME_VIEW_KINDS,
  UPGRADE_OPERATION_KINDS,
  WORKBENCH_OPERATION_KINDS,
} from "@omp-studio/studio-protocol";
import assert from "node:assert/strict";
import { generateKeyPairSync, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  MANAGED_ENTRYPOINT,
  PATCHES_DIRECTORY,
  canonicalJson,
  commandBaselineHash,
  computePatchHashes,
  derivePatchsetVersion,
  deriveRuntimeVersion,
  generateRuntimeArtifact,
  implementedCapabilities,
  implementedManifestHash,
  limitedCapabilities,
  nextPatchsetVersion,
  readPatchSeries,
  readUpstreamPin,
  readUpstreamVersion,
  seriesDigest,
  sha256Hex,
} from "./runtime-artifact.mjs";
import { execFileSync } from "node:child_process";
import { assertOverlayPresent, overlayHash, overlayRoot } from "./omp-overlay.mjs";
import { findBun, ompSourceDirectory } from "./omp-tooling.mjs";
import {
  PATCHSET_VERSION_FILE,
  UPSTREAM_COMMIT_FILES,
  readUpstreamCommitConstant,
  digestibleOverlaySource,
  readPatchsetVersionConstant,
  withPatchsetVersionConstant,
} from "./omp-seam.mjs";
import { RuntimeInstaller } from "../packages/runtime-installer/dist/src/index.js";

const REAL_UPSTREAM_COMMIT = "e3b95344b3f24c7bbe42c9e482b05419cd337a00";
const FIXTURE_COMMAND_MANIFEST_HASH = `sha256:${"c".repeat(64)}`;

test("packaged capability order and hash match the Runtime protocol", () => {
  const source = [
    'import { STUDIO_IMPLEMENTED_CAPABILITIES, STUDIO_LIMITED_CAPABILITIES, stableImplementedManifestHash } from "./packages/coding-agent/src/studio/bridge-protocol.ts";',
    'console.log(JSON.stringify({ ids: STUDIO_IMPLEMENTED_CAPABILITIES, limited: Object.fromEntries(Object.entries(STUDIO_LIMITED_CAPABILITIES).map(([id, value]) => [id, value.limitations])), hash: stableImplementedManifestHash("capabilities") }));',
  ].join("\n");
  const runtime = JSON.parse(execFileSync(findBun(), ["-e", source], {
    cwd: ompSourceDirectory,
    encoding: "utf8",
    timeout: 30_000,
  }));
  assert.deepEqual(implementedCapabilities(), runtime.ids);
  assert.deepEqual(limitedCapabilities(), runtime.limited);
  assert.equal(implementedManifestHash("capabilities"), runtime.hash);
});

async function fixtureInputs() {
  const root = await mkdtemp(join(tmpdir(), "omp-artifact-test-"));
  const upstream = {
    repository: "https://example.invalid/upstream.git",
    commit: REAL_UPSTREAM_COMMIT,
    firstPlatform: "win32-x64",
    entrypoint: "omp.exe",
  };
  const series = {
    upstreamCommit: REAL_UPSTREAM_COMMIT,
    patches: ["0001-first.patch", "0002-second.patch"],
  };
  const patchesDirectory = join(root, "patches");
  await mkdir(patchesDirectory);
  await writeFile(join(patchesDirectory, "0001-first.patch"), "patch-one\n");
  await writeFile(join(patchesDirectory, "0002-second.patch"), "patch-two\n");
  const binaryPath = join(root, "omp.exe");
  await writeFile(binaryPath, "fixture-binary-bytes\n");
  const vendorPackageJson = join(root, "package.json");
  await writeFile(vendorPackageJson, `${JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "17.2.12" })}\n`);
  const { privateKey: signingKey, publicKey } = generateKeyPairSync("ed25519");
  const runtimeIdentity = {
    runtimeVersion: "17.2.12-studio.2",
    upstreamVersion: "17.2.12",
    upstreamCommit: REAL_UPSTREAM_COMMIT,
    selectedProtocolVersion: 1,
    profile: "limited",
    capabilityHash: implementedManifestHash("capabilities"),
    commandManifestHash: FIXTURE_COMMAND_MANIFEST_HASH,
  };
  return {
    root,
    upstream,
    series,
    patchesDirectory,
    binaryPath,
    vendorPackageJson,
    signingKey,
    publicKey,
    keyId: "fixture-key",
    runtimeIdentity,
    // Pinned so the unit fixtures stay hermetic; the real overlay digest is
    // exercised by the repository-level tests further down.
    overlay: `sha256:${"a".repeat(64)}`,
  };
}

test("artifact metadata is deterministic and free of timestamps and absolute paths", async () => {
  const inputs = await fixtureInputs();
  const first = await generateRuntimeArtifact({
    ...inputs,
    upstreamVersion: "17.2.12",
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out-a"),
  });
  const second = await generateRuntimeArtifact({
    ...inputs,
    upstreamVersion: "17.2.12",
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out-b"),
  });

  assert.equal(first.manifest.runtimeVersion, second.manifest.runtimeVersion);
  assert.equal(first.manifest.capabilityHash, second.manifest.capabilityHash);
  assert.equal(first.manifest.commandManifestHash, second.manifest.commandManifestHash);
  assert.deepEqual(
    await readFile(first.manifestPath, "utf8"),
    await readFile(second.manifestPath, "utf8"),
  );
  assert.deepEqual(
    await readFile(first.checksumsPath, "utf8"),
    await readFile(second.checksumsPath, "utf8"),
  );
  assert.deepEqual(
    await readFile(first.signaturePath, "utf8"),
    await readFile(second.signaturePath, "utf8"),
  );

  const manifestText = await readFile(first.manifestPath, "utf8");
  assert.ok(!manifestText.includes("generatedAt"), "no generatedAt timestamp may leak");
  assert.ok(!manifestText.includes(inputs.root), "no absolute path may leak");
  assert.ok(!manifestText.includes(":\\"), "no Windows drive path may leak");
});

test("artifact manifest carries the contract fields derived from real pin/series/binary", async () => {
  const inputs = await fixtureInputs();
  const { manifest, checksums, provenance } = await generateRuntimeArtifact({
    ...inputs,
    upstreamVersion: "17.2.12",
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out"),
  });

  assert.equal(manifest.runtimeVersion, "17.2.12-studio.2");
  assert.equal(manifest.upstreamVersion, "17.2.12");
  assert.equal(manifest.upstreamCommit, REAL_UPSTREAM_COMMIT);
  assert.equal(manifest.patchsetVersion, "studio.2");
  assert.deepEqual(manifest.studioProtocol, { min: 1, max: 1 });
  assert.equal(manifest.profile, "limited");
  assert.equal(manifest.platform, "win32-x64");
  assert.equal(manifest.entrypoint, "omp.exe");
  assert.equal(manifest.channel, "stable");
  assert.match(manifest.capabilityHash, /^sha256:[a-f0-9]{64}$/u);
  assert.match(manifest.commandManifestHash, /^sha256:[a-f0-9]{64}$/u);
  assert.notEqual(manifest.capabilityHash, manifest.commandManifestHash);
  const capabilities = implementedCapabilities();
  const typedCapabilities = [
    ...COMPUTER_WORKSPACE_QUERY_KINDS,
    ...CONTEXT_VIEW_KINDS,
    ...RUNTIME_VIEW_KINDS,
    ...MODEL_SERVICES_COMMAND_KINDS,
    "settings.approval",
    "composer.predictions",
    "composer.audio",
    ...WORKBENCH_OPERATION_KINDS.filter(kind => kind !== "live.audio.prepare" && kind !== "live.audio.start"),
    ...UPGRADE_OPERATION_KINDS,
  ];
  assert.deepEqual(new Set(capabilities.filter(id => typedCapabilities.includes(id))), new Set(typedCapabilities));
  assert.equal(new Set(capabilities).size, capabilities.length);
  assert.equal(manifest.capabilityHash, implementedManifestHash("capabilities"));
  assert.equal(manifest.commandManifestHash, FIXTURE_COMMAND_MANIFEST_HASH);
  assert.deepEqual(limitedCapabilities()["loop.enable"], ["Token limits are unsupported; use turns or minutes"]);

  assert.equal(provenance.upstreamCommit, REAL_UPSTREAM_COMMIT);
  assert.deepEqual(provenance.patches, ["0001-first.patch", "0002-second.patch"]);
  assert.equal(
    provenance.patchHashes["0001-first.patch"],
    sha256Hex("patch-one\n"),
    "patch hash must come from the real patch content",
  );
  assert.equal(provenance.entrypointSha256, sha256Hex("fixture-binary-bytes\n"));

  assert.equal(checksums.algorithm, "sha256");
  assert.equal(
    checksums.files["omp.exe"],
    sha256Hex("fixture-binary-bytes\n"),
    "checksums must hash the real binary bytes",
  );
  const manifestText = await readFile(join(inputs.root, "out", "runtime-manifest.json"), "utf8");
  assert.equal(checksums.files["runtime-manifest.json"], sha256Hex(manifestText));
  assert.deepEqual(
    await readFile(join(inputs.root, "out", "omp.exe"), "utf8"),
    "fixture-binary-bytes\n",
    "the built entrypoint binary must be part of the artifact",
  );
  assert.equal(
    canonicalJson(manifest),
    manifestText,
    "emitted manifest must use the canonical serialization",
  );

  const manifestBytes = await readFile(join(inputs.root, "out", "runtime-manifest.json"));
  const checksumsBytes = await readFile(join(inputs.root, "out", "checksums.json"));
  const signedPayload = Buffer.concat([manifestBytes, Buffer.from("\0"), checksumsBytes]);
  const signature = JSON.parse(await readFile(join(inputs.root, "out", "runtime-signature.json"), "utf8"));
  assert.equal(signature.algorithm, "ed25519");
  assert.equal(signature.keyId, "fixture-key");
  assert.equal(signature.payloadSha256, sha256Hex(signedPayload));
  assert.equal(verify(null, signedPayload, inputs.publicKey, Buffer.from(signature.signature, "base64url")), true);
});

test("generated signed artifact is accepted by the production installer verifier", async () => {
  const inputs = await fixtureInputs();
  const outDirectory = join(inputs.root, "installable");
  const generated = await generateRuntimeArtifact({
    ...inputs,
    upstreamVersion: "17.2.12",
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory,
  });
  const installer = new RuntimeInstaller(join(inputs.root, "installed"), {
    trustedKeys: {
      [inputs.keyId]: inputs.publicKey.export({ type: "spki", format: "pem" }),
    },
  });
  assert.equal((await installer.install(outDirectory)).runtimeVersion, generated.manifest.runtimeVersion);
});

test("packaging requires authenticated Runtime identity and rejects drift", async () => {
  const inputs = await fixtureInputs();
  const base = {
    ...inputs,
    upstreamVersion: "17.2.12",
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out"),
  };
  await assert.rejects(
    generateRuntimeArtifact({ ...base, runtimeIdentity: undefined }),
    /identity evidence is required/u,
  );
  await assert.rejects(
    generateRuntimeArtifact({
      ...base,
      runtimeIdentity: { ...inputs.runtimeIdentity, commandManifestHash: `sha256:${"d".repeat(63)}` },
    }),
    /commandManifestHash is not a sha256 digest/u,
  );
  await assert.rejects(
    generateRuntimeArtifact({
      ...base,
      runtimeIdentity: { ...inputs.runtimeIdentity, capabilityHash: `sha256:${"e".repeat(64)}` },
    }),
    /capability hash does not match/u,
  );
});

// `probeRuntimeIdentity` re-derives the probed hash this way before packaging
// pins it, so a Runtime that folds skills / extensions / MCP prompts / file
// commands back into the hash fails the build instead of shipping an installer
// that rejects its own managed Runtime on every differently-configured machine.
test("command baseline hash covers only builtin-sourced commands", () => {
  const builtin = [
    { id: "builtin.help", name: "help", source: "builtin" },
    { id: "studio.session-title.ensure", name: "session-title.ensure", source: "builtin" },
  ];
  const baselineOnly = { upstreamCommit: REAL_UPSTREAM_COMMIT, commands: builtin, unclassifiedBuiltins: [] };
  const expected = `sha256:${sha256Hex(JSON.stringify(baselineOnly))}`;

  assert.equal(commandBaselineHash({ ...baselineOnly, hash: "ignored" }), expected);
  assert.equal(
    commandBaselineHash({
      upstreamCommit: REAL_UPSTREAM_COMMIT,
      commands: [
        ...builtin,
        { id: "skill.review", name: "review", source: "skill" },
        { id: "file-command.deploy", name: "deploy", source: "file-command" },
      ],
      unclassifiedBuiltins: [],
    }),
    expected,
    "environment-derived commands must not move the baseline hash",
  );
  assert.notEqual(
    commandBaselineHash({ ...baselineOnly, unclassifiedBuiltins: ["mystery"] }),
    expected,
    "unclassified builtins are part of the attested surface",
  );
});

test("only the capability manifest is reproducible from the package definition", () => {
  assert.throws(() => implementedManifestHash("commands"), /commandBaselineHash/u);
});

test("real repository pin and series resolve to the pinned runtime identity", async () => {
  const upstream = await readUpstreamPin();
  const series = await readPatchSeries();
  const upstreamVersion = await readUpstreamVersion();
  assert.equal(upstream.commit, REAL_UPSTREAM_COMMIT);
  assert.equal(series.upstreamCommit, upstream.commit);
  assert.equal(upstream.entrypoint, "omp.exe");
  assert.deepEqual(upstream.entrypoints, { win32: "omp.exe", darwin: "omp", linux: "omp" });
  assert.deepEqual(upstream.platforms, ["win32-x64", "win32-arm64", "darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]);
  assert.equal(upstreamVersion, "19.8.2");
  const patchsetVersion = derivePatchsetVersion(series);
  assert.match(patchsetVersion, /^studio\.\d+$/u);
  assert.equal(patchsetVersion, series.patchsetVersion);
  assert.equal(deriveRuntimeVersion(upstreamVersion, series), `19.8.2-${patchsetVersion}`);
  for (const name of series.patches) {
    assert.ok(existsSync(join(PATCHES_DIRECTORY, name)), `series patch must exist: ${name}`);
  }
});

test("patchset version is recorded, not counted, so consolidating patches cannot reuse an installed version", () => {
  const consolidated = { patchsetVersion: "studio.35", patches: ["0001-a.patch", "0002-b.patch"] };
  assert.equal(derivePatchsetVersion(consolidated), "studio.35");
  assert.equal(nextPatchsetVersion("studio.35"), "studio.36");
  assert.throws(() => nextPatchsetVersion("35"), /studio\.<n>/u);
  assert.throws(() => nextPatchsetVersion(undefined), /studio\.<n>/u);
});

test("the Runtime's reported patchset version matches series.json", async () => {
  const series = await readPatchSeries();
  const source = await readFile(join(overlayRoot, ...PATCHSET_VERSION_FILE.split("/")), "utf8");
  assert.equal(readPatchsetVersionConstant(source), series.patchsetVersion);
});

test("series.json patchsetDigest matches current overlay and seam patches", async () => {
  const series = await readPatchSeries();
  const patchHashes = await computePatchHashes(PATCHES_DIRECTORY, series.patches);
  const actualDigest = seriesDigest({ overlayHash: await overlayHash(), patchHashes });
  assert.equal(
    series.patchsetDigest,
    actualDigest,
    "omp-patch/overlay or omp-patch/patches changed without running npm run omp:patches:regen",
  );
});

test("all Runtime upstream identity constants match the source pin before compilation", async () => {
  const upstream = await readUpstreamPin();
  for (const relativePath of UPSTREAM_COMMIT_FILES) {
    assert.equal(readUpstreamCommitConstant(await readFile(join(overlayRoot, relativePath), "utf8")), upstream.commit, relativePath);
  }
  assert.throws(() => readUpstreamCommitConstant('const UPSTREAM_COMMIT = "stale";'), /UPSTREAM_COMMIT/);
});

test("the overlay digest ignores the derived patchset version literal", () => {
  const source = [
    'const UPSTREAM_COMMIT = "abc";',
    'const PATCHSET_VERSION = "studio.4";',
    "const other = 1;",
    "",
  ].join("\n");
  const bumped = withPatchsetVersionConstant(source, "studio.5");

  // Rewriting the literal is a real edit...
  assert.notEqual(bumped, source);
  assert.equal(readPatchsetVersionConstant(bumped), "studio.5");
  // ...but the digest must not see it, or every bump would demand another bump.
  assert.equal(
    digestibleOverlaySource(PATCHSET_VERSION_FILE, source),
    digestibleOverlaySource(PATCHSET_VERSION_FILE, bumped),
  );
  // Other content in the same file still counts, and other files are untouched.
  assert.notEqual(
    digestibleOverlaySource(PATCHSET_VERSION_FILE, source),
    digestibleOverlaySource(PATCHSET_VERSION_FILE, source.replace("const other = 1;", "const other = 2;")),
  );
  assert.equal(digestibleOverlaySource("packages/coding-agent/src/studio/other.ts", source), source);
  assert.throws(() => readPatchsetVersionConstant("const NOPE = 1;\n"), /does not declare a PATCHSET_VERSION/u);
});

test("series digest changes with overlay content and with seam patch content", () => {
  const patchHashes = { "0001-a.patch": "a".repeat(64) };
  const baseline = seriesDigest({ overlayHash: `sha256:${"1".repeat(64)}`, patchHashes });
  assert.match(baseline, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(baseline, seriesDigest({ overlayHash: `sha256:${"1".repeat(64)}`, patchHashes }));
  assert.notEqual(baseline, seriesDigest({ overlayHash: `sha256:${"2".repeat(64)}`, patchHashes }));
  assert.notEqual(
    baseline,
    seriesDigest({ overlayHash: `sha256:${"1".repeat(64)}`, patchHashes: { "0001-a.patch": "b".repeat(64) } }),
  );
});

test("real overlay is non-empty and its digest lands in artifact provenance", async () => {
  const upstream = await readUpstreamPin();
  const series = await readPatchSeries();
  const upstreamVersion = await readUpstreamVersion();
  const files = await assertOverlayPresent();
  assert.ok(files.length > 0);
  const digest = await overlayHash();
  assert.match(digest, /^sha256:[a-f0-9]{64}$/u);

  const inputs = await fixtureInputs();
  const { provenance } = await generateRuntimeArtifact({
    upstream,
    series,
    upstreamVersion,
    binaryPath: inputs.binaryPath,
    patchesDirectory: PATCHES_DIRECTORY,
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out-overlay"),
    signingKey: inputs.signingKey,
    keyId: inputs.keyId,
    runtimeIdentity: {
      ...inputs.runtimeIdentity,
      runtimeVersion: deriveRuntimeVersion(upstreamVersion, series),
      upstreamVersion,
      upstreamCommit: upstream.commit,
    },
  });
  assert.equal(provenance.overlayHash, digest);
});

test("real patch series contributes real patch content hashes", async () => {
  const upstream = await readUpstreamPin();
  const series = await readPatchSeries();
  const upstreamVersion = await readUpstreamVersion();
  const inputs = await fixtureInputs();
  const { provenance } = await generateRuntimeArtifact({
    upstream,
    series,
    upstreamVersion,
    binaryPath: inputs.binaryPath,
    patchesDirectory: PATCHES_DIRECTORY,
    platform: "win32-x64",
    entrypoint: MANAGED_ENTRYPOINT,
    outDirectory: join(inputs.root, "out"),
    signingKey: inputs.signingKey,
    keyId: inputs.keyId,
    runtimeIdentity: {
      ...inputs.runtimeIdentity,
      runtimeVersion: deriveRuntimeVersion(upstreamVersion, series),
      upstreamVersion,
      upstreamCommit: upstream.commit,
    },
  });
  assert.deepEqual(Object.keys(provenance.patchHashes), series.patches);
  for (const name of series.patches) {
    assert.equal(
      provenance.patchHashes[name],
      sha256Hex(await readFile(join(PATCHES_DIRECTORY, name))),
    );
  }
});

test("a macOS artifact is named omp regardless of the build machine", async () => {
  const inputs = await fixtureInputs();
  const binaryPath = join(inputs.root, "omp");
  await writeFile(binaryPath, "fixture-binary-bytes\n");
  const { manifest, checksums } = await generateRuntimeArtifact({
    ...inputs,
    binaryPath,
    upstreamVersion: "17.2.12",
    platform: "darwin-arm64",
    outDirectory: join(inputs.root, "out-darwin"),
  });
  assert.equal(manifest.platform, "darwin-arm64");
  assert.equal(manifest.entrypoint, "omp");
  assert.deepEqual(Object.keys(checksums.files).sort(), ["omp", "runtime-manifest.json"]);
  assert.ok(existsSync(join(inputs.root, "out-darwin", "omp")));
  await assert.rejects(
    generateRuntimeArtifact({
      ...inputs,
      upstreamVersion: "17.2.12",
      platform: "darwin-arm64",
      entrypoint: MANAGED_ENTRYPOINT,
      outDirectory: join(inputs.root, "out-darwin-exe"),
    }),
    /for darwin-arm64 must be "omp"/u,
  );
});

test("pin entrypoints and platforms must agree with the managed table", async () => {
  const inputs = await fixtureInputs();
  const generate = (upstream) =>
    generateRuntimeArtifact({
      ...inputs,
      upstream,
      upstreamVersion: "17.2.12",
      platform: "win32-x64",
      outDirectory: join(inputs.root, "out-pin"),
    });
  await assert.rejects(generate({ ...inputs.upstream, entrypoints: { win32: "omp.exe", darwin: "omp.exe" } }), /entrypoint for darwin/u);
  await assert.rejects(generate({ ...inputs.upstream, entrypoints: { linux: "omp.exe" } }), /entrypoint for linux/u);
  await assert.rejects(generate({ ...inputs.upstream, platforms: ["win32-x64", "solaris-x64"] }), /solaris-x64 is not a supported/u);
});

test("entrypoint must match the artifact platform and the binary must match it", async () => {
  const inputs = await fixtureInputs();
  await assert.rejects(
    generateRuntimeArtifact({
      ...inputs,
      upstreamVersion: "17.2.12",
      platform: "win32-x64",
      entrypoint: "omp-studio.exe",
      outDirectory: join(inputs.root, "out"),
    }),
    /omp-studio\.exe.*reserved/u,
  );
  await assert.rejects(
    generateRuntimeArtifact({
      ...inputs,
      upstreamVersion: "17.2.12",
      platform: "win32-x64",
      entrypoint: MANAGED_ENTRYPOINT,
      binaryPath: join(inputs.root, "other.exe"),
      outDirectory: join(inputs.root, "out"),
    }),
    /does not match managed entrypoint/u,
  );
});

test("pin and series commit mismatch is rejected", async () => {
  const inputs = await fixtureInputs();
  const series = { ...inputs.series, upstreamCommit: "a".repeat(40) };
  await assert.rejects(
    generateRuntimeArtifact({
      ...inputs,
      series,
      upstreamVersion: "17.2.12",
      platform: "win32-x64",
      entrypoint: MANAGED_ENTRYPOINT,
      outDirectory: join(inputs.root, "out"),
    }),
    /OMP pin mismatch/u,
  );
});
import { run as runTooling } from "./omp-tooling.mjs";
test("patch capture preserves whitespace-only trailing context", () => {
  assert.equal(runTooling(process.execPath, ["-e", "process.stdout.write('diff\\n \\n')"], { capture: true, trim: false }), "diff\n \n");
});
