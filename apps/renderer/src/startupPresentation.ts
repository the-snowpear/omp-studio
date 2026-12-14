import type { StartupSnapshot, StartupStage } from "../../desktop/src/startup-progress-shared";

export interface StartupView {
  readonly snapshot: StartupSnapshot | null;
  readonly handedOff: boolean;
  readonly elapsedSeconds: number;
  readonly visible: boolean;
  readonly demo: boolean;
}

const titles = {
  normal: ["", ""],
  install: ["正在配置本地运行环境", "Setting up the local runtime"],
  update: ["正在完成更新", "Finishing the update"],
  recovery: ["正在恢复上一版本", "Restoring the previous version"],
} as const;

const stages: Record<StartupStage, [string, string, number?]> = {
  host: ["正在初始化本地服务", "Initializing local services"],
  check: ["正在检查运行组件", "Checking runtime components", 4],
  archive: ["正在检查更新包", "Checking the update package", 1],
  extract: ["正在解压更新", "Extracting the update", 1],
  packageCheck: ["正在校验解压文件", "Verifying extracted files", 1],
  source: ["正在校验安装源", "Verifying installation files", 1],
  existing: ["正在校验已有组件", "Verifying existing components", 2],
  copy: ["正在安装运行组件", "Installing runtime components", 2],
  staged: ["正在校验安装副本", "Verifying the installed copy", 2],
  activationCheck: ["正在校验待启用组件", "Verifying components before activation", 3],
  selfCheck: ["正在执行运行环境自检", "Testing the runtime", 3],
  activate: ["正在启用运行组件", "Activating runtime components", 3],
  resolve: ["正在检查兼容性", "Checking compatibility", 4],
  launch: ["正在启动运行服务", "Starting the runtime", 4],
  retry: ["正在重试连接", "Retrying the connection", 4],
  restore: ["正在核验上一版本", "Verifying the previous version"],
  confirm: ["正在确认新版本", "Confirming the new version"],
  failed: ["本次准备未完成", "Setup did not complete"],
  settled: ["本地准备已结束", "Local preparation finished"],
};

export function describeStartup(view: StartupView, zh: boolean) {
  const lang = zh ? 0 : 1;
  const snapshot = view.snapshot?.stage === "settled" ? null : view.snapshot;
  const label = snapshot ? stages[snapshot.stage][lang] : zh ? "正在加载工作台" : "Loading workbench";
  const title = titles[snapshot?.mode ?? "normal"][lang];
  let step: number | undefined;
  if (snapshot && (snapshot.mode === "install" || snapshot.mode === "update")) {
    const { history, stage } = snapshot;
    const start = Math.max(history.lastIndexOf("source"), history.lastIndexOf("archive"));
    if (stage === "source" || stage === "archive" || start > history.lastIndexOf("failed")) step = stages[stage][2];
  }
  const percent = snapshot?.total && snapshot.bytes !== undefined ? Math.floor(snapshot.bytes * 100 / snapshot.total) : undefined;
  const stepLabel = step ? zh ? `第 ${step} / 4 步` : `Step ${step} of 4` : "";
  const elapsed = view.elapsedSeconds < 10 ? "" : zh ? `已等待 ${view.elapsedSeconds} 秒` : `Waiting for ${view.elapsedSeconds} s`;
  return {
    title: view.demo ? `${zh ? "演示" : "Demo"} · ${title}` : title,
    label, step, stepLabel, percent, elapsed,
    value: percent === undefined ? stepLabel : `${percent}%`,
    details: () => [...(snapshot?.history.map(stage => stages[stage][lang]) ?? []), label],
  };
}

/** Shared by static HTML and the title bar. Reset the fill between different files. */
export function updateStartupMeter(node: HTMLElement, label: string, stepLabel: string, step?: number, percent?: number) {
  const kind = percent !== undefined ? "bytes" : step ? "steps" : "unknown";
  const changed = node.dataset.kind !== kind || node.getAttribute("aria-label") !== label;
  node.dataset.kind = kind;
  node.setAttribute("aria-label", label);
  node.setAttribute("aria-valuemin", kind === "steps" ? "1" : "0");
  node.setAttribute("aria-valuemax", kind === "steps" ? "4" : "100");
  if (kind === "unknown") node.removeAttribute("aria-valuenow");
  else node.setAttribute("aria-valuenow", String(percent ?? step));
  if (kind === "steps") node.setAttribute("aria-valuetext", stepLabel);
  else node.removeAttribute("aria-valuetext");
  if (changed) {
    node.replaceChildren();
    for (let i = 0; i < (kind === "steps" ? 4 : 1); i++) node.append(document.createElement("span"));
  }
  if (percent !== undefined) (node.firstElementChild as HTMLElement).style.transform = `scaleX(${percent / 100})`;
  else if (step) Array.from(node.children).forEach((segment, i) => {
    segment.className = i + 1 === step ? "current" : i < step ? "past" : "";
  });
}
