import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { RuntimeInstallationManifest } from "@omp-studio/studio-protocol";
import type { WorkspaceMovePaths } from "@omp-studio/studio-host";
import { desktopText } from "./desktop-language-shared.js";

export function supportsProjectMove(manifest: RuntimeInstallationManifest): boolean {
  const [major = NaN, minor = NaN, patch = NaN] = manifest.upstreamVersion.split(".").map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return false;
  if (major > 19 || (major === 19 && (minor > 4 || (minor === 4 && patch > 3)))) return true;
  const revision = /^studio\.(\d+)$/u.exec(manifest.patchsetVersion);
  // Public 19.4.3 builds start at studio.1 after development-build renumbering.
  return major === 19 && minor === 4 && patch === 3 && Number(revision?.[1]) >= 1;
}

/** The transaction must finish its native rollback even if the caller closes its view. */
export function runProjectMoveRuntime(executable: string, workingDirectory: string, paths: WorkspaceMovePaths, args: readonly string[] = []): Promise<void> {
  const requestId = randomUUID();
  return new Promise((resolve, reject) => {
    const child = execFile(executable, [...args, "__omp_worker_project_move"], {
      cwd: workingDirectory,
      shell: false,
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 128 * 1024,
      timeout: 120_000,
    }, (error, stdout) => {
      if (error) {
        reject(new Error(desktopText("项目迁移进程意外退出", "The project move process exited unexpectedly")));
        return;
      }
      try {
        const reply = JSON.parse(stdout) as { schemaVersion: number; requestId: string; ok: boolean; message?: string };
        if (reply.schemaVersion !== 1 || reply.requestId !== requestId) throw new Error("Invalid project move envelope");
        if (reply.ok) resolve();
        else reject(new Error(desktopText(
          "OMP 未能迁移项目。请检查是否有其他 OMP 会话占用该项目。",
          "OMP could not move the project. Check whether another OMP session has the project open.",
        ) + (reply.message ? " " + reply.message : "")));
      } catch (cause) { reject(cause); }
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify({ schemaVersion: 1, requestId, ...paths }));
  });
}
