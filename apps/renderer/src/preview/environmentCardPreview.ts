import type { GitRepositoryReadModel, WorkspaceId } from "@omp-studio/client-contract";
import type { EnvironmentCardInput } from "../environment/environmentCardModel";
import { PREVIEW_GIT } from "./fixtures";

const repository: GitRepositoryReadModel = {
  ...PREVIEW_GIT,
  workspaceId: "preview-environment" as WorkspaceId,
  upstream: "origin/main",
  insertions: 42,
  deletions: 7,
};

export function previewEnvironmentCard(project?: { readonly name: string; readonly root?: string }): EnvironmentCardInput {
  return {
    target: { name: "build-box", remote: false },
    runtimeStatus: "connected",
    version: "v0.82.1",
    ...(project === undefined ? {} : { project }),
    repository: { repository, loading: false },
  };
}
