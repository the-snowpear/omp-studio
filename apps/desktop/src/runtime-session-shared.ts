/** Runtime launch boundary, connection identity and diagnostics shared by coordinator and worker. */
import { lstat } from "node:fs/promises";
import { resolve } from "node:path";
import { redactText, type HostRuntimeHelloView, type HostRuntimeUnavailable } from "@omp-studio/host-client-api";
import { StudioBridgeHandshakeError, StudioHostError, ensurePrivateSocketDirectory } from "@omp-studio/studio-host";
import { desktopSocketTmpRoot } from "./platform/desktop-paths.js";
import { CHAT_SYSTEM_PROMPT_MAX_BYTES, type ChatSystemPromptConfig, type OperatorCommandManifest, type SessionBinding, type StudioHelloResponse } from "@omp-studio/studio-protocol";
import type { RuntimeUnavailableCode } from "@omp-studio/client-contract";
import { desktopText } from "./desktop-language-shared.js";
import type { DesktopRuntimeSession } from "./host-composition.js";
import type { RuntimeSessionLaunchOptions } from "./runtime-session-types.js";

/** A view selected the wrong project; the resident Runtime itself is still usable. */
export class SessionWorkspaceConflictError extends Error {
  readonly code = "INVALID_ARGUMENT";

  constructor(projectName: string) {
    super(desktopText(
      `此会话正在项目“${projectName}”中运行。请从侧栏的该项目重新打开会话，无需重装 Runtime。`,
      `This session is running in project “${projectName}”. Reopen it from that project in the sidebar; reinstalling Runtime is not needed.`,
    ));
    this.name = "SessionWorkspaceConflictError";
  }
}

/** Validate at the launch boundary; values are forwarded as separate argv elements, never shell text. */
export function checkRuntimeSessionLaunchOptions(input: RuntimeSessionLaunchOptions): void {
  if (input.preset !== undefined && (typeof input.preset !== "string" || input.preset.length > 128 || !/^[a-zA-Z][\w-]*$/u.test(input.preset)))
    throw new Error(desktopText("预设名必须以字母开头，且仅含字母、数字、下划线或连字符", "Preset names must start with a letter and contain only letters, numbers, underscores or hyphens"));
  if (input.sessionId !== undefined && (typeof input.sessionId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(input.sessionId)))
    throw new Error(desktopText("会话 ID 必须是小写 UUID", "Session ID must be a lowercase UUID"));
}

export function boundSessionSnapshot(session: DesktopRuntimeSession | undefined) {
  const hello = session?.hello();
  const snapshot = session?.controller.publication()?.snapshot;
  return hello && snapshot && hello.runtimeId === snapshot.runtimeId && hello.runtimeEpoch === snapshot.runtimeEpoch
    ? snapshot : undefined;
}

/** The launch boundary owns the private custom-prompt file and its byte limit. */
export function normalizeChatSystemPrompt(input: ChatSystemPromptConfig | undefined): ChatSystemPromptConfig {
  if (input === undefined) return { mode: "default" };
  if (input?.mode === "default" || input?.mode === "none") return { mode: input.mode };
  if (input?.mode === "custom" && typeof input.text === "string") {
    const text = input.text.trim();
    if (text && Buffer.byteLength(text, "utf8") <= CHAT_SYSTEM_PROMPT_MAX_BYTES) return { mode: "custom", text };
  }
  throw new StudioHostError("INVALID_ARGUMENT", desktopText(
    "请选择默认、空或自定义系统提示词。自定义文本须非空且不超过 32 KiB。",
    "Choose a default, empty, or custom system prompt. Custom text must be non-empty and at most 32 KiB.",
  ));
}

export function helloView(hello: StudioHelloResponse, classification: SessionBinding["classification"]): HostRuntimeHelloView {
  return {
    runtimeId: hello.runtimeInstanceId,
    runtimeEpoch: Number(hello.runtimeEpoch),
    classification,
    backend: "studio-host",
    runtimeVersion: hello.runtimeVersion,
    upstreamVersion: hello.upstreamVersion,
    upstreamCommit: hello.upstreamCommit,
  };
}

/** True only for a real, non-symlink directory. Never treats process.cwd() as a fallback. */
export async function isUsableWorkspaceDirectory(cwd: string): Promise<boolean> {
  if (cwd.length === 0) {
    return false;
  }
  try {
    const metadata = await lstat(cwd);
    return metadata.isDirectory() && !metadata.isSymbolicLink();
  } catch {
    return false;
  }
}

/** Fail closed: a command manifest whose hash or upstream commit disagrees with hello is dropped. */
export function selectVerifiedCommandManifest(
  hello: Pick<StudioHelloResponse, "commandManifestHash" | "upstreamCommit">,
  manifest: OperatorCommandManifest,
): OperatorCommandManifest | undefined {
  if (manifest.hash !== hello.commandManifestHash) {
    return undefined;
  }
  if (manifest.upstreamCommit !== hello.upstreamCommit) {
    return undefined;
  }
  return manifest;
}

/**
 * POSIX Bridge and live-audio sockets live in a short profile-scoped directory
 * (sun_path limit). Desktop live audio derives the same directory to check the
 * endpoint a Runtime advertises.
 */
export async function runtimeSocketDirectory(profileDirectory: string): Promise<string> {
  return ensurePrivateSocketDirectory(`profile:${resolve(profileDirectory)}`, { tmpRoot: await desktopSocketTmpRoot() });
}

export function errorDetail(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

export function unavailableFacts(code: RuntimeUnavailableCode, reason: string): HostRuntimeUnavailable {
  return { code, reason: redactText(reason) };
}

export function classifyLaunchFailure(error: unknown): HostRuntimeUnavailable {
  if (error instanceof StudioBridgeHandshakeError && error.code === "HANDSHAKE_TIMEOUT") {
    return unavailableFacts("handshake-timeout", error.message);
  }
  const message = errorDetail(error);
  if (/exited before ready/iu.test(message)) {
    return unavailableFacts("exited-before-ready", message);
  }
  const code =
    error !== null && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
  if (code === "ENOENT" || /spawn .*ENOENT/iu.test(message)) {
    return unavailableFacts("spawn-failed", message);
  }
  return unavailableFacts("launch-failed", message);
}

/** Cancellation of an awaited read or handshake. The owning launch still joins process cleanup. */
export async function waitForStartup<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, cancelled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}
