import type { StudioClient } from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { pickLocale } from "../i18n";
import { previewFile, previewFileText } from "../preview/filesPreview";
import { inspectFileBackend, readFileBackend, writeFileBackend } from "./fileBackend";
import type { DocumentEffect, DocumentEvent, DocumentState } from "./documentReducer";

type Runner = {
  preview: boolean;
  signal?: AbortSignal | undefined;
  client: () => Promise<StudioClient>;
  state: () => DocumentState;
  attach: (client: StudioClient) => boolean;
  dispatch: (event: DocumentEvent) => Promise<void>;
  nextId: () => number;
};

/** Reads can be superseded, but a submitted write must be accounted for, even on disconnect. */
export async function runDocumentEffect(runner: Runner, effect: DocumentEffect): Promise<void> {
  const { dispatch, state, preview } = runner;
  const { id, file } = effect;
  try {
    const client = preview ? undefined : await runner.client();
    if (client && !runner.attach(client)) return;
    if (effect.kind === "write") {
      void dispatch({ type: "sending", id });
      const current = state().write;
      if (current?.id !== id || !current.sent || current.verifying) return;
      const result = client
        ? await writeFileBackend(client, file, { text: effect.draft.toString(), expectedVersion: effect.expectedVersion, ...effect.format },
          requestId => { void dispatch({ type: "submitted", id, requestId }); })
        : { saved: true, file: { ...previewFile(file.path, file.workspaceId), ...file, version: "preview-" + id } };
      return dispatch({ type: "written", id, saved: result.saved, file: result.file });
    }
    if (state().reads.get(effect.key) !== effect) return;
    if (effect.kind === "inspect" && client) {
      const info = await inspectFileBackend(client, file, runner.signal);
      return dispatch({ type: "observed", read: effect, file: info });
    }
    const disk = client ? await readFileBackend(client, file, runner.signal) : previewFileText(previewFile(file.path, file.workspaceId, effect.zh), effect.zh);
    return dispatch({ type: "received", read: effect, disk: file.source ? { ...disk, file: { ...disk.file, source: file.source } } : disk });
  } catch (cause) {
    const frame = !!cause && typeof cause === "object" && "reason" in cause && cause.reason === "fileFrameTooLarge";
    const error = hostErrorMessage(cause, pickLocale("无法读取或保存文件", "Unable to read or save file"));
    return effect.kind === "write"
      ? dispatch({ type: "writeFailed", id, checkId: runner.nextId(), error, frame })
      : dispatch({ type: "readFailed", read: effect, error, frame });
  }
}
