import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import type { InputConfirmationMode, InputPreferences } from "@omp-studio/studio-protocol";
import { getAgentDir, getProjectConfigDir } from "./omp-discovery/paths.js";

const CONFIRM_MODES = new Set<InputConfirmationMode>(["off", "double", "confirm"]);

function validPreferenceValue<K extends keyof InputPreferences>(key: K, value: unknown): value is InputPreferences[K] {
  switch (key) {
    case "paste.largeMenuThreshold":
    case "paste.autoFileThreshold":
      return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2147483647;
    case "tools.approvalKeys":
      return value === "default" || value === "strict";
    case "input.confirmClear":
    case "input.confirmExit":
      return typeof value === "string" && CONFIRM_MODES.has(value as InputConfirmationMode);
    case "input.continueShortcuts":
      return Array.isArray(value) && value.every(key => key === "." || key === "c");
    case "input.confirmInterrupt":
      return typeof value === "boolean";
  }
}

/** Small configuration read for cold drafts and app exit, without launching a Runtime. */
export async function readInputPreferences(cwd?: string): Promise<InputPreferences> {
  const paths = [join(getAgentDir(homedir()), "config.yml")];
  if (cwd) paths.push(join(getProjectConfigDir(cwd), "config.yml"));
  const result: InputPreferences = {
    "paste.largeMenuThreshold": 100,
    "paste.autoFileThreshold": 2000,
    "tools.approvalKeys": "default",
    "input.confirmClear": "off",
    "input.confirmExit": "off",
    "input.confirmInterrupt": false,
    "input.continueShortcuts": [".", "c"],
  };
  for (const path of paths) {
    let text: string;
    try { text = await readFile(path, "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    let parsed: unknown;
    try { parsed = parse(text); }
    catch { continue; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
    const config = parsed as Record<string, unknown>;
    for (const key of Object.keys(result) as (keyof InputPreferences)[]) {
      const [group, name] = key.split(".");
      const nested = config[group!];
      const value = config[key] !== undefined
        ? config[key]
        : (nested && typeof nested === "object" && !Array.isArray(nested)
          ? (nested as Record<string, unknown>)[name!]
          : undefined);
      if (validPreferenceValue(key, value)) Object.assign(result, { [key]: value });
    }
  }
  return result;
}
