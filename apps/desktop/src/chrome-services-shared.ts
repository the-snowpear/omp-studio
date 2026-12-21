import type { StudioServiceSpec } from "@omp-studio/studio-protocol";

export const CHROME_SERVICE_CHANNELS = {
  list: "omp-studio:desktop:service-definitions-list",
  save: "omp-studio:desktop:service-definitions-save",
  remove: "omp-studio:desktop:service-definitions-remove",
} as const;

export interface ServiceDefinition { id: string; revision: number; workspaceId: string; updatedAt: string; spec: StudioServiceSpec }
export interface ServiceDefinitionsInput { workspaceId: string; id?: string; revision?: number; spec?: StudioServiceSpec }
export type ServiceDefinitionResult = { ok: true; definitions: ServiceDefinition[] } | { ok: false; message: string };
