import type { ForgeCheck, ForgeComment, ForgeFileDiff, ForgeItem, ForgeRepository } from "./forge.js";

/** Self-contained source material; no credentials or executable instructions. */
export interface GitHubReference {
  readonly repository: ForgeRepository;
  readonly item: ForgeItem;
  readonly capturedAt: string;
  readonly comments: readonly ForgeComment[];
  readonly checks: readonly ForgeCheck[];
  readonly diffs: readonly ForgeFileDiff[];
}
