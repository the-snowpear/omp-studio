import { notifyProgress, readFileDigests } from "./file-digests.js";
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import { access, cp, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type ChecksumManifest,
  parseChecksumManifest,
  parseRuntimeSignatureManifest,
  type RuntimeSignatureManifest,
} from "./manifest.js";

export interface SignedArtifactLayout {
  readonly manifestFile: string;
  readonly checksumsFile: string;
  readonly signatureFile: string;
}

export const RUNTIME_ARTIFACT_LAYOUT: SignedArtifactLayout = {
  manifestFile: "runtime-manifest.json",
  checksumsFile: "checksums.json",
  signatureFile: "runtime-signature.json",
};

export const APP_PAYLOAD_ARTIFACT_LAYOUT: SignedArtifactLayout = {
  manifestFile: "app-payload-manifest.json",
  checksumsFile: "checksums.json",
  signatureFile: "payload-signature.json",
};

export interface RuntimeSignatureVerifier {
  verify(signature: RuntimeSignatureManifest, signedPayload: Buffer): boolean;
}

export class ArtifactAlreadyInstalledError extends Error {
  readonly code = "ARTIFACT_ALREADY_INSTALLED";
  constructor(readonly version: string) {
    super(`Runtime ${version} is already installed`);
    this.name = "ArtifactAlreadyInstalledError";
  }
}

export function assertSafeVersion(version: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(version)) {
    throw new TypeError("Runtime version is not safe for a directory name");
  }
}

export function isInside(root: string, candidate: string): boolean {
  const path = relative(resolve(root), resolve(candidate));
  return path === "" || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path));
}

export async function sha256File(path: string, onBytes?: (bytes: number) => void): Promise<string> {
  return (await readFileDigests(path, undefined, onBytes)).digests[0]!;
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
  await rename(temporary, path);
}

export function createTrustedKeyVerifier(
  keys: Readonly<Record<string, string | Buffer>>,
): RuntimeSignatureVerifier {
  return {
    verify(signature, signedPayload) {
      const key = keys[signature.keyId];
      if (key === undefined) return false;
      if (signature.algorithm !== "ed25519") return false;
      try {
        const publicKey = createPublicKey(key);
        if (publicKey.asymmetricKeyType !== "ed25519") return false;
        return verifySignature(
          null,
          signedPayload,
          publicKey,
          Buffer.from(signature.signature, "base64url"),
        );
      } catch {
        return false;
      }
    },
  };
}

export async function verifyFileChecksums(
  artifactDirectory: string,
  files: Record<string, string>,
  watch?: { file: string; report: (bytes: number, total: number) => void },
): Promise<void> {
  for (const [file, expected] of Object.entries(files)) {
    const path = join(artifactDirectory, file);
    if (!isInside(artifactDirectory, path)) throw new Error(`Checksum path escapes artifact: ${file}`);
    const metadata = await lstat(path);
    if (!metadata.isFile()) throw new Error(`Runtime artifact file must be a regular file: ${file}`);
    const total = metadata.size;
    const report = watch?.file === file && total >= 32 * 1024 * 1024 ? watch.report : undefined;
    let read = 0;
    const actual = await sha256File(path, report && (bytes => {
      if (read > total) return;
      read = bytes;
      // Reaching EOF isn't verification. A stale size invalidates the entire meter.
      if (read < total) notifyProgress(report, read, total);
      else if (read > total) notifyProgress(report, 0, 0);
    }));
    if (report && read < total) notifyProgress(report, 0, 0);
    if (actual !== expected) throw new Error(`Checksum mismatch for ${file}`);
    if (report && read === total) notifyProgress(report, total, total);
  }
}

export async function verifyArtifactCoverage(
  artifactDirectory: string,
  files: Record<string, string>,
  metadataFiles: readonly string[] = ["checksums.json", "runtime-signature.json"],
): Promise<void> {
  const ignored = new Set(metadataFiles);
  const walk = async (directory: string): Promise<void> => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const artifactPath = relative(artifactDirectory, path).split(sep).join("/");
      if (entry.isSymbolicLink()) {
        throw new Error(`Runtime artifact cannot contain symbolic links: ${artifactPath}`);
      }
      if (entry.isDirectory()) {
        await walk(path);
      } else if (!entry.isFile()) {
        throw new Error(`Runtime artifact contains an unsupported file type: ${artifactPath}`);
      } else if (!ignored.has(artifactPath) && files[artifactPath] === undefined) {
        throw new Error(`Runtime artifact file is not covered by checksums: ${artifactPath}`);
      }
    }
  };
  await walk(artifactDirectory);
}

