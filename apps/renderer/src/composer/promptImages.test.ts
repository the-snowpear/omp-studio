import { expect, it, vi } from "vitest";
import type { QueryInput, StudioClient } from "@omp-studio/client-contract";
import { promptImagePlan, submitPromptWithImages } from "./promptImages";
import { promptInputFromSnapshot } from "./richTextAdapter";
import { snapshotFromDoc } from "./serialize";

const image = { type: "image", mimeType: "image/png", data: "AQID".repeat(300 * 1024) } as const;

it("keeps archives, code files and disk-backed image previews out of the image upload", async () => {
  const snapshot = snapshotFromDoc({ nodes: ["logs.zip", "src/app.ts", "screen.png"].map((path, i) => ({
    type: "chip", chip: { id: String(i), label: path, path, ...(i === 2 ? { kind: "image", image } : { kind: "file" }) },
  })) });
  const input = promptInputFromSnapshot(snapshot);
  const query = vi.fn();
  const sent = await submitPromptWithImages({ query } as unknown as StudioClient, input, () => "s", true, async value => value);
  expect(sent.images).toBeUndefined();
  expect(sent.text).toBe("@logs.zip@src/app.ts@screen.png");
  expect(query).not.toHaveBeenCalled();
});

it("stops a multi-chunk upload on session change and releases staged bytes without submitting", async () => {
  const chunks: QueryInput<"composer.image.stage">[] = [];
  const send = vi.fn();
  let session = "a";
  const query = async (name: string, input: QueryInput<"composer.image.stage">) => {
    if (name === "capabilities.get") return { capabilities: [{ id: "composer.image.stage", grade: "stable" }] };
    chunks.push(input);
    session = "b";
    return { staged: false };
  };
  await expect(submitPromptWithImages({ query } as unknown as StudioClient, { text: "[图1]", images: [image] },
    () => session, false, send)).rejects.toThrow("session changed");
  expect(chunks).toHaveLength(2);
  expect(chunks[0]).toMatchObject({ sessionId: "a", offset: 0, final: false });
  expect(chunks[1]).toMatchObject({ sessionId: "a", uploadId: chunks[0]!.uploadId, abort: true });
  expect(send).not.toHaveBeenCalled();
});

it("counts decoded bytes across images and reports the current size and limit before submission", () => {
  const oneMiB = { ...image, data: "AQID".repeat(349525) + "AQ==" };
  expect(promptImagePlan({ text: "", images: Array(64).fill(oneMiB) }, true, false)).toEqual({ stage: true });
  expect(promptImagePlan({ text: "", images: Array(65).fill(oneMiB) }, true, false).warning).toMatch(/65 MiB.*64 MiB.*Remove/);
});
