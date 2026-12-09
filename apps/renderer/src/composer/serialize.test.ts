import { describe, expect, it } from "vitest";

import {
  chipCopyToken,
  displayDocForUserMessage,
  displayDocFromSerializedText,
  hasSerializedReference,
  parseSessionText,
  quoteMentionPath,
  serializeChip,
  serializeDoc,
  snapshotFromDoc,
  snapshotFromText,
  snapshotFromTextAndImages,
} from "./serialize";
import { canUseNativeSessionReference, serializeSessionReference } from "./sessionReference";
import { parseSessionUri } from "./sessionUri";
import { richTextToComposerDoc } from "./richTextAdapter";
import { attachUserThumbs } from "../conversation/userMessageThumbs";

it("localizes stored image labels while preserving IDs, image order, and legacy serialization", () => {
  const first = { type: "image" as const, mimeType: "image/png" as const, data: "first" };
  const second = { type: "image" as const, mimeType: "image/png" as const, data: "second" };
  const stored = displayDocFromSerializedText("[图2] [图1]", [first, second], true);
  const labels = (doc: typeof stored) => doc.nodes.flatMap(node => node.type === "chip" ? [node.chip.label] : []);
  const ids = (doc: typeof stored) => doc.nodes.flatMap(node => node.type === "chip" ? [node.chip.id] : []);
  const english = displayDocForUserMessage("[图2] [图1]", stored, undefined, false);
  expect(labels(english)).toEqual(["Img2", "Img1"]);
  expect(ids(english)).toEqual(ids(stored));
  expect(labels(stored)).toEqual(["图2", "图1"]);
  expect(serializeDoc(english)).toEqual(serializeDoc(stored));
  expect(labels(displayDocForUserMessage("", english, undefined, true))).toEqual(["图2", "图1"]);

  const reloaded = attachUserThumbs(displayDocFromSerializedText("[图2] [Img1]", undefined, false), [
    { label: "图1", image: first }, { label: "图2", image: second },
  ]);
  expect(reloaded.nodes.flatMap(node => node.type === "chip" ? [node.chip.image] : [])).toEqual([second, first]);

  const mixed = displayDocFromSerializedText("@shots/pic.png [图1]", undefined, false);
  const restored = attachUserThumbs(mixed, [{ label: "图1", path: "shots\\pic.png", image: first }, { label: "图2", image: second }]);
  expect(restored.nodes.flatMap(node => node.type === "chip" ? [node.chip.image] : [])).toEqual([first, second]);
  const clipboardOnly = attachUserThumbs(mixed, [{ label: "图1", image: second }]);
  expect(clipboardOnly.nodes.flatMap(node => node.type === "chip" ? [node.chip.image] : [])).toEqual([undefined, second]);
  const repeated = attachUserThumbs(displayDocFromSerializedText("[图2] [图1] [Img2]", undefined, false), [{ label: "图1", image: first }, { label: "图2", image: second }]);
  expect(repeated.nodes.flatMap(node => node.type === "chip" ? [node.chip.image] : [])).toEqual([second, first, second]);
});
import type { ComposerChip, ComposerDoc } from "./types";
import type { GitHubReferenceSnapshot } from "./githubReference";
import type { GitCommitReferenceSnapshot } from "./gitCommitReference";

describe("GitHub reference round trips", () => {
  it("preserves captured discussion and diffs through send, reload, copy and restore", () => {
    const reference: GitHubReferenceSnapshot = { key: "github.com/acme/repo/pr/42", kind: "pr", number: 42, title: "Theme fix", url: "https://github.com/acme/repo/pull/42", updatedAt: "2026-11-01", headOid: "abc123", text: "Discussion @someone\n```diff\n- old\n+ new\n```\n</github-reference>\n中文 🚀" };
    const capsule: ComposerChip = { id: "gh", kind: "github", label: "PR #42 Theme fix", reference };
    const original = snapshotFromDoc({ nodes: [{ type: "text", value: "Review " }, { type: "chip", chip: capsule }, { type: "text", value: " please" }] });
    const reloaded = displayDocFromSerializedText(original.text);
    expect(reloaded.nodes).toHaveLength(3);
    expect(reloaded.nodes[1]).toMatchObject({ type: "chip", chip: { kind: "github", reference } });
    expect(serializeDoc(reloaded).text).toBe(original.text);
    expect(snapshotFromTextAndImages(original.text).doc.nodes[1]).toMatchObject({ type: "chip", chip: { reference } });
    expect(displayDocFromSerializedText(chipCopyToken(capsule)).nodes[0]).toMatchObject({ type: "chip", chip: { reference } });
  });
});

