export type SamplingParameter = "temperature" | "topP" | "topK";
export interface SamplingParameterState {
  /** Session-authored override; null means inherit. */
  authored: number | null;
  /** Value on the live agent; null means provider default. */
  effective: number | null;
  /** Native settings value used when the session override is reset. */
  inherited: number | null;
}
export interface SamplingReadModel {
  sessionId: string;
  temperature: SamplingParameterState;
  topP: SamplingParameterState;
  topK: SamplingParameterState;
}
export type SamplingOperation =
  | { kind: "session.sampling.get"; sessionId: string }
  | { kind: "session.sampling.set"; sessionId: string; parameter: SamplingParameter; value: number | null };
export const SAMPLING_KINDS = ["session.sampling.get", "session.sampling.set"] as const;
export type SamplingResultMap = { [K in SamplingOperation["kind"]]: SamplingReadModel };
export function isSamplingKind(kind: string): kind is SamplingOperation["kind"] {
  return (SAMPLING_KINDS as readonly string[]).includes(kind);
}
