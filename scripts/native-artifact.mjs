// Cache the patched Rust addon independently of the TypeScript Runtime bundle.
// The upstream Bazel targets own toolchains and release codegen.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findBun, ompSourceDirectory, repositoryRoot, run, toolingEnvironment } from "./omp-tooling.mjs";
import { RUNTIME_PLATFORMS } from "./target-platform.mjs";

export const NATIVE_SOURCE_INPUTS = [
  "crates", "bazel", ".cargo", "Cargo.toml", "Cargo.lock", "BUILD.bazel",
  "MODULE.bazel", "MODULE.bazel.lock", ".bazelrc", ".bazelignore", ".bazelversion",
  "rust-toolchain.toml", "rustfmt.toml", "scripts/bazel-natives.ts",
  "scripts/host-detect.ts", "scripts/stamp-native-version.ts",
  "packages/natives/native/version-sentinel.js",
];

export function nativeTargets(platform) {
  if (!RUNTIME_PLATFORMS.includes(platform)) throw new Error(`Unsupported native artifact platform: ${platform}`);
  return [platform];
}

// Hash the applied tree, including new seam files, rather than the entire OMP
// commit or patch containers. A TS-only edit must not invalidate Rust output.
// git hash-object applies the checkout's clean filters, including CRLF -> LF.
export function nativeSourceFingerprint(source = ompSourceDirectory) {
  const git = (args, input) => execFileSync("git", args, {
    cwd: source, input, encoding: "utf8", windowsHide: true, maxBuffer: 32 * 1024 * 1024,
  });
  const files = [...new Set(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...NATIVE_SOURCE_INPUTS])
    .split("\0").filter(Boolean))].sort();
  const present = files.filter(file => existsSync(join(source, file)));
  const blobs = present.length ? git(["hash-object", "--stdin-paths"], present.map(file => JSON.stringify(file)).join("\n") + "\n").trim().split("\n") : [];
  return createHash("sha256").update(JSON.stringify({ files, blobs: present.map((file, index) => [file, blobs[index]]) })).digest("hex");
}

export function nativeArtifactKey(platform, source = ompSourceDirectory) {
  nativeTargets(platform);
  const policy = createHash("sha256")
    .update(readFileSync(fileURLToPath(import.meta.url), "utf8").replaceAll("\r\n", "\n"))
    .update(readFileSync(join(repositoryRoot, ".github/actions/setup-native-build/action.yml"), "utf8").replaceAll("\r\n", "\n"))
    .digest("hex").slice(0, 16);
  return `studio-native-v1-${platform}-${policy}-${nativeSourceFingerprint(source)}`;
}

export function buildNativeArtifact(platform, directory) {
  // Capture inputs before Bazel updates derived lockfile metadata or outputs.
  const key = nativeArtifactKey(platform);
  const env = process.env;
  const folder = `natives-${platform}`;
  const file = `pi_natives.${platform}.node`;
  run("bazelisk", [...(env.OMP_BAZEL_RC ? [`--bazelrc=${env.OMP_BAZEL_RC}`] : []), "build", `//:${folder}`], { cwd: ompSourceDirectory, env });
  mkdirSync(join(directory, folder), { recursive: true });
  const output = join(directory, folder, file);
  // Keep the raw, version-independent Bazel output in the layout expected by
  // bazel-natives.ts --source. The target runner stamps and probes the copy.
  if (existsSync(output)) chmodSync(output, 0o644);
  copyFileSync(join(ompSourceDirectory, "bazel-bin", folder, file), output);
  chmodSync(output, 0o644);
  writeFileSync(join(directory, "native-artifact.json"), JSON.stringify({ key, platform }) + "\n");
}

export function installNativeArtifact(platform, directory) {
  const manifest = JSON.parse(readFileSync(join(directory, "native-artifact.json"), "utf8"));
  if (manifest.platform !== platform || manifest.key !== nativeArtifactKey(platform)) {
    throw new Error("Native artifact does not match this platform and patched Rust source tree");
  }
  run(findBun(), ["scripts/bazel-natives.ts", ...nativeTargets(platform), "--source", resolve(directory), "--dest", "packages/natives/native"], {
    cwd: ompSourceDirectory, env: toolingEnvironment(),
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const [mode, platform, directory] = process.argv.slice(2);
  const usage = "Usage: node scripts/native-artifact.mjs key <platform> | build <platform> <directory>";
  if (mode === "build" && (!platform || !directory)) throw new Error(usage);
  if (mode === "key") {
    const key = nativeArtifactKey(platform);
    console.log(key);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `key=${key}\n`);
  } else if (mode === "build") buildNativeArtifact(platform, resolve(directory));
  else throw new Error(usage);
}
