import { useEffect, useState } from "react";
import type {
  CanvasProject,
  CanvasRunBinding,
  CanvasRunState,
  MediaDetail,
  MediaJob,
  MediaModelChoice,
  MediaRequest,
} from "@omp-studio/studio-protocol";
import type { ClientBootstrap, SessionId, StudioClient, WorkspaceId } from "@omp-studio/client-contract";
import { useI18n } from "../i18n";
import { invoke } from "./commands";
import { previewMediaSession } from "../preview/canvasMediaPreview";
import { prepareCanvasRequest } from "./mediaInputs";
import { readWorkbench } from "../workbenchRead";

export interface CanvasMedia {
  sessionId: string;
  models(): Promise<MediaModelChoice[]>;
  list(): Promise<MediaJob[]>;
  read(id: string): Promise<MediaDetail>;
  runs(): Promise<CanvasRunBinding[]>;
  start(request: MediaRequest, zh: boolean, owner: { nodeId: string; baseRevision: number }): Promise<CanvasRunState>;
  resume(id: string): Promise<MediaJob>;
  cancel(id: string): Promise<MediaJob>;
  close(id: string): Promise<void>;
}

class CanvasSessionError extends Error {
  constructor(readonly key: "canvas.contextsUnavailable" | "canvas.sessionUnavailable") {
    super(key);
  }
}

async function readModels(client: StudioClient, sessionId: string, manifest?: ClientBootstrap["capabilityManifest"]) {
  const models: MediaModelChoice[] = [];
  let cursor: string | undefined;
  do {
    const page = await readWorkbench(client, "media.models", { sessionId, ...(cursor ? { cursor } : {}) }, manifest);
    models.push(...page.models);
    cursor = page.nextCursor;
  } while (cursor);
  return models;
}

async function connect(root: StudioClient, project: CanvasProject) {
  if (!root.openContext || root.supportsContexts === false)
    throw new CanvasSessionError("canvas.contextsUnavailable");
  // Host owns first-open arbitration and holds deletion until startup and the
  // durable binding finish. This context only attaches to the ready resident.
  const { project: ready, sessionId } = await invoke(root, "canvas.project.ensureSession", { projectId: project.projectId });
  const client = await root.openContext({
    workspaceId: ready.workspaceId as WorkspaceId,
    sessionId: sessionId as SessionId,
  });
  try {
    const boot = await client.bootstrap();
    if (boot.snapshot?.sessionId !== sessionId) throw new CanvasSessionError("canvas.sessionUnavailable");
    const scope = { sessionId };
    const pending = new Set<Promise<unknown>>();
    let modelLoad: Promise<MediaModelChoice[]> | undefined;
    function track<T>(operation: Promise<T>): Promise<T> {
      pending.add(operation);
      return operation.finally(() => pending.delete(operation));
    }
    const api: CanvasMedia = {
      sessionId,
      models() {
        // Share concurrent reads, but do not retain a potentially stale catalog.
        modelLoad ??= readModels(client, sessionId, boot.capabilityManifest).finally(() => { modelLoad = undefined; });
        return modelLoad;
      },
      list: async () => (await readWorkbench(client, "media.list", scope, boot.capabilityManifest)).jobs,
      runs: async () => (await root.query("canvas.project.runs", { projectId: project.projectId })).runs,
      read: async (id) => (await invoke(client, "media.read", { ...scope, id })).result,
      start(request, zh, owner) {
        return track((async () => {
          const models = request.type === "transcription" && request.model ? await api.models() : [];
          const prepared = await prepareCanvasRequest(request, { workspaceId: ready.workspaceId, sessionId }, models, { zh });
          return (await invoke(root, "canvas.project.start", { projectId: project.projectId, ...owner, request: prepared })).binding.run;
        })());
      },
      resume: async (id) => (await track(invoke(client, "media.resume", { ...scope, id }))).result.job,
      cancel: async (id) => (await track(invoke(client, "media.cancel", { ...scope, id }))).result.job,
      close: async (id) => {
        await invoke(client, "media.close", { ...scope, id });
        await invoke(root, "canvas.project.releaseRun", { projectId: project.projectId, jobId: id });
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
  const { t, resolvedLanguage } = useI18n();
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
    const id = project.projectId;
    const lease = entries.get(id) ?? { users: 0, ready: connect(root, project) };
    entries.set(id, lease);
    lease.users++;
    lease.ready.then(
      ({ api }) => {
        if (current) setMedia(api);
      },
      (e) => {
        // A failed opening cannot be reused, even while its old view is mounted.
        if (entries.get(id) === lease) entries.delete(id);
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
        () => {},
      );
    };
  }, [root, project.projectId, preview, previewZh, available]);
  return { media, error: error instanceof CanvasSessionError ? { message: t(error.key) } : error };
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
