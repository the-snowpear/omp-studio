import { buildRemoteHostBadge } from "../workspaces/remoteHostBadge";
import type { PreviewProjectRemote } from "./fixtures";

export function previewProjectHostBadge(remote: PreviewProjectRemote, zh: boolean) {
  const { targetId: id, state, message, ...profile } = remote;
  return buildRemoteHostBadge({ id, ...profile }, { id, state, message }, zh, { isPreview: true });
}
