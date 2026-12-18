import { KEYGEN_SONG } from "@omp-vendor/wrapped-music/song";
import { TrackerSynth } from "@omp-vendor/wrapped-music/tracker";

// Synthesize one complete loop off the UI thread. The browser plays it on the viewer's device.
self.onmessage = ({ data: sampleRate }: MessageEvent<number>) => {
  const synth = new TrackerSynth(KEYGEN_SONG, sampleRate);
  const samples = new Float32Array(synth.rowStart(synth.introRows + synth.loopRows));
  synth.render(samples);
  self.postMessage({ samples, start: synth.rowStart(synth.introRows) / sampleRate }, { transfer: [samples.buffer] });
};
