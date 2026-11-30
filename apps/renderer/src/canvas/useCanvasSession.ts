import { useEffect, useState } from "react";
import type {
  CanvasProject,
  MediaDetail,
  MediaJob,
  MediaModelChoice,
  MediaRequest,
} from "@omp-studio/studio-protocol";
import type { SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { invoke } from "./useCanvasProjects";
import { previewMediaSession } from "../preview/canvasMediaPreview";

export interface CanvasMedia {
  sessionId: string;
  models(): Promise<MediaModelChoice[]>;
  list(): Promise<MediaJob[]>;
  read(id: string): Promise<MediaDetail>;
  start(request: MediaRequest): Promise<MediaJob>;
  resume(id: string): Promise<MediaJob>;
  cancel(id: string): Promise<MediaJob>;
  close(id: string): Promise<void>;
}
async function connect(root: StudioClient, project: CanvasProject) {
  if (!root.openContext || root.supportsContexts === false)
    throw new Error("Canvas session contexts are unavailable");
  // Re-read the binding after a quick close/reopen: a previous view may have just created it.
  const {
    project: { sessionId: bound },
  } = await root.query("canvas.project.read", { projectId: project.projectId });
  const client = await root.openContext({
    workspaceId: project.workspaceId as WorkspaceId,
    ...(bound ? { sessionId: bound as SessionId } : {}),
  });
  try {
    const boot = await client.bootstrap();
    let sessionId = boot.snapshot?.sessionId;
    if (!sessionId && bound) {
      try {
        await invoke(client, "runtime.ensure", {});
        sessionId = (await client.query("session.state", {})).sessionId;
      } catch {
        /* An empty session may have no resumable file after shutdown. */
      }
    }
    if (!sessionId) sessionId = (await invoke(client, "session.create", {})).sessionId;
    if (sessionId !== bound)
      await invoke(root, "canvas.project.bindSession", { projectId: project.projectId, sessionId });
    const scope = { sessionId };
    const pending = new Set<Promise<unknown>>();
    function track<T>(operation: Promise<T>): Promise<T> {
      pending.add(operation);
      return operation.finally(() => pending.delete(operation));
    }
    const api: CanvasMedia = {
      sessionId,
      async models() {
        const models: MediaModelChoice[] = [];
        let cursor: string | undefined;
        do {
          const page = (await invoke(client, "media.models", { ...scope, ...(cursor ? { cursor } : {}) }))
            .result;
          models.push(...page.models);
          cursor = page.nextCursor;
        } while (cursor);
        return models;
      },
      list: async () => (await invoke(client, "media.list", scope)).result.jobs,
      read: async (id) => (await invoke(client, "media.read", { ...scope, id })).result,
      start: async (request) => (await track(invoke(client, "media.start", { ...scope, request }))).result.job,
      resume: async (id) => (await track(invoke(client, "media.resume", { ...scope, id }))).result.job,
      cancel: async (id) => (await track(invoke(client, "media.cancel", { ...scope, id }))).result.job,
      close: async (id) => {
        await invoke(client, "media.close", { ...scope, id });
      },
    };
    return {
      api,
      async disconnect() {
        await Promise.allSettled(pending);
        await client.close();
      },
    };
  } catch (e) {
    await client.close();
    throw e;
  }
}
type Opening = { users: number; ready: ReturnType<typeof connect> };
const contexts = new WeakMap<StudioClient, Map<string, Opening>>();
export function useCanvasSession(
  root: StudioClient,
  project: CanvasProject,
  preview: boolean,
  available: boolean,
) {
  const { resolvedLanguage } = useI18n();
  const previewZh = preview && resolvedLanguage === "zh";
  const [media, setMedia] = useState<CanvasMedia>();
  const [error, setError] = useState<unknown>();
  useEffect(() => {
    setMedia(undefined);
    setError(undefined);
    if (preview) {
      setMedia(previewMediaSession(project.projectId, previewZh));
      return;
    }
    let current = true;
    const entries = contexts.get(root) ?? new Map<string, Opening>();
    contexts.set(root, entries);
    const id = project.projectId,
      lease = entries.get(id) ?? { users: 0, ready: connect(root, project) };
    entries.set(id, lease);
    lease.users++;
    lease.ready.then(
      ({ api }) => {
        if (current) setMedia(api);
      },
      (e) => {
        if (current) setError(e);
      },
    );
    return () => {
      current = false;
      lease.users--;
      void lease.ready.then(
        async ({ disconnect }) => {
          if (!lease.users && entries.get(id) === lease) {
            entries.delete(id);
            await disconnect();
          }
        },
        () => {
          if (!lease.users && entries.get(id) === lease) entries.delete(id);
        },
      );
    };
  }, [root, project.projectId, preview, previewZh, available]);
  return { media, error };
}

export function useMediaModels(media: CanvasMedia | undefined, problem: (e: unknown) => void) {
  const [models, setModels] = useState<MediaModelChoice[]>([]);
  useEffect(() => {
    let current = true;
    setModels([]);
    media?.models().then(
      (rows) => {
        if (current) setModels(rows);
      },
      (e) => {
        if (current) problem(e);
      },
    );
    return () => {
      current = false;
    };
  }, [media, problem]);
  return models;
}
