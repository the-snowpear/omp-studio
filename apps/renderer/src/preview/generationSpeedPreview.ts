import type { GenerationSpeedRequest, GenerationSpeedTelemetry, GenerationSpeedTrace } from "@omp-studio/studio-protocol";

// The supplied TPS study: four requests, three tool gaps, 6.8k output in 74.3s.
const SESSION_START = new Date(2026, 10, 2, 14, 2).getTime();
const TURN_START = SESSION_START + 78 * 60_000 - 102_000;
const PHASES = [
  { start: 0, first: 3.2, end: 23.6, base: 86, seed: 11 },
  { start: 31, first: 32.4, end: 50.6, base: 104, seed: 23, burst: true },
  { start: 53.9, first: 55.1, end: 77.8, base: 97, seed: 37, dip: true },
  { start: 87.9, first: 89, end: 102, base: 82, seed: 41 },
];
const TOOLS = [[23.6, 31, "bash"], [50.6, 53.9, "edit"], [77.8, 87.9, "bash"]] as const;

function random(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const smoothstep = (x: number) => x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x);
const bell = (x: number) => Math.exp(-0.5 * x * x);

const REQUESTS: GenerationSpeedRequest[] = (() => {
  const raw = PHASES.map((phase, index) => {
    const rng = random(phase.seed * 2654435761);
    const length = phase.end - phase.first;
    const count = Math.round(length / 0.5), dt = length / count;
    const w1 = 0.35 + rng() * 0.25, w2 = 1.1 + rng() * 0.8, p1 = rng() * Math.PI * 2, p2 = rng() * Math.PI * 2;
    const values = Array.from({ length: count + 1 }, (_, i) => {
      const t = i * dt, fraction = t / length;
      let v = phase.base * (1 + 0.07 * Math.sin(w1 * t + p1) + 0.03 * Math.sin(w2 * t + p2) + (rng() - 0.5) * 0.05);
      if (phase.burst) v *= 1 + 0.17 * bell((fraction - 0.4) / 0.12);
      if (phase.dip) v *= 1 - 0.58 * bell((fraction - 0.47) / 0.06);
      return v * smoothstep(t / 2.4) * smoothstep((length - t) / 1.6);
    });
    const kernel = [1, 4, 6, 4, 1];
    const blur = (source: number[]) => source.map((_, i) => {
      if (i === 0 || i === count) return 0;
      let sum = 0, weight = 0;
      for (let k = -2; k <= 2; k++) if (source[i + k] !== undefined) { sum += source[i + k]! * kernel[k + 2]!; weight += kernel[k + 2]!; }
      return sum / weight;
    });
    const samples = blur(blur(values)).map((tps, i) => ({ atMs: (phase.first - phase.start + i * dt) * 1000, tps }));
    const outputTokens = samples.slice(1).reduce((sum, sample, i) => sum + (sample.tps + samples[i]!.tps) / 2 * dt, 0);
    return { id: `preview-request-${index + 1}`, startedAt: TURN_START + phase.start * 1000, completedAt: TURN_START + phase.end * 1000,
      outputTokens, ttftMs: (phase.first - phase.start) * 1000, generationMs: length * 1000, samples };
  });
  const factor = 6800 / raw.reduce((sum, request) => sum + request.outputTokens, 0);
  return raw.map(request => ({ ...request, outputTokens: request.outputTokens * factor, samples: request.samples.map(sample => ({ ...sample, tps: sample.tps * factor })) }));
})();
const TRACE: GenerationSpeedTrace = {
  id: "preview-turn-14", startedAt: TURN_START, completedAt: TURN_START + 102_000, outputTokens: 6800,
  inputTokens: 42100, totalTokens: 48900,
  generationMs: 74_300, ttftMs: 3200, requestCount: 4, toolCallCount: 3, phase: "idle", requests: REQUESTS,
  tools: TOOLS.map(([start, end, tool], index) => ({ id: `preview-tool-${index}`, tool, startedAt: TURN_START + start * 1000, completedAt: TURN_START + end * 1000 })),
};
const TURNS = [
  [2, 104.2, 3100], [7, 98.7, 6200], [11, 101.5, 4800], [18, 95.1, 7400], [23, 92.4, 5500],
  [29, 46.3, 2900], [34, 97.8, 6900], [41, 93, 4200], [47, 88.1, 8100], [52, 90.6, 5000],
  [58, 86.2, 4400], [66, 84.9, 6600], [71, 87.7, 1100],
].map(([minute, tps, outputTokens], index) => ({
  id: `preview-turn-${index + 1}`, startedAt: index === 0 ? SESSION_START : SESSION_START + minute! * 60_000 - outputTokens! / tps! * 1000 - 1500,
  completedAt: SESSION_START + minute! * 60_000, outputTokens: outputTokens!, generationMs: outputTokens! / tps! * 1000,
  ttftMs: 1500, requestCount: 1, toolCallCount: 0,
}));

export const previewGenerationSpeed: GenerationSpeedTelemetry = { turns: [...TURNS, TRACE], latestTurn: TRACE };

/** Deterministic live slices for the development harness; never a production clock. */
export function previewGenerationSpeedAt(seconds: number): GenerationSpeedTelemetry {
  const at = TURN_START + seconds * 1000;
  const requests = REQUESTS.filter(request => request.startedAt < at).map(request => {
    if (request.completedAt! <= at) return request;
    const samples = request.samples!.filter(sample => request.startedAt + sample.atMs <= at);
    const first = request.startedAt + request.ttftMs!;
    const generationMs = Math.max(0, at - first);
    return { id: request.id, startedAt: request.startedAt, outputTokens: request.outputTokens * generationMs / request.generationMs!,
      ...(at >= first ? { ttftMs: request.ttftMs, generationMs } : {}), samples };
  });
  const tools = TRACE.tools.filter(tool => tool.startedAt < at).map(tool => {
    if (tool.completedAt! <= at) return tool;
    const { completedAt: _end, ...active } = tool;
    return active;
  });
  const phase = PHASES.find(phase => seconds >= phase.start && seconds < phase.end);
  const current: GenerationSpeedTrace = {
    id: TRACE.id, startedAt: TRACE.startedAt, requests, tools, requestCount: requests.length, toolCallCount: tools.length,
    outputTokens: requests.reduce((sum, request) => sum + request.outputTokens, 0),
    generationMs: requests.reduce((sum, request) => sum + (request.generationMs ?? 0), 0),
    ...(seconds >= 3.2 ? { ttftMs: 3200 } : {}),
    phase: phase ? seconds < phase.first ? "waiting" : "generating" : "tool",
  };
  return { turns: [...TURNS, current], latestTurn: current };
}
