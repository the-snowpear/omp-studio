import type { ClientBootstrap } from "@omp-studio/client-contract";

export interface NativePreferencesContext {
  sessionId?: string | undefined;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}
