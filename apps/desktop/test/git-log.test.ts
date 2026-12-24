import assert from "node:assert/strict";
import test from "node:test";

import { classifyLogRelation, parseLogDecorations, parseLogRecords, parseNameStatus, parseNumstatZ } from "../src/git-log.js";

test("parseLogDecorations maps HEAD, local, remote and tag pills", () => {
  const refs = parseLogDecorations("HEAD -> main, origin/main, tag: v1.0");
  assert.deepEqual(refs, [
    { name: "HEAD", kind: "head", current: true },
    { name: "main", kind: "local", current: true },
    { name: "origin/main", kind: "remote", current: false },
    { name: "v1.0", kind: "tag", current: false },
  ]);
});

test("parseLogRecords splits NUL fields and classifies outgoing commits", () => {
  const head = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const parent = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const stdout = `${head}\0${parent}\0HEAD -> main\0merge feature\0Ada\0${"2026-08-17T00:00:00+08:00"}\u001e${parent}\0\0origin/main\0initial\0Ada\0${"2026-08-16T00:00:00+08:00"}\u001e`;
  const commits = parseLogRecords(stdout, { headOid: head, outgoing: new Set([head]), incoming: new Set() });
  assert.equal(commits.length, 2);
  assert.equal(commits[0]?.relation, "head");
  assert.equal(commits[0]?.parents[0], parent);
  assert.equal(commits[0]?.refs.some((ref) => ref.kind === "local" && ref.current), true);
  assert.equal(commits[1]?.relation, "common");
  assert.equal(commits[1]?.refs[0]?.kind, "remote");
});

test("parseNameStatus preserves non-ASCII and special characters in NUL-delimited output", () => {
  const files = parseNameStatus("M\0src/a.ts\0R100\0旧文件.md\0新文件.md\0C090\0a\tb\0c\nd\0A\0文档\\说明.md\0");
  assert.deepEqual(files, [
    { path: "src/a.ts", status: "modified" },
    { path: "新文件.md", status: "renamed", originalPath: "旧文件.md" },
    { path: "c\nd", status: "copied", originalPath: "a\tb" },
    { path: "文档\\说明.md", status: "added" },
  ]);
  assert.deepEqual(parseNameStatus(""), []);
  assert.deepEqual(parseNameStatus("R100\0only-old"), []);
});

test("parseNumstatZ parses non-ASCII paths, binary entries and renames", () => {
  const rows = parseNumstatZ("-\t-\t图片/图.png\x001\t2\t\x00旧名.md\x00新名.md\x003\t0\t文档/说明.md\x00");
  assert.deepEqual(rows, [
    { path: "图片/图.png" },
    { path: "新名.md", insertions: 1, deletions: 2 },
    { path: "文档/说明.md", insertions: 3, deletions: 0 },
  ]);
});

test("classifyLogRelation prefers HEAD over outgoing", () => {
  const oid = "cccccccccccccccccccccccccccccccccccccccc";
  assert.equal(classifyLogRelation(oid, oid, new Set([oid]), new Set()), "head");
  assert.equal(classifyLogRelation(oid, "other", new Set([oid]), new Set()), "outgoing");
  assert.equal(classifyLogRelation(oid, "other", new Set(), new Set([oid])), "incoming");
});
