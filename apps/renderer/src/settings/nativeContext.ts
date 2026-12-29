import type { ClientBootstrap, SessionKind } from "@omp-studio/client-contract";

export interface NativePreferencesContext {
  sessionId?: string | undefined;
  sessionKind?: SessionKind | undefined;
  available: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}
