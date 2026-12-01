import { randomUUID } from "node:crypto";
import type { CanvasProject, MediaJob, MediaRequest, RequestId } from "@omp-studio/studio-protocol";
import { mediaInputArtifacts } from "@omp-studio/studio-protocol";
import { StudioHostError } from "@omp-studio/studio-host";
import type { DesktopRuntimeSession } from "./host-composition.js";
import type { RuntimeMediaFiles } from "./runtime-media-files.js";
import { desktopText } from "./desktop-language-shared.js";

/** Used only by the Host-owned canvas reservation. Identity survives lost receipts. */
export async function startCanvasMedia(
  session: DesktopRuntimeSession,
  files: RuntimeMediaFiles,
  project: CanvasProject,
  submissionId: string,
  request: MediaRequest,
): Promise<MediaJob> {
  const snapshot = session.controller.publication()?.snapshot;
  const hello = session.hello();
  const directory = session.mediaDirectory?.();
  if (!snapshot || snapshot.sessionId !== project.sessionId || !directory || !hello)
    throw new Error(desktopText("画布会话正在重连", "The canvas session is reconnecting"));
  if (!session.capabilityManifest()?.capabilities.some(entry => entry.id === "media.startOnce" && entry.grade !== "unavailable"))
    throw new StudioHostError("CAPABILITY_UNAVAILABLE", desktopText("请更新 Runtime 后使用画布生成", "Update the Runtime before generating in Canvas"));
  const grants: Array<{ artifactId: string; transferId: string }> = [];
  // Read before staging: recovery remains possible after the original input was removed.
  const listed = await session.controller.invoke({ type: "studio.request", requestId: randomUUID() as RequestId,
    runtimeEpoch: snapshot.runtimeEpoch, operation: { kind: "media.list", sessionId: project.sessionId! } });
  if (listed.status !== "completed") throw new Error(desktopText("暂时无法读取媒体任务", "Unable to read media tasks right now"));
  const previous = (listed.result as { jobs: MediaJob[] }).jobs.find(job => job.id === submissionId);
  if (previous) return previous;
  try {
    let remaining = 64 * 1024 * 1024;
    for (const artifactId of mediaInputArtifacts(request)) {
      const staged = await files.stage(directory, artifactId, remaining, project.sessionId);
      grants.push({ artifactId, transferId: staged.transferId });
      remaining -= staged.bytes;
    }
  } catch {
    await files.releaseInputs(directory, grants);
    throw new StudioHostError("INVALID_ARGUMENT", desktopText("无法读取生成素材，请检查产物库中的文件", "Unable to read generation inputs; check the files in the artifact library"));
  }
  const receipt = await session.controller.invoke({ type: "studio.request", requestId: randomUUID() as RequestId,
    runtimeEpoch: snapshot.runtimeEpoch, operation: { kind: "media.startOnce", sessionId: project.sessionId!, submissionId, request, inputTransfers: grants } });
  // On an unknown outcome the Worker may still be reading its single-use inputs.
  if (receipt.status === "completed") return (receipt.result as { job: MediaJob }).job;
  if (receipt.status === "outcome_unknown") throw new Error(desktopText("正在确认生成任务是否已接受", "Checking whether the generation was accepted"));
  await files.releaseInputs(directory, grants);
  const code = receipt.error?.code;
  if (code === "INVALID_ARGUMENT" || code === "COMMAND_BLOCKED" || code === "CAPABILITY_UNAVAILABLE")
    throw new StudioHostError(code, receipt.error?.message ?? desktopText("生成请求未被接受", "The generation request was not accepted"));
  throw new Error(receipt.error?.message ?? desktopText("正在恢复生成任务", "Recovering the generation task"));
}
