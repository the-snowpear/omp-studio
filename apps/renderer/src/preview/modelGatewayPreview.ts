import type { GatewayReview, RemoteConnectionProfile } from "../../../desktop/src/remote/shared";
import { PREVIEW_SSH_TARGETS, PREVIEW_WSL_DISTROS } from "./fixtures";

export function previewGatewayProfile(id: string, name: string, kind: "ssh" | "wsl"): RemoteConnectionProfile {
  if (kind === "wsl") {
    const distro = PREVIEW_WSL_DISTROS.find(row => row.name === name)?.name ?? name;
    return { kind, id: "wsl-" + distro, name: distro, host: distro, distro, networkMode: "remote-first" };
  }
  const profile = PREVIEW_SSH_TARGETS.find(row => row.id === id || row.name === name);
  return { ...(profile ?? { id, name, host: name }), kind, networkMode: "remote-only" };
}

export function previewGatewayReview(id: string, first = false): GatewayReview {
  return {
    version: "preview-" + id,
    migration: false,
    candidates: [
      {
        providerId: "Magpie",
        apis: ["openai-responses"],
        destinations: ["http://127.0.0.1:3425/v1"],
        choice: first ? "disabled" : "on-host",
        state: first ? "pending" : "ready",
        canUseTarget: true,
      },
      {
        providerId: "local-code",
        apis: ["openai-completions"],
        destinations: ["http://localhost:11434/v1"],
        choice: "disabled",
        state: "pending",
        canUseTarget: true,
      },
      {
        providerId: "experiments",
        apis: ["openai-completions"],
        destinations: ["http://0.0.0.0:8000/v1"],
        choice: "disabled",
        state: "disabled",
        restriction: "wildcard",
        canUseTarget: false,
      },
    ],
  };
}

export const previewGatewayRoute = "remote";
