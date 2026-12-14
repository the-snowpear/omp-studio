/**
 * Lightweight Main-process persistence for desktop shell preferences
 * (close-to-tray behavior, taskbar feedback, notification delivery policy).
 *
 * Stored under `<stateRoot>/shell-prefs.json` so Main knows the close behavior
 * and DND state immediately on boot, before the Renderer finishes mounting.
 */

import { existsSync, readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import {
  DEFAULT_DESKTOP_SHELL_PREFS,
  parseDesktopShellPrefsPatch,
  type DesktopShellPrefs,
} from "./chrome-notify-shared.js";
import type { TitlebarTheme } from "./titlebar-overlay-shared.js";

export const SHELL_PREFS_FILE_NAME = "shell-prefs.json";
export const WINDOW_THEME_FILE_NAME = "window-theme.json";

export function readDesktopShellPrefsSync(stateRoot: string): DesktopShellPrefs {
  const file = path.join(stateRoot, SHELL_PREFS_FILE_NAME);
  if (!existsSync(file)) return DEFAULT_DESKTOP_SHELL_PREFS;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const parsed = parseDesktopShellPrefsPatch(raw);
    return parsed ? { ...DEFAULT_DESKTOP_SHELL_PREFS, ...parsed } : DEFAULT_DESKTOP_SHELL_PREFS;
  } catch {
    return DEFAULT_DESKTOP_SHELL_PREFS;
  }
}

export async function writeDesktopShellPrefs(stateRoot: string, prefs: DesktopShellPrefs): Promise<void> {
  await fs.mkdir(stateRoot, { recursive: true });
  const target = path.join(stateRoot, SHELL_PREFS_FILE_NAME);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(prefs, null, 2), "utf8");
  await fs.rename(temp, target);
}

/**
 * Lightweight Main-process persistence for the last applied application theme
 * (`light` / `dark`), stored separately from `shell-prefs.json` so upgrading
 * from older versions never overwrites the renderer's `omp.appSettings.theme`.
 */
export function readPersistedWindowThemeSync(stateRoot: string): TitlebarTheme | undefined {
  const file = path.join(stateRoot, WINDOW_THEME_FILE_NAME);
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { theme?: unknown } | null;
    return raw?.theme === "dark" || raw?.theme === "light" ? raw.theme : undefined;
  } catch {
    return undefined;
  }
}

export async function writePersistedWindowTheme(stateRoot: string, theme: TitlebarTheme): Promise<void> {
  await fs.mkdir(stateRoot, { recursive: true });
  const target = path.join(stateRoot, WINDOW_THEME_FILE_NAME);
  const temp = `${target}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ theme }, null, 2), "utf8");
  await fs.rename(temp, target);
}
