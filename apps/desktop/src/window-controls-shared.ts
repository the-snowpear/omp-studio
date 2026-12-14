/**
 * Shared IPC contract for custom desktop window controls (minimize, maximize /
 * restore, close) and Windows 11 native Snap Layouts (`HTMAXBUTTON`) state.
 *
 * Preload imports this file inside the Chromium sandbox — keep it free of
 * Electron Main APIs and Node built-ins.
 */

export const WINDOW_CONTROLS_CHANNELS = {
  action: "omp-studio:window:action",
  getState: "omp-studio:window:get-state",
  setMaximizeRect: "omp-studio:window:set-maximize-rect",
  stateChanged: "omp-studio:window:state-changed",
} as const;

export type WindowControlAction = "minimize" | "toggleMaximize" | "close";
export type WindowSnapButtonState = "idle" | "hover" | "active";

export interface WindowControlsState {
  readonly maximized: boolean;
  readonly focused: boolean;
  /** True when the native Win32 HTMAXBUTTON subclass is active on this window. */
  readonly snapLayoutActive: boolean;
  /** Pointer visual state driven by Win32 WM_NC* messages while snapLayoutActive is true. */
  readonly snapButtonState: WindowSnapButtonState;
}

export interface WindowMaximizeButtonRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export const DEFAULT_WINDOW_CONTROLS_STATE: WindowControlsState = Object.freeze({
  maximized: false,
  focused: true,
  snapLayoutActive: false,
  snapButtonState: "idle",
});

export function parseWindowControlAction(value: unknown): WindowControlAction | undefined {
  return value === "minimize" || value === "toggleMaximize" || value === "close" ? value : undefined;
}

const MAX_COORD = 65_536;

export function parseMaximizeButtonRect(value: unknown): WindowMaximizeButtonRect | null | undefined {
  if (value === null) return null;
  if (typeof value !== "object" || value === undefined || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const left = record.left;
  const top = record.top;
  const right = record.right;
  const bottom = record.bottom;
  if (
    typeof left !== "number" || !Number.isFinite(left)
    || typeof top !== "number" || !Number.isFinite(top)
    || typeof right !== "number" || !Number.isFinite(right)
    || typeof bottom !== "number" || !Number.isFinite(bottom)
  ) {
    return undefined;
  }
  const l = Math.round(left);
  const t = Math.round(top);
  const r = Math.round(right);
  const b = Math.round(bottom);
  if (l < -MAX_COORD || t < -MAX_COORD || r > MAX_COORD || b > MAX_COORD) return undefined;
  if (r <= l || b <= t) return null;
  return { left: l, top: t, right: r, bottom: b };
}
