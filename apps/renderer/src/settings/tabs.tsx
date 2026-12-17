/** Shared types and helpers for Runtime and desktop preferences. */
import type { AppSettings } from "./appSettings";
import { DEFAULT_APP_SETTINGS } from "./appSettings";
import type { SettingSource } from "./SettingRow";
import type {
  RuntimeSettingsReadModel,
  StudioCompactionSpeculation,
  StudioRuntimeSettingKey,
  StudioRuntimeSettingValue,
  StudioRuntimeSettingsActivation,
} from "@omp-studio/client-contract";

export type ApprovalModeId = "always-ask" | "always-ask-cached" | "write" | "yolo";

/** 由 SettingsPage 提供的控制器；预览模式替换为演示实现。 */
export interface SettingsCtl {
  readonly preview: boolean;
  readonly app: AppSettings;
  readonly updateApp: (patch: Partial<AppSettings>) => void;
  readonly resetApp: (keys: readonly (keyof AppSettings)[]) => void;
  readonly approvalMode: ApprovalModeId | undefined;
  readonly setApprovalMode: (mode: ApprovalModeId) => void;
  /** Clears every remembered approval (`/forget-approvals`); absent without a Runtime session. */
  readonly forgetApprovals?: () => Promise<void>;
}

/** Runtime 设置的预览读写面。 */
export interface RuntimeDemoApi {
  value(key: string): string;
  setValue(key: string, value: string): void;
  flag(key: string): boolean;
  toggle(key: string): void;
}

/** Runtime settings seam supplied by SettingsPage; absent values stay disabled. */
export interface RuntimeSettingsCtl {
  readonly preview: boolean;
  readonly previewValues?: Partial<RuntimeSettingsReadModel>;
  readonly snapshot?: RuntimeSettingsReadModel;
  readonly activation?: StudioRuntimeSettingsActivation;
  readonly compactionSpeculation?: StudioCompactionSpeculation;
  readonly pendingKey?: StudioRuntimeSettingKey;
  readonly error?: string;
  readonly set?: (key: StudioRuntimeSettingKey, value: StudioRuntimeSettingValue, persist?: boolean) => void;
}

export function appSource<K extends keyof AppSettings>(app: AppSettings, key: K): SettingSource {
  return app[key] === DEFAULT_APP_SETTINGS[key] ? "default" : "user";
}
