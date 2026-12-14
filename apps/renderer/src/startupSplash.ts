import { describeStartup, updateStartupMeter } from "./startupPresentation";
import { getStartupView, subscribeStartupView } from "./startupProgress";

export function bindStartupSplash() {
  const root = document.documentElement;
  const panel = document.querySelector<HTMLElement>(".boot-progress")!;
  const meter = panel.querySelector<HTMLElement>(".startup-meter")!;
  const details = panel.querySelector("details")!;
  const list = details.querySelector("ol")!;
  const status = document.querySelectorAll<HTMLElement>(".boot-status");
  const observer = new MutationObserver(render);
  const off = subscribeStartupView(render);
  let lastStage: string | undefined;
  let history: readonly string[] = [];
  let lastLanguage: boolean | undefined;
  const dispose = () => { observer.disconnect(); off(); };
  function text(selector: string, value: string) {
    const node = panel.querySelector(selector)!;
    if (node.textContent !== value) node.textContent = value;
  }
  function render() {
    const view = getStartupView();
    if (view.handedOff) { dispose(); return; }
    panel.hidden = !view.visible;
    if (panel.hidden) return;
    const zh = root.lang.startsWith("zh");
    const phase = describeStartup(view, zh);
    text(".boot-title", phase.title);
    text(".boot-step", phase.percent === undefined ? "" : phase.stepLabel);
    text(".boot-label", phase.label);
    text(".boot-value", phase.value);
    text(".boot-elapsed", phase.elapsed);
    meter.hidden = view.snapshot?.stage === "failed";
    if (!meter.hidden) updateStartupMeter(meter, phase.label, phase.stepLabel, phase.step, phase.percent);
    details.hidden = !phase.elapsed;
    const stages = view.snapshot?.history ?? [];
    if (lastStage !== phase.label || lastLanguage !== zh || stages.length !== history.length
      || stages.some((stage, index) => history[index] !== stage)) {
      lastLanguage = zh;
      lastStage = phase.label;
      history = stages;
      for (const node of status) {
        const message = describeStartup(view, node.lang === "zh").label;
        if (node.textContent !== message) node.textContent = message;
      }
      text(".boot-show", zh ? "查看步骤" : "Show steps");
      text(".boot-hide", zh ? "收起步骤" : "Hide steps");
      list.replaceChildren(...phase.details().map(item => {
        const li = document.createElement("li");
        li.textContent = item;
        return li;
      }));
      list.lastElementChild?.setAttribute("aria-current", "step");
    }
  }
  observer.observe(root, { attributes: true, attributeFilter: ["lang"] });
  render();
  return dispose;
}
