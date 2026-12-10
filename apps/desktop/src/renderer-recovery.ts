/** A crashed document can be replaced without replacing its window or Host. */
const RETRY_DELAYS = [1_000, 5_000] as const;
const RETRY_WINDOW_MS = 10 * 60_000;

type Phase = "ready" | "waiting" | "loading" | "manual" | "prompting";
type Options = {
  active(): boolean;
  visible(): boolean;
  load(): Promise<void>;
  loaded(): void;
  askReload(): Promise<boolean>;
  log(level: "info" | "warn", message: string): void;
  now?: () => number;
  schedule?: (delay: number, callback: () => void) => () => void;
};

export function createRendererRecovery(options: Options) {
  const now = options.now ?? Date.now;
  const schedule = options.schedule ?? ((delay, callback) => {
    const timer = setTimeout(callback, delay);
    return () => clearTimeout(timer);
  });
  let attempts: number[] = [];
  let phase: Phase = "ready";
  let generation = 0, disposed = false;
  let cancelTimer: (() => void) | undefined;
  const active = () => !disposed && options.active();

  async function load(source: "startup" | "automatic" | "manual"): Promise<void> {
    if (!active()) return;
    const token = ++generation;
    phase = "loading";
    if (source === "automatic") attempts.push(now());
    try {
      await options.load();
    } catch (error) {
      if (token !== generation || !active()) return;
      options.log("warn", `load=failed source=${source} error=${String(error)}`);
      if (source === "manual") phase = "manual";
      else retry();
      return;
    }
    if (token !== generation || !active()) return;
    phase = "ready";
    if (source !== "startup") {
      options.log("info", `load=succeeded source=${source}`);
      options.loaded();
    }
  }

  async function opened(): Promise<void> {
    if (phase !== "manual" || !active() || !options.visible()) return;
    phase = "prompting";
    let reload = false;
    try {
      reload = await options.askReload();
    } catch (error) {
      if (active()) options.log("warn", `prompt=failed error=${String(error)}`);
    }
    if (!active()) return;
    phase = "manual";
    if (reload) await load("manual");
  }

  function retry(): void {
    attempts = attempts.filter(time => now() - time < RETRY_WINDOW_MS);
    const delay = RETRY_DELAYS[attempts.length];
    if (delay === undefined) {
      phase = "manual";
      void opened();
      return;
    }
    phase = "waiting";
    options.log("info", `reload=scheduled attempt=${attempts.length + 1} delayMs=${delay}`);
    cancelTimer = schedule(delay, () => {
      cancelTimer = undefined;
      void load("automatic");
    });
  }

  return {
    start: () => load("startup"),
    opened,
    gone(reason: string, exitCode: number): void {
      options.log("warn", `reason=${reason} exitCode=${exitCode} phase=${phase}`);
      if (reason === "clean-exit" || !active() || (phase !== "ready" && phase !== "loading")) return;
      ++generation; // The previous navigation can reject after the crash.
      retry();
    },
    dispose(): void {
      disposed = true;
      cancelTimer?.();
    },
  };
}
