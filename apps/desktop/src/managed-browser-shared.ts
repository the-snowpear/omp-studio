export const MANAGED_BROWSER_CHANNELS = {
  available: "omp-studio:managed-browser:available",
  read: "omp-studio:managed-browser:read",
  execute: "omp-studio:managed-browser:execute",
  snapshot: "omp-studio:managed-browser:snapshot",
  present: "omp-studio:managed-browser:present",
  inspect: "omp-studio:managed-browser:inspect",
  openRelayExtensionDirectory: "omp-studio:managed-browser:open-relay-extension-directory",
  event: "omp-studio:managed-browser:event",
} as const;

// Download wire fields from OMP's browser/relay/protocol.ts.
export interface RelayDownloadItem {
  id: number;
  url: string;
  finalUrl: string;
  referrer: string;
  filename: string;
  suggestedFilename?: string;
  mime: string;
  totalBytes: number;
  fileSize: number;
  bytesReceived: number;
  state: "in_progress" | "interrupted" | "complete";
  error?: string;
  danger: string;
  startTime: string;
  endTime?: string;
}
