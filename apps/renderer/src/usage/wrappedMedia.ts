import { readMediaBlob } from "../media/readMediaBlob";
import type { StudioClient } from "@omp-studio/client-contract";
import type { WrappedDeck } from "@omp-studio/studio-protocol";

export function playWrappedMusic(onError: () => void) {
  const audio = new AudioContext();
  let disposed = false;
  let worker: Worker | undefined;
  const fail = () => {
    if (disposed) return;
    disposed = true;
    worker?.terminate();
    void audio.close();
    onError();
  };
  try {
    worker = new Worker(new URL("./wrappedMusic.worker.ts", import.meta.url), { type: "module" });
  } catch {
    void audio.close();
    onError();
    return () => {};
  }
  worker.onmessage = ({ data }: MessageEvent<{ samples: Float32Array<ArrayBuffer>; start: number }>) => {
    if (disposed) return;
    worker?.terminate();
    try {
      const buffer = audio.createBuffer(1, data.samples.length, audio.sampleRate);
      buffer.copyToChannel(data.samples, 0);
      const source = new AudioBufferSourceNode(audio, { buffer, loop: true, loopStart: data.start });
      source.connect(new GainNode(audio, { gain: 0.25 })).connect(audio.destination);
      source.start();
      if (audio.state === "suspended") {
        void audio.resume().catch(() => { if (!disposed) fail(); });
      }
    } catch {
      fail();
    }
  };
  worker.onmessageerror = () => { if (!disposed) fail(); };
  worker.onerror = () => { if (!disposed) fail(); };
  try {
    worker.postMessage(audio.sampleRate);
  } catch {
    fail();
    return () => {};
  }
  return () => {
    if (disposed) return;
    disposed = true;
    worker?.terminate();
    void audio.close();
  };
}

export async function downloadWrappedGif(client: StudioClient, sessionId: string, deck: Extract<WrappedDeck, { available: true }>, ids: string[], signal: AbortSignal) {
  const blob = await readMediaBlob(
    offset => client.query("stats.wrapped.gif", { sessionId, deckId: deck.deckId, ids, offset }),
    signal, "image/gif",
  );
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `omp-wrapped-${deck.year}.gif`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
}