it("preserves a local commit reference through send, reload, copy and restore", () => {
  const reference: GitCommitReferenceSnapshot = { kind: "commit", key: "local/repo/abc123", oid: "abc1234", title: "Fix theme", text: "Author: Ada\nFiles: src/app.ts\n</git-commit-reference>\n中文 🚀" };
  const capsule: ComposerChip = { id: "commit", kind: "git-commit", label: "Commit abc1234 Fix theme", reference };
  const original = snapshotFromDoc({ nodes: [{ type: "text", value: "Review " }, { type: "chip", chip: capsule }, { type: "text", value: " please" }] });
  const reloaded = displayDocFromSerializedText(original.text);
  expect(reloaded.nodes[1]).toMatchObject({ type: "chip", chip: { kind: "git-commit", reference } });
  expect(serializeDoc(reloaded).text).toBe(original.text);
  expect(snapshotFromTextAndImages(original.text).doc.nodes[1]).toMatchObject({ type: "chip", chip: { reference } });
  expect(displayDocFromSerializedText(chipCopyToken(capsule)).nodes[0]).toMatchObject({ type: "chip", chip: { reference } });
});

function chip(partial: Partial<ComposerChip> & Pick<ComposerChip, "kind" | "label">): ComposerChip {
  return { id: partial.id ?? "c1", ...partial };
}

describe("quoteMentionPath", () => {
  it("leaves simple relative paths bare", () => {
    expect(quoteMentionPath("src/App.tsx")).toBe("src/App.tsx");
  });

  it("quotes paths with spaces", () => {
    expect(quoteMentionPath("docs/my notes.md")).toBe('"docs/my notes.md"');
  });

  it("normalizes backslashes", () => {
    expect(quoteMentionPath("src\\foo.ts")).toBe("src/foo.ts");
  });
});

describe("serializeChip", () => {
  it("serializes files as @path", () => {
    expect(serializeChip(chip({ kind: "file", label: "App.tsx", path: "apps/renderer/src/App.tsx" }))).toBe(
      "@apps/renderer/src/App.tsx",
    );
  });

  it("serializes directories with a trailing slash", () => {
    expect(serializeChip(chip({ kind: "dir", label: "src", path: "apps/renderer/src" }))).toBe("@apps/renderer/src/");
  });

  it("serializes skills as /skill:name", () => {
    expect(serializeChip(chip({ kind: "skill", label: "commit-msg", name: "commit-msg" }))).toBe("/skill:commit-msg");
  });

  it("does not put mode capsules into the prompt text", () => {
    expect(serializeChip(chip({ kind: "mode", label: "fast", name: "fast" }))).toBe("");
  });

  it("serializes agents as @name", () => {
    expect(serializeChip(chip({ kind: "agent", label: "code-reviewer", name: "code-reviewer" }))).toBe("@code-reviewer");
  });

  it("serializes clipboard images as 图N", () => {
    expect(
      serializeChip(
        chip({
          kind: "image",
          label: "图1",
          image: { type: "image", mimeType: "image/png", data: "abc" },
        }),
        1,
      ),
    ).toBe("[图1]");
  });

  it("falls back to @path when an image chip has no bytes", () => {
    expect(serializeChip(chip({ kind: "image", label: "logo.png", path: "assets/logo.png" }))).toBe("@assets/logo.png");
  });

  it("keeps a disk image as @path even when preview bytes are attached", () => {
    expect(
      serializeChip(
        chip({
          kind: "image",
          label: "logo.png",
          path: "assets/logo.png",
          image: { type: "image", mimeType: "image/png", data: "abc" },
        }),
      ),
    ).toBe("@assets/logo.png");
  });
});

