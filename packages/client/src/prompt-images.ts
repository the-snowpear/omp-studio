import type { CommandInput, PromptTextInput, StudioClient } from "@omp-studio/client-contract";
import { DEFAULT_MAX_CONTROL_FRAME_BYTES, type StagedPromptImage } from "@omp-studio/studio-protocol";
import { createBrowserClockAndIds } from "./clock.js";
const createDraftId = createBrowserClockAndIds().newRequestId;
const CHUNK_CHARACTERS = Math.floor(512 * 1024 / 3) * 4;

const MIB = 1024 * 1024;
const MAX_IMAGE_BYTES = 64 * MIB;
const MAX_IMAGES = 128;
// Leave room for the Bridge header, operation, request IDs and session identity.
const INLINE_BUDGET = DEFAULT_MAX_CONTROL_FRAME_BYTES - 4096;

function size(bytes: number): string {
  return bytes < MIB ? `${Math.ceil(bytes / 1024)} KiB` : `${Math.ceil(bytes * 100 / MIB) / 100} MiB`;
}

/** Measure Base64 strings without serializing another copy of the image data. */
export function promptImagePlan(input: PromptTextInput, supportsStaging: boolean, zh: boolean) {
  const { text, richText, images } = input;
  if (!images?.length) return { stage: false };
  let bytes = 0, encoded = 0;
  for (const image of images) {
    const { data } = image;
    encoded += data.length;
    bytes += data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  }
  if (bytes > MAX_IMAGE_BYTES || images.length > MAX_IMAGES) {
    return { stage: false, warning: zh
      ? `已附加 ${images.length} 张图片，共 ${size(bytes)}。每条消息最多 ${MAX_IMAGES} 张、合计 ${size(MAX_IMAGE_BYTES)}。请移除部分图片或分开发送。`
      : `${images.length} images total ${size(bytes)}. The limit is ${MAX_IMAGES} images and ${size(MAX_IMAGE_BYTES)} per message. Remove some images or send them separately.` };
  }
  const metadata = JSON.stringify({ text, richText, images: images.map(({ type, mimeType }) => ({ type, mimeType, data: "" })) });
  const overhead = new TextEncoder().encode(metadata).byteLength;
  if (encoded + overhead <= INLINE_BUDGET) return { stage: false };
  if (!supportsStaging) {
    return { stage: false, warning: zh
      ? `消息编码后为 ${size(encoded + overhead)}，当前 Runtime 的单帧上限为 1 MiB（含请求头）。请升级 Runtime 或分开发送图片。`
      : `Encoded message size: ${size(encoded + overhead)}. This Runtime allows 1 MiB per frame including headers. Upgrade the Runtime or send images separately.` };
  }
  if (overhead + images.length * 64 > INLINE_BUDGET) {
    return { stage: false, warning: zh
      ? `文字与引用占用 ${size(overhead)}，单帧上限为 1 MiB（含请求头）。请缩短正文或将长文本作为附件发送。`
      : `Text and references use ${size(overhead)}. The frame limit is 1 MiB including headers. Shorten the message or attach long text as a file.` };
  }
  return { stage: true };
}

export async function submitPromptWithImages<T>(
  client: StudioClient,
  input: PromptTextInput,
  currentSession: () => string | undefined,
  zh: boolean,
  send: (input: CommandInput<"core.prompt">) => Promise<T>,
  destination: "host" | "runtime" | "btw" = "runtime",
): Promise<T> {
  const plan = promptImagePlan(input, true, zh);
  if (plan.warning) throw new Error(plan.warning);
  if (!plan.stage || !input.images) return send(input);
  const sessionId = currentSession();
  if (!sessionId) throw new Error(zh ? "请等待会话就绪后再发送图片。" : "Wait for the session to connect before sending images.");
  const manifest = destination !== "host" ? await client.query("capabilities.get", {}) : undefined;
  // v1 supports ordinary prompts only. Older BTW handlers would mistake an upload id for image bytes.
  if (manifest && !manifest.capabilities.some(row => row.id === "composer.image.stage" && row.grade !== "unavailable" &&
      (destination !== "btw" || row.version >= 2))) {
    throw new Error(promptImagePlan(input, false, zh).warning);
  }
  const checkSession = () => {
    if (currentSession() !== sessionId) throw new Error(zh ? "会话已切换，图片发送已取消。" : "The session changed. Image upload cancelled.");
  };
  const stage = (chunk: Omit<import("@omp-studio/client-contract").QueryInput<"composer.image.stage">, "sessionId">) =>
    destination === "host" ? client.query("conversation.image.stage", chunk) : client.query("composer.image.stage", { sessionId, ...chunk });
  const images: StagedPromptImage[] = [];
  try {
    for (const { data, mimeType } of input.images) {
      const uploadId = createDraftId();
      images.push({ type: "stagedImage", mimeType, uploadId });
      for (let offset = 0; offset < data.length; offset += CHUNK_CHARACTERS) {
        checkSession();
        const end = Math.min(offset + CHUNK_CHARACTERS, data.length);
        await stage({ uploadId, offset, data: data.slice(offset, end), final: end === data.length });
      }
    }
    checkSession();
    return await send({ ...input, images });
  } catch (error) {
    await Promise.allSettled(images.map(({ uploadId }) =>
      stage({ uploadId, offset: 0, data: "", final: false, abort: true })));
    throw error;
  }
}
