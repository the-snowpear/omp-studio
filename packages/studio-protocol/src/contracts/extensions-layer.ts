export type ExtensionLayerSource = "builtin" | "user" | "project" | "plugin";
export type ExtensionConfigLayer = "default" | "global" | "project" | "env" | "overlay" | "policy";

export interface ExtensionLayerEntry {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly source: ExtensionLayerSource;
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly lockedByLayer?: ExtensionConfigLayer;
  readonly lockReason?: "disabled-by-global" | "disabled-by-project" | "enabled-by-project" | "enabled-by-global" | "policy-locked";
  readonly globalState: "default" | "enabled" | "disabled";
  readonly projectState: "default" | "enabled" | "disabled";
}

export interface ExtensionLayersReadResult {
  readonly items: readonly ExtensionLayerEntry[];
  readonly activeScope: "global" | "project";
  readonly projectAvailable: boolean;
}

export interface ExtensionLayersMutationResult {
  readonly entry: ExtensionLayerEntry;
  readonly scope: "global" | "project";
}

export type ExtensionLayerOperation =
  | { kind: "extensions.layers.get"; sessionId?: string; scope?: "global" | "project" }
  | { kind: "extensions.layers.set"; sessionId?: string; id: string; enabled: boolean; scope: "global" | "project" };

export interface ExtensionLayerResultMap {
  "extensions.layers.get": ExtensionLayersReadResult;
  "extensions.layers.set": ExtensionLayersMutationResult;
}

export const EXTENSION_LAYER_KINDS = ["extensions.layers.get", "extensions.layers.set"] as const;
export const EXTENSION_LAYER_READ_KINDS = ["extensions.layers.get"] as const;
