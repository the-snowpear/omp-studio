import { useEffect, useState, useSyncExternalStore } from "react";
import type { GitDiffReadModel } from "@omp-studio/client-contract";
import { readGitPatch } from "../git/patchReads";
import { repositoryPathForWorkspaceFile } from "../git/workspacePaths";
import { previewDiskDiff } from "../preview/filesPreview";
import type { FileDocument } from "./fileDocuments";

type Review = { kind: "loading" | "unavailable" } | { kind: "ready"; diff: GitDiffReadModel } | { kind: "failed"; cause: unknown };

export function useFileReview(session: FileDocument, active: boolean, reload: number, zh: boolean): Review {
  const { file, external, blocked, bound } = session.getSnapshot();
  const diskVersion = external?.version ?? file.version;
  const [review, setReview] = useState<Review>({ kind: "loading" });
  const generation = useSyncExternalStore(session.onGitChange, session.gitRevision);
  const locale = session.preview && zh;
  useEffect(() => {
    if (!active || !session.preview && !bound && !blocked) return;
    if (file.source === "system" || blocked) { setReview({ kind: "unavailable" }); return; }
    if (session.preview) { setReview(previewDiskDiff(file, locale)); return; }
    let current = true;
    setReview({ kind: "loading" });
    const load = async (): Promise<Review> => {
      const client = await session.client();
      const workspaceId = file.workspaceId;
      const repository = await client.query("git.repository.summary", { workspaceId });
      if (!current || !repository.isRepository) {
        return repository.unavailableReason ? { kind: "failed", cause: new Error(repository.unavailableReason) } : { kind: "unavailable" };
      }
      const path = repositoryPathForWorkspaceFile(file.path, repository.workspacePrefix);
      const version = JSON.stringify([generation, diskVersion, reload]);
      return { kind: "ready", diff: await readGitPatch(client, workspaceId, path, "working", version) };
    };
    void load().then(value => { if (current) setReview(value); }, cause => { if (current) setReview({ kind: "failed", cause }); });
    return () => { current = false; };
  }, [session, file.workspaceId, file.path, diskVersion, file.source, blocked, bound, generation, active, reload, locale]);
  return review;
}
