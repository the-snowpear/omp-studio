export const CURRENT_PROJECT = { id: "omp-studio", name: "OMP Studio" } as const;

export type SelectedProject = { readonly id: string; readonly name: string };

/** Bound for a full history.list request, independent of sidebar pagination. */
export const HISTORY_QUERY_LIMIT = 200;
