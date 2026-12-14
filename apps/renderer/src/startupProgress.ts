import type { StartupSnapshot } from "../../desktop/src/startup-progress-shared";
import { initialStartupPreview, previewMarksHidden } from "./preview/mode";
import type { StartupView } from "./startupPresentation";

const idle: StartupView = { snapshot: null, handedOff: false, elapsedSeconds: 0, visible: false, demo: false };
let view = idle;
let source: { preview: boolean; stop(): void; handoff(): void } | undefined;
let documentStart = 0;
const listeners = new Set<() => void>();
export const getStartupView = () => view;
export const startupNoticeVisible = () => view.handedOff && view.visible && !!view.snapshot
  && view.snapshot.stage !== "failed" && view.snapshot.stage !== "settled";
export function subscribeStartupView(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(next: StartupView) {
  view = next;
  for (const listener of listeners) listener();
}

function connect(preview: boolean) {
  let active = true;
  let handedOff = view.handedOff;
  let snapshot: StartupSnapshot | null = null;
  let revision = -1;
  let timer: number | undefined;
  let settle: number | undefined;
  let unsubscribe: (() => void) | undefined;
  const demo = preview && !previewMarksHidden();

  function refresh() {
    window.clearTimeout(timer);
    const now = Date.now();
    const local = snapshot?.stage === "settled" ? null : snapshot;
    const elapsed = Math.max(0, now - (local?.startedAt ?? documentStart));
    const untilVisible = 500 - (now - documentStart);
    const visible = untilVisible <= 0 || (!!local && (local.mode !== "normal" || local.stage === "failed"));
    const elapsedSeconds = elapsed < 10_000 ? 0 : Math.floor(elapsed / 1000);
    if (snapshot !== view.snapshot || handedOff !== view.handedOff || visible !== view.visible
      || elapsedSeconds !== view.elapsedSeconds || demo !== view.demo) {
      publish({ snapshot, handedOff, visible, elapsedSeconds, demo });
    }
    if ((handedOff && !local) || local?.stage === "failed") return;
    const nextTick = elapsed < 10_000 ? 10_000 - elapsed : 1000 - elapsed % 1000;
    timer = window.setTimeout(refresh, visible ? nextTick : Math.min(untilVisible, nextTick));
    if (preview && handedOff && local && settle === undefined) {
      settle = window.setTimeout(() => receive({ ...local, stage: "settled", revision: local.revision + 1 }), 15_000);
    }
  }
  function receive(next: StartupSnapshot | null, initial = false) {
    if (!active || !next || next.revision <= revision) return;
    revision = next.revision;
    // A reload resumes active work, not a past failure timed from process launch.
    snapshot = initial && next.stage === "failed" ? null : next;
    refresh();
  }
  refresh();
  if (preview) {
    // The preview fixture must remain lazy so it is excluded from shipped first paint.
    void import("./preview/startupPreview").then(module => receive(module.startupPreview())).catch(() => {});
  } else if (globalThis.ompStudioStartup) {
    const bridge = globalThis.ompStudioStartup;
    unsubscribe = bridge.onChanged(receive);
    void bridge.getSnapshot().then(initial => receive(initial, true)).catch(() => {});
  }
  return {
    preview,
    handoff() { handedOff = true; refresh(); },
    stop() {
      active = false;
      unsubscribe?.();
      window.clearTimeout(timer);
      window.clearTimeout(settle);
    },
  };
}

export function setStartupPreview(preview: boolean) {
  if (!source || source.preview === preview) return;
  source.stop();
  source = connect(preview);
}

export function handoffStartupProgress() {
  source?.handoff();
}

export function startStartupProgress() {
  if (document.documentElement.dataset.bootSplash !== "on" || source) return;
  documentStart = Date.now();
  source = connect(initialStartupPreview());
  const stop = () => {
    source?.stop();
    source = undefined;
    publish(idle);
  };
  return stop;
}