describe("serializeDoc", () => {
  it("keeps prose and numbers clipboard images in order", () => {
    const doc: ComposerDoc = {
      nodes: [
        { type: "text", value: "看 " },
        {
          type: "chip",
          chip: chip({
            kind: "image",
            label: "图1",
            image: { type: "image", mimeType: "image/png", data: "aaa" },
          }),
        },
        { type: "text", value: " 和 " },
        {
          type: "chip",
          chip: chip({
            id: "c2",
            kind: "image",
            label: "图2",
            image: { type: "image", mimeType: "image/jpeg", data: "bbb" },
          }),
        },
        { type: "text", value: "，对照 " },
        { type: "chip", chip: chip({ id: "c3", kind: "file", label: "App.tsx", path: "src/App.tsx" }) },
      ],
    };
    expect(serializeDoc(doc)).toEqual({
      text: "看 [图1] 和 [图2]，对照 @src/App.tsx",
      images: [
        { type: "image", mimeType: "image/png", data: "aaa" },
        { type: "image", mimeType: "image/jpeg", data: "bbb" },
      ],
    });
  });

  it("does not duplicate a workspace image as both @path and wire bytes", () => {
    const doc: ComposerDoc = {
      nodes: [
        { type: "text", value: "看 " },
        {
          type: "chip",
          chip: chip({
            kind: "image",
            label: "logo.png",
            path: "assets/logo.png",
            image: { type: "image", mimeType: "image/png", data: "aaa" },
          }),
        },
      ],
    };
    expect(serializeDoc(doc)).toEqual({
      text: "看 @assets/logo.png",
      images: [],
    });
  });

  it("snapshotFromDoc mirrors serializeDoc", () => {
    const doc: ComposerDoc = {
      nodes: [
        { type: "text", value: "use " },
        { type: "chip", chip: chip({ kind: "skill", label: "oss-audit", name: "oss-audit" }) },
      ],
    };
    expect(snapshotFromDoc(doc).text).toBe("use /skill:oss-audit");
  });

  it("snapshotFromTextAndImages overwrites a text draft with image capsules", () => {
    const snapshot = snapshotFromTextAndImages("hello", [
      { type: "image", mimeType: "image/png", data: "aaa" },
    ]);
    expect(snapshot.text).toBe("hello[图1]");
    expect(snapshot.images).toEqual([{ type: "image", mimeType: "image/png", data: "aaa" }]);
    expect(snapshot.doc.nodes).toEqual([
      { type: "text", value: "hello" },
      {
        type: "chip",
        chip: expect.objectContaining({
          kind: "image",
          label: "图",
          image: { type: "image", mimeType: "image/png", data: "aaa" },
        }),
      },
    ]);
  });
});

