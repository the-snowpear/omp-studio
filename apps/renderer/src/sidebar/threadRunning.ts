import type { ResidentsReadModel, ResidentSessionRow } from "@omp-studio/client-contract";

export type ResidentRows = ReadonlyArray<ResidentSessionRow> | ResidentsReadModel | null | undefined;

export function residentRowsOf(residents: ResidentRows): ReadonlyArray<ResidentSessionRow> | undefined {
  if (residents === undefined || residents === null) return undefined;
  return "residents" in residents ? residents.residents : residents;
}

export function residentForSession(
  residents: ResidentRows,
  sessionId: string | undefined,
): ResidentSessionRow | undefined {
  if (sessionId === undefined) return undefined;
  return residentRowsOf(residents)?.find((resident) => resident.sessionId === sessionId);
}

export function residentIsRunning(resident: ResidentSessionRow | undefined): boolean {
  return resident?.phase === "running" || resident?.phase === "compacting";
}
