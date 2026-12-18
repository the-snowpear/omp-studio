declare module "@omp-vendor/wrapped-music/song" {
  export const KEYGEN_SONG: unknown;
}
declare module "@omp-vendor/wrapped-music/tracker" {
  export class TrackerSynth {
    constructor(song: unknown, sampleRate: number);
    readonly introRows: number;
    readonly loopRows: number;
    rowStart(row: number): number;
    render(samples: Float32Array): void;
  }
}
