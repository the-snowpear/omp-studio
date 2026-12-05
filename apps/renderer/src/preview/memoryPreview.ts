/**
 * Demo samples for the Diagnostics memory trend (preview mode only).
 *
 * A fixed loop of `app.getAppMetrics()`-shaped samples: a renderer that grows
 * through a long conversation and settles after a GC, a steady main process,
 * and a GPU process that breathes with scrolling. Pure numbers, no clock or
 * randomness, so screenshots stay stable; the panel walks this loop one step
 * per sampling tick to look alive.
 */
import type { ProcessMemorySample } from "../processMemory";

const LOOP = 96;

function wave(index: number, period: number, amplitude: number, phase = 0): number {
  return Math.sin(((index + phase) / period) * Math.PI * 2) * amplitude;
}

/** Working set in KB per process for loop step `index`. */
function step(index: number): ProcessMemorySample["rows"] {
  const i = ((index % LOOP) + LOOP) % LOOP;
  // Renderer: slow climb, a GC drop two thirds through, then a gentler climb.
  const climb = i < 64 ? i * 2_900 : (i - 64) * 1_800 + 46_000;
  const renderer = Math.round(318_000 + climb + wave(i, 11, 9_000));
  const renderer2 = Math.round(126_000 + wave(i, 23, 6_000, 4));
  const main = Math.round(168_000 + i * 120 + wave(i, 17, 4_500, 2));
  const gpu = Math.round(104_000 + wave(i, 7, 14_000) + wave(i, 29, 8_000, 9));
  const utility = Math.round(41_000 + wave(i, 31, 2_200, 6));
  return [
    { kind: "Browser", ordinal: 1, workingSetKb: main, peakWorkingSetKb: 186_400 },
    { kind: "Tab", ordinal: 1, workingSetKb: renderer, peakWorkingSetKb: 512_800 },
    { kind: "Tab", ordinal: 2, workingSetKb: renderer2, peakWorkingSetKb: 138_200 },
    { kind: "GPU", ordinal: 1, workingSetKb: gpu, peakWorkingSetKb: 131_600 },
    { kind: "Utility", ordinal: 1, workingSetKb: utility, peakWorkingSetKb: 44_100 },
  ];
}

/** The `count` samples ending at loop step `cursor`, spaced `intervalMs` apart up to `now`. */
export function previewMemoryHistory(cursor: number, count: number, intervalMs: number, now: number): ProcessMemorySample[] {
  return Array.from({ length: count }, (_, offset) => {
    const index = cursor - count + 1 + offset;
    const rows = step(index).map(row => ({
      ...row,
      privateWorkingSetKb: Math.round(row.workingSetKb * (row.kind === "Tab" ? 0.65 : 0.42)),
      privateBytesKb: Math.round(row.workingSetKb * (row.kind === "Tab" ? 0.95 : 0.7)),
    }));
    return {
      capturedAt: new Date(now - (count - 1 - offset) * intervalMs).toISOString(),
      platform: "win32",
      totalWorkingSetKb: rows.reduce((sum, row) => sum + row.workingSetKb, 0),
      totalPrivateWorkingSetKb: rows.reduce((sum, row) => sum + row.privateWorkingSetKb, 0),
      totalPrivateBytesKb: rows.reduce((sum, row) => sum + row.privateBytesKb, 0),
      rows,
    };
  });
}
