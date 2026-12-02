interface ChromiumCommandLine {
  getSwitchValue(name: string): string;
  appendSwitch(name: string, value: string): void;
}

export function configureStartupChromiumSwitches(
  commandLine: ChromiumCommandLine,
  { platform, env }: { platform: NodeJS.Platform; env: NodeJS.ProcessEnv },
): void {
  if (platform !== "win32" || env.OMP_STUDIO_OUT_OF_PROCESS_NETWORK === "1") return;

  // Electron 43's Windows NetworkService already runs without a sandbox. Its
  // kNoSandbox launch occupies Chromium's single PROCESS_LAUNCHER thread,
  // delaying the renderer by ~3s here. Hosting it in Browser keeps the same
  // sandbox privileges but shares crash fate. The env switch restores isolation.
  const feature = "NetworkServiceInProcess2";
  const existing = commandLine.getSwitchValue("enable-features");
  if (existing.split(",").some(value => value.trim().split(/[<:]/u, 1)[0] === feature)) return;
  commandLine.appendSwitch("enable-features", existing ? `${existing},${feature}` : feature);
}
