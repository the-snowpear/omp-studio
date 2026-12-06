import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { StudioHostError } from "./command-arbiter.js";
import { hostText } from "./locale.js";
import { relativeWorkspacePath } from "./workspace-path.js";
import type { WorkspaceMovePaths, WorkspaceRegistry } from "./workspace-registry.js";

export function createWorkspaceMoveService(options: {
  registry: WorkspaceRegistry;
  coordinate: Parameters<WorkspaceRegistry["move"]>[3];
  device?: (path: string) => Promise<number>;
}) {
  const device = options.device ?? (async (path: string) => (await stat(path)).dev);
  const conflict = () => new StudioHostError("INVALID_ARGUMENT", hostText("项目记录不存在或与目标位置冲突", "The project record is missing or conflicts with the destination"));
  return (workspaceId: string, destination: string) => options.registry.move(workspaceId, destination, async stored => {
    if (typeof destination !== "string" || !isAbsolute(destination) || parse(destination).root === destination ||
        /[\u0000-\u001f]/u.test(destination) || /(?:^|[\\/])\.{1,2}(?=[\\/]|$)/u.test(destination) ||
        (process.platform === "win32" && (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/.?])/iu.test(destination) ||
          destination.slice(parse(destination).root.length).split(/[\\/]/u).some(segment =>
            /[<>:"|?*]|[ .]$/u.test(segment) || /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(segment))))) {
      throw new StudioHostError("INVALID_ARGUMENT", hostText("请输入有效的目标文件夹绝对路径", "Enter a valid absolute destination folder path"));
    }
    const metadata = await lstat(stored.canonicalPath).catch(() => undefined);
    if (!metadata?.isDirectory() || metadata.isSymbolicLink()) {
      throw new StudioHostError("CAPABILITY_UNAVAILABLE", hostText("项目文件夹不可用", "The project folder is unavailable"));
    }
    const [source, parent] = await Promise.all([
      realpath(stored.canonicalPath),
      realpath(dirname(destination)).catch(() => undefined),
    ]);
    if (!parent || !(await stat(parent)).isDirectory()) {
      throw new StudioHostError("INVALID_ARGUMENT", hostText("目标文件夹的上级目录必须已存在", "The destination’s parent folder must exist"));
    }
    const target = join(parent, basename(destination));
    if (relativeWorkspacePath(source, target) !== undefined) {
      throw new StudioHostError("INVALID_ARGUMENT", hostText("目标不能是项目文件夹本身或其子目录", "The destination cannot be the project folder or one of its subfolders"));
    }
    const registryDirectory = await realpath(dirname(options.registry.path));
    if (relativeWorkspacePath(source, registryDirectory) !== undefined) {
      throw new StudioHostError("COMMAND_BLOCKED", hostText("不能移动包含 Studio 配置目录的项目", "The project contains the Studio profile and cannot be moved"));
    }
    const existing = await lstat(target).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return undefined;
    });
    if (existing) throw new StudioHostError("INVALID_ARGUMENT", hostText("目标位置已存在", "The destination already exists"));
    if (await device(source) !== await device(parent)) {
      throw new StudioHostError("COMMAND_BLOCKED", hostText("项目和目标文件夹必须位于同一文件系统", "The project and destination must be on the same filesystem"));
    }
    return { source, destination: target } satisfies WorkspaceMovePaths;
  }, options.coordinate, conflict);
}