export async function verifySignedMetadata<T>(input: {
  readonly directory: string;
  readonly layout: SignedArtifactLayout;
  readonly parseManifest: (value: unknown) => T;
  readonly requireCovered: (manifest: T) => readonly string[];
  readonly trustedKeys: Readonly<Record<string, string | Buffer>>;
  readonly signatureVerifier?: RuntimeSignatureVerifier;
  readonly coverageMessage?: (file: string, manifest: T) => string;
}): Promise<{ manifest: T; checksums: ChecksumManifest; signature: RuntimeSignatureManifest }> {
  // Parse exactly the bytes covered by the signature; never reread metadata.
  const [manifestBytes, checksumsBytes, signatureText] = await Promise.all([
    readFile(join(input.directory, input.layout.manifestFile)),
    readFile(join(input.directory, input.layout.checksumsFile)),
    readFile(join(input.directory, input.layout.signatureFile), "utf8"),
  ]);
  const manifest = input.parseManifest(JSON.parse(manifestBytes.toString("utf8")) as unknown);
  const checksums = parseChecksumManifest(JSON.parse(checksumsBytes.toString("utf8")) as unknown);
  const signature = parseRuntimeSignatureManifest(JSON.parse(signatureText) as unknown);

  const signedPayload = Buffer.concat([manifestBytes, Buffer.from("\0"), checksumsBytes]);

  if (signature.payloadSha256 !== createHash("sha256").update(signedPayload).digest("hex")) {
    throw new Error("Runtime signature does not match the artifact metadata");
  }

  const verifier = input.signatureVerifier ?? createTrustedKeyVerifier(input.trustedKeys);
  if (!verifier.verify(signature, signedPayload)) {
    throw new Error("Runtime signature verification failed");
  }

  const required = input.requireCovered(manifest);
  for (const file of required) {
    if (checksums.files[file] === undefined) {
      if (input.coverageMessage) {
        throw new Error(input.coverageMessage(file, manifest));
      }
      throw new Error(`checksums.json must cover ${file}`);
    }
  }

  return { manifest, checksums, signature };
}

export async function verifySignedArtifact<T>(input: {
  readonly directory: string;
  readonly layout: SignedArtifactLayout;
  readonly parseManifest: (value: unknown) => T;
  readonly requireCovered: (manifest: T) => readonly string[];
  readonly trustedKeys: Readonly<Record<string, string | Buffer>>;
  readonly signatureVerifier?: RuntimeSignatureVerifier;
  readonly coverageMessage?: (file: string, manifest: T) => string;
  readonly verifyFiles?: boolean;
  readonly watchFile?: (manifest: T) => string;
  /** A (0, 0) reading retracts progress when the file size changed during verification. */
  readonly onBytes?: (bytes: number, total: number) => void;
}): Promise<{ manifest: T; checksums: ChecksumManifest; signature: RuntimeSignatureManifest }> {
  const { manifest, checksums, signature } = await verifySignedMetadata(input);

  if (input.verifyFiles !== false) {
    await verifyArtifactCoverage(input.directory, checksums.files, [
      input.layout.checksumsFile,
      input.layout.signatureFile,
    ]);
    let watch;
    if (input.watchFile && input.onBytes) {
      try {
        watch = { file: input.watchFile(manifest), report: input.onBytes };
      } catch { /* A failed progress selector must not skip checksum verification. */ }
    }
    await verifyFileChecksums(input.directory, checksums.files, watch);
  }

  return { manifest, checksums, signature };
}

export async function installVerifiedArtifact(input: {
  readonly sourceDirectory: string;
  readonly versionsDirectory: string;
  readonly version: string;
  readonly requireFile?: string;
  /** Runs on the private staged copy before verification; it must not change file contents. */
  readonly prepareStaging?: (directory: string) => Promise<void>;
  readonly verifyStaging?: (directory: string) => Promise<unknown>;
  /** Repair only: called after staging verification, immediately before replacing the old directory. */
  readonly replaceExisting?: { readonly beforeReplace: () => Promise<void> };
}): Promise<void> {
  assertSafeVersion(input.version);
  if (input.replaceExisting !== undefined && input.verifyStaging === undefined) {
    throw new TypeError("Artifact repair requires staging verification");
  }
  const finalDirectory = join(input.versionsDirectory, input.version);
  if (!isInside(input.versionsDirectory, finalDirectory)) {
    throw new Error("Runtime target escaped the versions directory");
  }

  try {
    await access(finalDirectory);
    if (input.replaceExisting === undefined) throw new ArtifactAlreadyInstalledError(input.version);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await mkdir(input.versionsDirectory, { recursive: true });
  const staging = join(
    input.versionsDirectory,
    `.staging-${input.version}-${randomBytes(6).toString("hex")}`,
  );
  const recovery = join(input.versionsDirectory, `.recovery-${input.version}-${randomBytes(6).toString("hex")}`);
  let movedOriginal = false;

  try {
    await cp(input.sourceDirectory, staging, { recursive: true, errorOnExist: true, force: false });
    await input.prepareStaging?.(staging);
    if (input.requireFile !== undefined) {
      const required = join(staging, input.requireFile);
      let isFile = false;
      try {
        const stat = await lstat(required);
        isFile = stat.isFile();
      } catch {
        isFile = false;
      }
      if (!isInside(staging, required) || !isFile) {
        throw new Error("Runtime entrypoint is missing or escapes the artifact");
      }
    }
    // The source may change during cp; only publish the verified copy.
    await input.verifyStaging?.(staging);
    if (input.replaceExisting !== undefined) {
      await input.replaceExisting.beforeReplace();
      await rename(finalDirectory, recovery);
      movedOriginal = true;
    }
    await rename(staging, finalDirectory);
  } catch (error) {
    if (movedOriginal) {
      try {
        await rename(recovery, finalDirectory);
      } catch (restoreError) {
        throw new AggregateError([error, restoreError], `Artifact replacement failed; original installation is preserved at ${recovery}`);
      }
    }
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
  // A locked old file must not turn a successfully published repair into a failure.
  // If cleanup fails, the hidden recovery directory remains available for inspection.
  if (movedOriginal) await rm(recovery, { recursive: true, force: true }).catch(() => undefined);
}
