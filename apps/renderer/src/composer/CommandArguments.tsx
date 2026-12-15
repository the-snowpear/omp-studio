import { useRef, useState } from "react";
import { useI18n } from "../i18n";
import { LuxRise } from "../lux/LuxRise";
import type { StudioSlashCommand } from "./commands";
import { argumentProblem } from "./slashDraft";

export function CommandArguments({ command, onCancel, onRun }: {
  command: StudioSlashCommand;
  onCancel: () => void;
  onRun: (args: string) => Promise<boolean>;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const input = useRef<HTMLTextAreaElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const problem = argumentProblem(command, input.current?.value.trim() ?? "", zh);
  const run = async () => {
    if (busy || !input.current) return;
    const args = input.current.value.trim();
    if (argumentProblem(command, args, zh)) { setError(true); return; }
    setBusy(true);
    try {
      if (!await onRun(args)) setError(true);
    } finally {
      setBusy(false);
    }
  };
  return <div className="cm-mention cm-command cm-arguments" role="group" aria-label={"/" + command.name}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.nativeEvent.isComposing || event.keyCode === 229 || busy) return;
      if (event.key === "Escape") { event.preventDefault(); onCancel(); }
      if (event.target === input.current && event.key === "Enter" && !event.shiftKey) {
        event.preventDefault(); void run();
      }
    }}>
    <LuxRise tone="commands" />
    <div className="cm-mention-head">
      <strong className="cm-command-id">/{command.name}</strong>
      <span className="cm-mention-detail">{command.description}</span>
    </div>
    <textarea autoFocus ref={input} rows={2} readOnly={busy} aria-label={zh ? "指令参数" : "Command arguments"}
      placeholder={command.hint ?? (zh ? "输入参数…" : "Enter arguments…")} onChange={() => setError(false)} />
    <div className="cm-arguments-actions">
      {error && <span role="alert">{problem ?? (zh ? "未执行，参数已保留。" : "Not executed. Arguments kept.")}</span>}
      <button type="button" className="btn small ghost" disabled={busy} onClick={onCancel}>{zh ? "取消" : "Cancel"} <kbd>Esc</kbd></button>
      <button type="button" className="btn small primary" disabled={busy} onClick={() => void run()}>{zh ? "执行" : "Run"} <kbd>Enter</kbd></button>
    </div>
  </div>;
}
