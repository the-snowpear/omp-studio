import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const workerPattern = /^archive-worker-([a-f0-9]{64})\.mjs$/u;

// Desktop packages the whole dist tree. Retire only previous builds of this Worker.
export async function pruneArchiveWorkers(directory, current) {
  for (const name of await readdir(directory)) {
    if (name !== current && workerPattern.test(name)) await rm(join(directory, name), { force: true });
  }
}

export async function copyHostBundle(source, destination) {
  const files = readHostBundle(name => readFileSync(join(source, name)));
  await mkdir(destination, { recursive: true });
  for (const [name, bytes] of files) await writeFile(join(destination, name), bytes);
}

/** Verify the same bytes that will be staged, whether read from disk or an ASAR. */
export function readHostBundle(read) {
  const host = read("host.mjs");
  const metadata = read("host.json");
  const manifest = JSON.parse(metadata);
  const digest = bytes => createHash("sha256").update(bytes).digest("hex");
  if (digest(host) !== manifest.sha256) throw new Error("Host artifact checksum mismatch");
  if (!manifest.files?.length) throw new Error("Host manifest is missing the archive Worker");

  const files = new Map([["host.mjs", host], ["host.json", metadata]]);
  for (const entry of manifest.files) {
    // Web records content-addressed names, remote also records the digest separately.
    const name = typeof entry === "string" ? entry : entry.name;
    const hash = workerPattern.exec(name)?.[1];
    if (!hash || !host.includes(name)) throw new Error(`Unexpected Host artifact: ${name}`);
    const bytes = read(name);
    if (digest(bytes) !== hash || (typeof entry !== "string" && entry.sha256 !== hash)) {
      throw new Error(`Host artifact checksum mismatch: ${name}`);
    }
    files.set(name, bytes);
  }
  return files;
}
