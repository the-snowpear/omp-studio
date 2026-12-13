import { useLayoutEffect, useRef } from "react";
import type { Root } from "react-dom/client";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { EditorView, basicSetup } from "codemirror";
import { DockPanel, DockProvider } from "./dock/DockContext";
import { DockFloatingLayer } from "./dock/DockRegions";
import { DockStore } from "./dock/store";
import { WorkbenchWindows } from "./dock/windows";
import { WORKBENCH_PANELS } from "./panels/registry";

function Content({ kind }: { kind: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const parent = ref.current!;
    if (kind === "files") {
      const view = new EditorView({ doc: "const line = 42;\n".repeat(500), extensions: [basicSetup], parent });
      return () => view.destroy();
    }
    if (kind === "terminal") {
      const terminal = new Terminal({ cols: 46, rows: 14 });
      terminal.open(parent);
      terminal.write("workbench performance\r\n".repeat(100));
      return () => terminal.dispose();
    }
    const timer = setInterval(() => { parent.append("streaming conversation "); }, 32);
    return () => clearInterval(timer);
  }, [kind]);
  return <div ref={ref} data-perf-content={kind} style={{ height: "100%", overflow: "auto" }} />;
}

const frame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
type Loaf = PerformanceEntry & { scripts: { forcedStyleAndLayoutDuration: number }[] };

/** Production harness only. Synthetic text stream, real xterm + CodeMirror surfaces. */
export async function benchmarkDrag(root: Root, crossing: boolean) {
  const store = new DockStore(null);
  store.bindWindows(new WorkbenchWindows(), "perf", "Perf");
  const ids = ["agents", "files", "terminal"] as const;
  ids.forEach((id, index) => store.floatPanels([id], undefined, { x: 70 + 420 * index, y: 120 + index * 60, width: 400, height: 330 }));
  root.render(<DockProvider store={store} definitions={WORKBENCH_PANELS}>
    <div data-dock-workbench data-conversation-canvas data-conversation-document="perf" style={{ position: "fixed", inset: 0 }}>
      <div className="adaptive-workbench" style={{ height: "100%" }} />
      {ids.map(id => <DockPanel key={id} id={id}><Content kind={id} /></DockPanel>)}
      <DockFloatingLayer />
    </div>
  </DockProvider>);
  const deadline = performance.now() + 5000;
  while (document.querySelectorAll("[data-perf-content]").length !== 3) {
    if (performance.now() > deadline) throw Error("Missing drag fixture");
    await frame();
  }
  for (let i = 0; i < 20; i++) await frame();
  const title = document.querySelector<HTMLElement>("[data-dock-float] .dock-float-titlebar")!;
  const rect = title.getBoundingClientRect();
  const emit = (type: string, x: number, y: number) => title.dispatchEvent(new PointerEvent(type, {
    bubbles: true, cancelable: true, pointerId: 41, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y,
  }));
  const entries: Loaf[] = [];
  const observer = new PerformanceObserver(list => entries.push(...list.getEntries() as Loaf[]));
  observer.observe({ type: "long-animation-frame" });
  const intervals: number[] = [];
  const start = await frame();
  let last = start;
  const x = rect.left + 110, y = rect.top + 16;
  emit("pointerdown", x, y);
  while (last - start < 3000) {
    const phase = (last - start) * Math.PI / 750;
    emit("pointermove", x + (1 - Math.cos(phase)) * (crossing ? (innerWidth - x - 4) / 2 : 100), y + (1 - Math.cos(phase * 2)) * (crossing ? 120 : 60));
    const now = await frame();
    intervals.push(now - last);
    last = now;
  }
  if (!document.body.classList.contains("dock-dragging")) throw Error("Drag did not start");
  emit("pointerup", x, y);
  await frame(); await frame();
  observer.disconnect();
  intervals.sort((a, b) => a - b);
  return { crossing, frames: intervals.length, p95Ms: intervals[Math.floor(intervals.length * .95)],
    loaf: entries.length, forcedMs: entries.flatMap(entry => entry.scripts).reduce((sum, script) => sum + script.forcedStyleAndLayoutDuration, 0) };
}