describe("displayDocFromSerializedText", () => {
  it("rebuilds file, folder, skill, agent and clipboard-image capsules", () => {
    const parsed = displayDocFromSerializedText(
      '看 @src/App.tsx 和 @apps/renderer/src/ 以及 /skill:commit-msg @explore [图1]',
      [{ type: "image", mimeType: "image/png", data: "aaa" }],
    );
    expect(serializeDoc(parsed).text).toBe(
      "看 @src/App.tsx 和 @apps/renderer/src/ 以及 /skill:commit-msg @explore [图1]",
    );
    const chips = parsed.nodes.filter((node) => node.type === "chip").map((node) => node.type === "chip" ? node.chip : undefined);
    expect(chips).toEqual([
      expect.objectContaining({ kind: "file", label: "App.tsx", path: "src/App.tsx" }),
      expect.objectContaining({ kind: "dir", label: "src", path: "apps/renderer/src" }),
      expect.objectContaining({ kind: "skill", label: "commit-msg", name: "commit-msg" }),
      expect.objectContaining({ kind: "agent", label: "explore", name: "explore" }),
      expect.objectContaining({
        kind: "image",
        label: "图1",
        image: { type: "image", mimeType: "image/png", data: "aaa" },
      }),
    ]);
  });

  it("keeps emails as text and quotes paths that need them", () => {
    const parsed = displayDocFromSerializedText('mail user@example.com then @"docs/my notes.md"');
    expect(serializeDoc(parsed).text).toBe('mail user@example.com then @"docs/my notes.md"');
    expect(parsed.nodes).toEqual([
      { type: "text", value: "mail user@example.com then " },
      {
        type: "chip",
        chip: expect.objectContaining({ kind: "file", label: "my notes.md", path: "docs/my notes.md" }),
      },
    ]);
  });

  it("treats an image extension mention as an image capsule", () => {
    const parsed = displayDocFromSerializedText("看 @assets/logo.png");
    expect(parsed.nodes).toEqual([
      { type: "text", value: "看 " },
      {
        type: "chip",
        chip: expect.objectContaining({ kind: "image", label: "logo.png", path: "assets/logo.png" }),
      },
    ]);
  });

  it("prefers the original composer doc so labels and preview bytes survive send", () => {
    const doc: ComposerDoc = {
      nodes: [
        { type: "text", value: "看 " },
        {
          type: "chip",
          chip: chip({
            kind: "image",
            label: "图1",
            path: "assets/logo.png",
            image: { type: "image", mimeType: "image/png", data: "aaa" },
          }),
        },
      ],
    };
    const display = displayDocForUserMessage("看 @assets/logo.png", doc);
    expect(display.nodes).toEqual(doc.nodes);
  });

  it("copies a clipboard image chip as [图N] from its label", () => {
    expect(
      chipCopyToken(
        chip({
          kind: "image",
          label: "图2",
          image: { type: "image", mimeType: "image/png", data: "aaa" },
        }),
      ),
    ).toBe("[图2]");
  });

  it("round-trips standalone session:// URIs as session capsules and switches to inline excerpts when messages exist", () => {
    const id = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
    const parsed = displayDocFromSerializedText(`参考 session://${id} 继续`, undefined, true);
    expect(parsed.nodes).toEqual([
      { type: "text", value: "参考 " },
      {
        type: "chip",
        chip: expect.objectContaining({
          kind: "session",
          label: "会话 019344b4",
          sessionReference: { sessionId: id, nativeUrl: `session://${id}`, messages: [] },
          atom: { type: "mention", url: `session://${id}`, category: "chat", label: `session://${id}` },
        }),
      },
      { type: "text", value: " 继续" },
    ]);
    expect(serializeDoc(parsed).text).toBe(`参考 session://${id} 继续`);

    const withExcerpts = chip({
      kind: "session",
      label: "Design review",
      sessionReference: {
        sessionId: id,
        title: "Design review",
        messages: [{ role: "assistant", text: `Mention session://${id} inside excerpt` }],
      },
      atom: { type: "mention", url: `session://${id}`, category: "chat", label: "Design review" },
    });
    const serialized = serializeChip(withExcerpts);
    expect(serialized.startsWith("<session-reference ")).toBe(true);
    const snapshot = snapshotFromDoc({ nodes: [{ type: "chip", chip: withExcerpts }] });
    expect(snapshot.richText).toEqual([serialized]);
    const reloaded = displayDocFromSerializedText(serialized, undefined, false);
    expect(reloaded.nodes).toHaveLength(1);
    expect(reloaded.nodes[0]).toMatchObject({
      type: "chip",
      chip: {
        kind: "session",
        sessionReference: {
          sessionId: id,
          messages: [{ role: "assistant", text: `Mention session://${id} inside excerpt` }],
        },
      },
    });
  });

  it("keeps trailing punctuation outside session:// URIs and does not treat raw session:// as a framed paste reference", () => {
    const id = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
    expect(hasSerializedReference(`Docs: session://${id} and @src/App.tsx`)).toBe(false);

    const english = displayDocFromSerializedText(`See session://${id}.`, undefined, false);
    expect(english.nodes).toEqual([
      { type: "text", value: "See " },
      { type: "chip", chip: expect.objectContaining({ kind: "session", sessionReference: { sessionId: id, nativeUrl: `session://${id}`, messages: [] } }) },
      { type: "text", value: "." },
    ]);

    const chinese = snapshotFromText(`参考 session://${id}。`);
    expect(chinese.doc.nodes).toEqual([
      { type: "text", value: "参考 " },
      { type: "chip", chip: expect.objectContaining({ kind: "session", sessionReference: { sessionId: id, nativeUrl: `session://${id}`, messages: [] } }) },
      { type: "text", value: "。" },
    ]);

    expect(canUseNativeSessionReference({ sessionId: id, matches: [], messages: [] }, { nativeAvailable: true })).toBe(false);
    expect(canUseNativeSessionReference({ sessionId: id, messages: [] }, { nativeAvailable: true })).toBe(false);
    expect(canUseNativeSessionReference({ sessionId: id, nativeUrl: `session://${id}`, messages: [] }, { nativeAvailable: true })).toBe(true);
  });

  it("round-trips mixed native and excerpted session capsules through RichText and preserves Markdown/code/Chinese boundaries", () => {
    const firstId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
    const secondId = "019344b4-5c01-7450-a3c4-fc7a91c3d6fc";
    const mixed = snapshotFromDoc({
      nodes: [
        {
          type: "chip",
          chip: chip({
            kind: "session",
            label: "Session A",
            sessionReference: { sessionId: firstId, title: "Session A", messages: [] },
            atom: { type: "mention", url: `session://${firstId}`, category: "chat", label: "Session A" },
          }),
        },
        { type: "text", value: " " },
        {
          type: "chip",
          chip: chip({
            kind: "session",
            label: "Session B",
            sessionReference: {
              sessionId: secondId,
              title: "Session B",
              messages: [{ role: "user", text: "Keep this excerpt" }],
            },
          }),
        },
      ],
    });
    const rebuilt = richTextToComposerDoc(mixed.richText!, { zh: false });
    expect(rebuilt.nodes).toMatchObject([
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: firstId, messages: [] }, atom: { type: "mention", url: `session://${firstId}` } } },
      { type: "text", value: " " },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: secondId, messages: [{ role: "user", text: "Keep this excerpt" }] } } },
    ]);

    const chinesePause = displayDocFromSerializedText(`参考 session://${firstId}、继续`, undefined, true);
    expect(chinesePause.nodes).toEqual([
      { type: "text", value: "参考 " },
      { type: "chip", chip: expect.objectContaining({ kind: "session", sessionReference: { sessionId: firstId, nativeUrl: `session://${firstId}`, messages: [] } }) },
      { type: "text", value: "、继续" },
    ]);

    for (const literal of [
      `See [past chat](session://${firstId})`,
      `Run \`session://${firstId}\` in terminal`,
      "Check session://recent and @src/App.tsx",
    ]) {
      expect(displayDocFromSerializedText(literal, undefined, false).nodes.some(node => node.type === "chip" && node.chip.kind === "session")).toBe(false);
    }
  });
});

