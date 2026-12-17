import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TerminalCommand } from "../../../desktop/src/terminal-shared";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { useTerminalStore } from "../terminalSessions";
import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useDockEngine } from "../dock/DockContext";
import "./commandBlock.css";

export function commandShell(language: string): TerminalCommand["shell"] | undefined {
  switch (language.toLowerCase()) {
    case "bash": return "bash";
    case "sh": return "sh";
    case "zsh": return "zsh";
    case "pwsh": case "powershell": case "ps1": return "powershell";
    default: return undefined;
  }
}

type CommandExecution = { run(command: TerminalCommand): Promise<void>; unavailable?: string | undefined; terminalAllowed?: boolean };
export const CommandExecutionContext = createContext<CommandExecution | undefined>(undefined);

export function CommandBlockProvider({ workspaceId, sessionId, conversationId, terminalAllowed = true, children }: {
  workspaceId: string | undefined; sessionId: string | undefined; conversationId: string | undefined; terminalAllowed?: boolean; children: ReactNode;
}) {
  const store = useTerminalStore(), target = useExecutionTarget(), dock = useDockEngine();
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const remote = target.inventory.statuses.find(status => status.id === target.id);
  const unavailable = !store.api ? zh ? "仅桌面端支持执行命令" : "Run commands in the desktop app"
    : !workspaceId ? zh ? "请先打开工作区" : "Open a workspace first"
    : target.id && (remote?.state !== "connected" || remote.operation) ? zh ? "请先连接 SSH 工作区" : "Connect the SSH workspace first" : undefined;
  const value = useMemo<CommandExecution>(() => ({ unavailable, terminalAllowed, run: async command => {
    await store.create(target.id, workspaceId, sessionId, conversationId, command);
    dock.store.dispatch({ type: "open", panel: "terminal" });
  } }), [store, target.id, workspaceId, sessionId, conversationId, dock.store, unavailable, terminalAllowed]);
  return <CommandExecutionContext.Provider value={value}>{children}</CommandExecutionContext.Provider>;
}

export function CommandBlock({ language, text, streaming }: {
  language: string; text: string; streaming: boolean;
}) {
  const execution = useContext(CommandExecutionContext), { preview, marks } = usePreviewMode();
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const [starting, setStarting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const launching = useRef(false);
  useEffect(() => { setNotice(null); }, [text, language]);
  const reason = streaming ? zh ? "等待命令块输出完成" : "Waiting for the command block"
    : !text.trim() ? zh ? "命令为空" : "Empty command"
    : preview ? undefined : execution?.unavailable ?? (!execution ? zh ? "请在对话中执行命令" : "Run commands from a conversation" : undefined);
  const terminalAllowed = execution?.terminalAllowed !== false;
  const runLabel = starting ? zh ? "正在启动…" : "Starting…" : zh ? "在终端执行" : "Run in terminal";
  async function run() {
    if (launching.current || reason) return;
    if (preview) { if (marks) setNotice(""); return; }
    launching.current = true; setStarting(true); setNotice(null);
    try { await execution!.run({ shell: commandShell(language)!, text }); }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
    finally { launching.current = false; setStarting(false); }
  }
  if (!terminalAllowed) return null;
  return <>
    {preview && marks && <span className="md-command-demo">{zh ? "演示" : "Demo"}</span>}
    <button type="button" className="md-command-run icon-btn" aria-label={runLabel} data-tip={reason ?? runLabel}
      disabled={starting || !!reason} onClick={() => void run()}>
      {starting ? <span className="spinner" /> : <Icon name="play" />}
    </button>
    {notice !== null && <span className="md-command-notice" role="status">
      {notice || (zh ? "演示：命令将在底部终端执行" : "Demo: commands run in the terminal below")}
    </span>}
  </>;
}
