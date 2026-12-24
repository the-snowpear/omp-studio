import assert from "node:assert/strict";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { ArtifactLibrary } from "@omp-studio/studio-host";
import {
  ingestClipboardMedia,
  osClipboardFormat,
  parseFileUriList,
  parseMacFilenamesPlist,
  parseWin32DropFiles,
  parseWin32FileNameW,
  readClipboardMediaSnapshot,
  type ClipboardItemLike,
} from "../src/chrome-clipboard.js";

function buildWin32DropFilesBuffer(paths: readonly string[]): Buffer {
  const header = Buffer.alloc(20);
  header.writeUInt32LE(20, 0); // pFiles offset
  header.writeUInt32LE(1, 16); // fWide = true (UTF-16LE)
  const body = Buffer.from(`${paths.join("\0")}\0\0`, "utf16le");
  return Buffer.concat([header, body]);
}

function makeItem(entries: Record<string, Buffer | string>): ClipboardItemLike {
  return {
    types: Object.keys(entries),
    async getType(type: string) {
      const value = entries[type];
      if (value === undefined) throw new Error(`Missing type ${type}`);
      const buf = typeof value === "string" ? Buffer.from(value, "utf8") : value;
      return new Blob([buf]);
    },
  };
}

test("parses Windows CF_HDROP, FileNameW, macOS plist, and text/uri-list clipboard payloads", () => {
  const dropBuf = buildWin32DropFilesBuffer(["C:\\Media\\角色立绘.png", "D:\\Clips\\shot 01.mp4"]);
  assert.deepEqual(parseWin32DropFiles(dropBuf), ["C:\\Media\\角色立绘.png", "D:\\Clips\\shot 01.mp4"]);
  assert.deepEqual(parseWin32DropFiles(Buffer.alloc(10)), []);

  const fileNameW = Buffer.from("C:\\Video\\demo.mov\0ignored", "utf16le");
  assert.deepEqual(parseWin32FileNameW(fileNameW), ["C:\\Video\\demo.mov"]);

  const plist = Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?><plist><array><string>/Users/test/a &amp; b.png</string><string>/Users/test/clip.mp4</string></array></plist>`,
    "utf8",
  );
  assert.deepEqual(parseMacFilenamesPlist(plist), ["/Users/test/a & b.png", "/Users/test/clip.mp4"]);

  const sampleA = join(tmpdir(), "photo 1.webp");
  const sampleB = join(tmpdir(), "video.mp4");
  const uris = `# comment\n${pathToFileURL(sampleA).href}\nhttp://example.com/ignored\n${pathToFileURL(sampleB).href}\n`;
  assert.deepEqual(parseFileUriList(uris), [sampleA, sampleB]);
});

test("reads async Electron ClipboardItems across text/uri-list, OS raw formats, and image fallbacks", async () => {
  const sampleVideo = join(tmpdir(), "reel 01.mp4");

  // 1. Standard text/uri-list wins over any accompanying thumbnail image.
  const fromUri = await readClipboardMediaSnapshot({
    async read() {
      return [
        makeItem({
          "text/uri-list": `${pathToFileURL(sampleVideo).href}\r\n`,
          "image/png": Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        }),
      ];
    },
  }, "darwin");
  assert.deepEqual(fromUri.filePaths, [sampleVideo]);
  assert.equal(fromUri.image, undefined);

  // 2. Raw Windows CF_HDROP via Electron osclipboard format.
  const fromDrop = await readClipboardMediaSnapshot({
    async read() {
      return [makeItem({ [osClipboardFormat("CF_HDROP")]: buildWin32DropFilesBuffer(["C:\\Clips\\demo.mp4"]) })];
    },
  }, "win32");
  assert.deepEqual(fromDrop.filePaths, ["C:\\Clips\\demo.mp4"]);

  // 3. Direct image/webp preserved without lossy re-encoding.
  const fromWebp = await readClipboardMediaSnapshot({
    async read() {
      return [makeItem({ "image/webp": Buffer.from("RIFF-webp") })];
    },
  }, "win32");
  assert.deepEqual(fromWebp.filePaths, []);
  assert.equal(fromWebp.image?.mimeType, "image/webp");
  assert.equal(fromWebp.image?.name, "clipboard-image.webp");

  // 4. Non-web image format (e.g. macOS image/tiff) converted via callback.
  const fromTiff = await readClipboardMediaSnapshot(
    {
      async read() {
        return [makeItem({ "image/tiff": Buffer.from("II*\0") })];
      },
    },
    "darwin",
    () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
  );
  assert.equal(fromTiff.image?.mimeType, "image/png");
  assert.deepEqual([...fromTiff.image!.bytes], [0x89, 0x50, 0x4e, 0x47]);
});

test("ingests copied image, video, audio, and text files while rejecting symlinks and unsupported types", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "studio-clipboard-paste-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = new ArtifactLibrary({ profileDirectory: join(root, "artifacts") });

  const imgPath = join(root, "shot.png");
  const vidPath = join(root, "clip.mp4");
  const audPath = join(root, "bgm.mp3");
  const txtPath = join(root, "prompt.md");
  const zipPath = join(root, "archive.zip");
  const linkPath = join(root, "alias.png");

  await writeFile(imgPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(vidPath, Buffer.from("fake-mp4-bytes"));
  await writeFile(audPath, Buffer.from("fake-mp3-bytes"));
  await writeFile(txtPath, "Sunset portrait prompt", "utf8");
  await writeFile(zipPath, Buffer.from("PK\x03\x04"));
  let symlinkCreated = false;
  try {
    await symlink(imgPath, linkPath);
    symlinkCreated = true;
  } catch { /* Windows without dev mode may disallow file symlinks */ }

  const result = await ingestClipboardMedia(
    { filePaths: [imgPath, vidPath, audPath, txtPath, zipPath, ...(symlinkCreated ? [linkPath] : [])] },
    library,
    { workspaceId: "ws-canvas" },
  );
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.items.length, 4);
  assert.equal(result.skippedOversize, 0);
  assert.equal(result.skippedUnsupported, symlinkCreated ? 2 : 1);

  const kinds = result.items.map((item) => (item.kind === "artifact" ? item.artifact.kind : "text"));
  assert.deepEqual(kinds, ["image", "video", "audio", "text"]);
  assert.equal(result.items[1]!.kind === "artifact" && result.items[1]!.artifact.mimeType, "video/mp4");
  assert.equal(result.items[3]!.kind === "text" && result.items[3]!.text, "Sunset portrait prompt");

  // Bitmap fallback when no file paths are present, and skipped when filesOnly is true.
  const bitmapSnapshot = {
    filePaths: [],
    image: { bytes: new Uint8Array([1, 2, 3, 4]), mimeType: "image/png", name: "clipboard-image.png" },
  };
  const skippedBitmap = await ingestClipboardMedia(bitmapSnapshot, library, { workspaceId: "ws-canvas", filesOnly: true });
  assert.equal(skippedBitmap.ok, true);
  if (skippedBitmap.ok) assert.equal(skippedBitmap.items.length, 0);

  const bitmap = await ingestClipboardMedia(bitmapSnapshot, library, { workspaceId: "ws-canvas" });
  assert.equal(bitmap.ok, true);
  if (!bitmap.ok) return;
  assert.equal(bitmap.items.length, 1);
  assert.equal(bitmap.items[0]!.kind === "artifact" && bitmap.items[0]!.artifact.name, "clipboard-image.png");
});
