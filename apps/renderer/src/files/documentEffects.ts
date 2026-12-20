import type { StudioClient } from "@omp-studio/client-contract";
import { hostErrorMessage } from "../hostError";
import { pickLocale } from "../i18n";
import type { PreviewFileDisk } from "../preview/filesPreview";
import { inspectFileBackend, readFileBackend, writeFileBackend } from "./fileBackend";
import type { DocumentEffect, DocumentEvent, DocumentState } from "./documentReducer";

type Runner = {
  preview: PreviewFileDisk | undefined;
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
    const io = preview ? { demo: preview } : { client: await runner.client() };
    // Late connection acquisition must not rebind a document after a newer read or reset.
    const pending = state();
    if (effect.kind === "write" ? pending.write?.id !== id || pending.write.sent : pending.reads.get(effect.key) !== effect) return;
    if (io.client && !runner.attach(io.client)) return;
    if (effect.kind === "write") {
      void dispatch({ type: "sending", id });
      const current = state().write;
      if (current?.id !== id || !current.sent || current.verifying) return;
      const result = io.client
        ? await writeFileBackend(io.client, file, { text: effect.draft.toString(), expectedVersion: effect.expectedVersion, ...effect.format },
          requestId => { void dispatch({ type: "submitted", id, requestId }); })
        : await io.demo.write(effect.draft.toString(), effect.expectedVersion);
      return dispatch({ type: "written", id, saved: result.saved, file: result.file });
    }
    if (state().reads.get(effect.key) !== effect) return;
    if (effect.kind === "inspect" && io.client) {
      const info = await inspectFileBackend(io.client, file, runner.signal);
      return dispatch({ type: "observed", read: effect, file: info });
    }
    const disk = io.client ? await readFileBackend(io.client, file, runner.signal) : io.demo.read(effect.zh);
    return dispatch({ type: "received", read: effect, disk: file.source ? { ...disk, file: { ...disk.file, source: file.source } } : disk });
  } catch (cause) {
    const frame = !!cause && typeof cause === "object" && "reason" in cause && cause.reason === "fileFrameTooLarge";
    const error = hostErrorMessage(cause, pickLocale("无法读取或保存文件", "Unable to read or save file"));
    return effect.kind === "write"
      ? dispatch({ type: "writeFailed", id, checkId: runner.nextId(), error, frame })
      : dispatch({ type: "readFailed", read: effect, error, frame });
  }
}
