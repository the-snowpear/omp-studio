import { detectPastedSecrets } from "../../omp-patch/vendor/oh-my-pi/packages/coding-agent/src/secrets/detect";

/** Pure preflight shared with Runtime; values and registration stay out of this module. */
export function hasPastedSecrets(text: string): boolean {
  return detectPastedSecrets(text).length > 0;
}
