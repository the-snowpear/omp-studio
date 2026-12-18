import { detectPastedSecrets } from "../../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/secrets/detect";

/** Cold-draft preflight uses the upstream scanner. Only the Runtime registers secrets. */
export function hasPastedSecrets(text: string): boolean {
  return detectPastedSecrets(text).length > 0;
}
