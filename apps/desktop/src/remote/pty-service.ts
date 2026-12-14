import { createNodePtySpawner, type PtySpawnOptions } from "../terminal-pty.js";

// The sole parent is the authenticated SSH/WSL connection manager. No
// Renderer port or caller-supplied executable ever crosses this boundary.
const port = process.parentPort;
port.once("message", ({ data }) => {
  try {
    const terminal = createNodePtySpawner(true).spawn(data as PtySpawnOptions);
    port.postMessage({ kind: "ready" });
    terminal.onData(text => port.postMessage({ kind: "data", text }));
    terminal.onExit(info => { port.postMessage({ kind: "exit", info }); process.exit(0); });
    port.on("message", ({ data: command }) => {
      switch (command.kind) {
        case "write": terminal.write(command.text); break;
        case "resize": terminal.resize(command.cols, command.rows); break;
        case "kill": terminal.kill(); break;
        case "pause": terminal.pause?.(); break;
        case "resume": terminal.resume?.(); break;
      }
    });
  } catch (error) {
    port.postMessage({ kind: "error", error: String(error) });
    process.exit(1);
  }
});
