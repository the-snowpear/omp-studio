import type { ContentPolicy } from "./types";

const restricted: ContentPolicy = {
  files: false, terminal: false, resources: "none", repairOrphanFences: false,
  magic: false, sourceOffsets: false, interactive: true,
};
const user = { ...restricted, files: true, resources: "open", magic: true } as const;
const model = { ...user, terminal: true, repairOrphanFences: true };
const readOnly = { ...restricted, files: true, resources: "read" } as const;

export const contentPolicies = {
  "main-conversation": model,
  "user-message": user,
  subagent: model,
  "tool-output": readOnly,
  "resource-viewer": { ...readOnly, files: false },
  "plan-review": { ...user, magic: false, sourceOffsets: true },
  "file-preview": readOnly,
  "forge-content": { ...restricted, mergeRequestLinks: true, automaticImages: false },
  "mcp-content": { ...restricted, automaticImages: false },
  "static-preview": { ...restricted, interactive: false },
  "release-notes": { ...restricted, interactive: false, omitImages: true, flattenHeadings: "h4" },
  "demo-preview": model,
} as const satisfies Record<string, ContentPolicy>;

export type ContentPreset = keyof typeof contentPolicies;
