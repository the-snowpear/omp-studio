import { motionMs } from "./motion";
import { handoffStartupProgress } from "./startupProgress";

export function dismissBootSplash(): void {
  const splash = document.getElementById("omp-boot-splash");
  if (!splash || splash.classList.contains("is-leaving")) return;
  const workbench = document.getElementById("root");
  if (workbench) workbench.inert = false;
  splash.inert = true;
  splash.setAttribute("aria-hidden", "true");
  handoffStartupProgress();
  const remove = () => {
    splash.remove();
    delete document.documentElement.dataset.bootSplash;
  };
  // The figure rushes past while the splash dissolves (bootSplash.css, `is-leaving`).
  const delay = motionMs("hero");
  if (!delay) { remove(); return; }
  splash.classList.add("is-leaving");
  setTimeout(remove, delay);
}

/** Called after the active document commits its first usable or terminal state. */
export function revealWorkbenchAfterPaint(): (() => void) | undefined {
  if (!document.documentElement.dataset.bootSplash) return;
  let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(dismissBootSplash); });
  return () => cancelAnimationFrame(frame);
}
