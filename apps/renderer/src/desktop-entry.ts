import { startStartupProgress } from "./startupProgress";
import { bindStartupSplash } from "./startupSplash";

const root = document.documentElement;
async function loadWorkbench() {
  try {
    await import("./main");
  } catch (error) {
    if (root.dataset.bootSplash) {
      dispose();
      root.dataset.bootSplash = "failed";
      document.querySelector<HTMLElement>(".boot-progress")!.hidden = true;
      document.querySelector('.boot-status[lang="zh"]')!.textContent = "工作台加载失败，请重新加载窗口。";
      document.querySelector('.boot-status[lang="en"]')!.textContent = "Workbench failed to load. Reload the window.";
    }
    console.error("Workbench failed to load", error);
  }
}

if (root.dataset.bootSplash) document.getElementById("root")!.inert = true;
const stop = startStartupProgress();
const unbind = stop && bindStartupSplash();
function dispose() {
  window.removeEventListener("pagehide", dispose);
  unbind?.();
  stop?.();
}
if (stop) window.addEventListener("pagehide", dispose);
if (import.meta.hot) import.meta.hot.dispose(dispose);
// A window hidden to tray can suspend animation frames. Bootstrap independently of painting.
void loadWorkbench();