describe("trusted session text", () => {
  it("preserves the native selector and query, Studio excerpts, and exact surrounding prose on restore", () => {
    const prefix = "019344b4-5c0";
    const url = `session://${prefix}?detail=user:full,call:brief&turns=-4,-1:L2-L5,-2:raw`;
    const messages = [{ role: "user" as const, text: "Leave session://face, @team and [Img2] quoted." }];
    const frame = serializeSessionReference({ sessionId: "other-chat", messages });
    const before = "@team [Img2] 对照「", between = "」和 ", after = " @src/App.tsx /skill:review";
    const text = before + url + between + frame + after;
    const nodes = [
      { type: "text", value: before },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: prefix, nativeUrl: url }, atom: { url } } },
      { type: "text", value: between },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: "other-chat", messages } } },
      { type: "text", value: after },
    ];
    expect(parseSessionText(text, false)).toMatchObject(nodes);
    const snapshot = snapshotFromText(text);
    expect(snapshot.doc.nodes).toMatchObject(nodes);
    expect(snapshot.text).toBe(text);
    expect(snapshot.richText).toEqual([before, expect.objectContaining({ type: "mention", url }), between, frame, after]);
    const plain = `@team [Img2] ${url}`;
    expect(snapshotFromText(plain).doc.nodes[0]).toEqual({ type: "text", value: "@team [Img2] " });
    expect(snapshotFromText(plain).text).toBe(plain);
  });

  it("recognizes short ID prefixes and line ranges outside Markdown code and explicit links", () => {
    const url = "session://0193:L2-L9,-3:raw";
    const onward = "session://aBc:7..";
    const literal = [
      "Run ``read " + url + " `verbatim` ``",
      `[see [notes] ${url}]( ${url} "read" )`, `[past]: ${url}`,
      "````text", "```", `read ${url}`, "````", "~~~", url, "~~~",
    ].join("\n");
    const text = `${literal}\n见（${url}）、“${onward}”。`;
    const expected = [
      { type: "text", value: `${literal}\n见（` },
      { type: "chip", chip: { sessionReference: { sessionId: "0193", nativeUrl: url } } },
      { type: "text", value: "）、“" },
      { type: "chip", chip: { sessionReference: { sessionId: "aBc", nativeUrl: onward } } },
      { type: "text", value: "”。" },
    ];
    expect(parseSessionText(text, true)).toMatchObject(expected);
    expect(displayDocFromSerializedText(text, undefined, false).nodes).toMatchObject(expected);
    expect(serializeDoc({ nodes: parseSessionText(text, false) }).text).toBe(text);
  });

  it("restores real Studio frames but leaves framed Markdown examples literal in history and rich text", () => {
    const messages = [{ role: "assistant" as const, text: "An unbalanced ` inside a genuine excerpt." }];
    const frame = serializeSessionReference({ sessionId: "past", messages });
    const examples = "Inline: `" + frame + "`\n~~~md\n" + frame + "\n~~~\nActual: ";
    const text = examples + frame;
    const expected = [
      { type: "text", value: examples },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: "past", messages } } },
    ];
    expect(parseSessionText(text, false)).toMatchObject(expected);
    expect(richTextToComposerDoc([text], { zh: false }).nodes).toMatchObject(expected);
  });

  it("only accepts a complete standalone pasted URL, not a query followed by prose", () => {
    const id = "019344b4-5c01-7450-a3c4-fc7a91c3d6fb";
    const url = `session://${id}?turns=-1`;
    expect(parseSessionUri(url)).toBe(id);
    for (const note of ["（上一轮）", "。", "见上文", " (last turn)", "."]) {
      expect(parseSessionUri(url + note)).toBeUndefined();
      expect(parseSessionText(url + note, false)).toMatchObject([
        { type: "chip", chip: { sessionReference: { sessionId: id, nativeUrl: url } } },
        { type: "text", value: note },
      ]);
    }
  });

  it("does not reinterpret a session:// pathname as its authority's conversation", () => {
    const path = "session://019344b4/assets/log?turns=-2";
    const text = `Resource ${path} (or session:// for the index)`;
    expect(parseSessionText(text, false)).toEqual([{ type: "text", value: text }]);
    const atom = { type: "mention", url: path, label: "log", category: "file" } as const;
    expect(richTextToComposerDoc([atom]).nodes).toMatchObject([{ type: "chip", chip: { kind: "file", atom } }]);
  });

  it("keeps both model and session capsules when snapshotFromText restores a combined prompt", () => {
    const url = "session://019344b4-5c01-7450-a3c4-fc7a91c3d6fb?turns=-2";
    const text = `^anthropic/claude-sonnet compare ${url}`;
    const snapshot = snapshotFromText(text);
    expect(snapshot.doc.nodes).toMatchObject([
      { type: "chip", chip: { kind: "model", name: "anthropic/claude-sonnet" } },
      { type: "text", value: " compare " },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: "019344b4-5c01-7450-a3c4-fc7a91c3d6fb", nativeUrl: url }, atom: { type: "mention", url } } },
    ]);
    expect(snapshot.text).toBe(text);
  });

  it("resets unclosed Markdown links at blank lines so later paragraphs still parse session URLs", () => {
    const url = "session://019344b4";
    const text = `[unclosed](https://example.com/a\n\nCheck ${url} (notes).`;
    expect(parseSessionText(text, false)).toMatchObject([
      { type: "text", value: "[unclosed](https://example.com/a\n\nCheck " },
      { type: "chip", chip: { kind: "session", sessionReference: { sessionId: "019344b4", nativeUrl: url } } },
      { type: "text", value: " (notes)." },
    ]);
  });
});
