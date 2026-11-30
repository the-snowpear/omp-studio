import { useEffect, useMemo, useState } from "react";
import type { CommandInput, CommandName, CommandResult, StudioClient } from "@omp-studio/client-contract";
import type { CanvasDocument, CanvasProject } from "@omp-studio/studio-protocol";
import { waitReceipt } from "../hostError";
import { previewCanvases } from "../preview/canvasPreview";

export interface CanvasRepository {
  list(): Promise<CanvasProject[]>;
  read(id: string): Promise<{ project: CanvasProject; document: CanvasDocument }>;
  create(name: string, seeds?: string[]): Promise<CanvasProject>;
  rename(id: string, name: string): Promise<CanvasProject>;
  delete(id: string, assets: boolean): Promise<void>;
  save(
    id: string,
    doc: CanvasDocument,
    revision: number,
  ): Promise<{ project: CanvasProject; revision: number }>;
}

export async function invoke<K extends CommandName>(
  client: StudioClient,
  name: K,
  input: CommandInput<K>,
): Promise<CommandResult<K>> {
  const { requestId } = await client.command(name, input);
  return waitReceipt<CommandResult<K>>(client, requestId, 180000);
}

export function useCanvasProjects(client: StudioClient, preview: boolean) {
  const repository = useMemo<CanvasRepository>(
    () =>
      preview
        ? previewCanvases
        : {
            list: async () => (await client.query("canvas.projects.list", {})).projects,
            read: (projectId) => client.query("canvas.project.read", { projectId }),
            create: async (name, seeds) =>
              (
                await invoke(client, "canvas.project.create", {
                  name,
                  ...(seeds ? { seedArtifactIds: seeds } : {}),
                })
              ).project,
            rename: async (projectId, name) =>
              (await invoke(client, "canvas.project.rename", { projectId, name })).project,
            delete: async (projectId, deleteArtifacts) => {
              await invoke(client, "canvas.project.delete", { projectId, deleteArtifacts });
            },
            save: (projectId, document, baseRevision) =>
              invoke(client, "canvas.project.save", { projectId, document, baseRevision }),
          },
    [client, preview],
  );
  const [projects, setProjects] = useState<CanvasProject[]>();
  const [unavailable, setUnavailable] = useState<unknown>();
  useEffect(() => {
    let current = true;
    repository.list().then(
      (p) => {
        if (current) setProjects(p);
      },
      (e) => {
        if (current) setUnavailable(e);
      },
    );
    return () => {
      current = false;
    };
  }, [repository]);
  const update = (project: CanvasProject) =>
    setProjects((rows) =>
      [project, ...(rows ?? []).filter((r) => r.projectId !== project.projectId)].sort((a, b) =>
        b.updatedAt.localeCompare(a.updatedAt),
      ),
    );
  const forget = (id: string) => setProjects((rows) => rows?.filter((p) => p.projectId !== id));
  return { projects, repository, unavailable, update, forget };
}
