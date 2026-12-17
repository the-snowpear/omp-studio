import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ArtifactRecord, ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { useOwnerState } from "../conversationWorkspace/SessionSurface";
import { hostErrorMessage } from "../hostError";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { PREVIEW_MEDIA_INPUTS, PREVIEW_MEDIA_MODELS } from "../preview/mediaWorkbenchPreview";
import { readMediaModels } from "./mediaModels";

/** The three editors stay mounted to preserve drafts. Their inputs belong to the page. */
export function useMediaCatalog(
  client: StudioClient, workspaceId?: string, sessionId?: string, manifest?: ClientBootstrap["capabilityManifest"],
) {
  const { preview } = usePreviewMode();
  const zh = useI18n().resolvedLanguage === "zh";
  const owner = useMemo(() => ({ client, workspaceId, preview }), [client, workspaceId, preview]);
  const [inputs, setInputs] = useOwnerState<ArtifactRecord[]>(owner, () => preview ? PREVIEW_MEDIA_INPUTS : []);
  const [inputCursor, setCursor] = useOwnerState<string>(owner);
  const [inputError, setInputError] = useOwnerState<unknown>(owner);
  const modelOwner = useMemo(() => ({ owner, sessionId, manifest }), [owner, sessionId, manifest]);
  const [catalog, setCatalog] = useOwnerState<Awaited<ReturnType<typeof readMediaModels>>>(modelOwner);
  const [modelError, setModelError] = useOwnerState<unknown>(modelOwner);
  const inputRead = useRef<AbortController | undefined>(undefined);

  const loadInputs = useCallback(async (cursor?: string) => {
    if (preview || inputRead.current) return;
    const request = new AbortController();
    inputRead.current = request;
    try {
      const page = await client.query("artifacts.list", {
        ...(workspaceId && { workspaceId }), limit: 200, ...(cursor && { cursor }),
      }, request.signal);
      if (request.signal.aborted) return;
      const files = page.artifacts.filter(row => ["image", "audio", "video"].includes(row.kind));
      setInputs(rows => cursor ? [...rows, ...files] : files);
      setCursor(page.nextCursor);
      setInputError(undefined);
    } catch (cause) {
      if (!request.signal.aborted) setInputError(cause);
    } finally {
      if (inputRead.current === request) inputRead.current = undefined;
    }
  }, [client, workspaceId, preview, setInputs, setCursor, setInputError]);

  useEffect(() => {
    void loadInputs();
    return () => { inputRead.current?.abort(); inputRead.current = undefined; };
  }, [loadInputs]);

  useEffect(() => {
    if (preview || !sessionId) return;
    const controller = new AbortController();
    void readMediaModels(client, sessionId, manifest, controller.signal).then(
      result => { if (!controller.signal.aborted) setCatalog(result); },
      cause => { if (!controller.signal.aborted) setModelError(cause); },
    );
    return () => controller.abort();
  }, [client, sessionId, manifest, preview, setCatalog, setModelError]);

  return {
    models: preview ? PREVIEW_MEDIA_MODELS : catalog?.models ?? [],
    available: preview || !!catalog?.available,
    inputs, inputCursor, loadInputs,
    addInput(artifact: ArtifactRecord) {
      setInputs(rows => [artifact, ...rows.filter(row => row.artifactId !== artifact.artifactId)]);
    },
    error: modelError ? hostErrorMessage(modelError, zh ? "无法读取媒体模型" : "Media catalog unavailable")
      : inputError ? hostErrorMessage(inputError, zh ? "无法读取输入产物" : "Media inputs unavailable") : "",
  };
}
