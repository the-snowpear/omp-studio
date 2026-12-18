import type { CommandName, OperatorInvokeOutcome, PromptImageInput, PromptTextInput, StudioClient, ThreadId } from "@omp-studio/client-contract";
import { submitPromptWithImages } from "./promptImages";
import { recordCommandUse } from "./commandFrecency";
import { bindSlashTypedCommand, hasAvailableBuiltin, isDestructiveMemoryClear, isSessionModeCommand, resolveSlashExecute, type SlashNativeUi, type StudioSlashCommand } from "./commands";
import { selectiveCommitHandoff, type SelectiveCommitIntent } from "../commit/commitIntent";
import { waitReceipt } from "../hostError";

type BoundSlashCommand = { readonly name: CommandName; readonly input: Record<string, unknown> };

export type SlashExecution = {
  readonly client: StudioClient;
  readonly preview: boolean;
  readonly sessionId?: string | undefined;
  readonly zh: boolean;
  readonly threadId?: ThreadId | undefined;
  readonly images?: readonly PromptImageInput[] | undefined;
  readonly commandPrompt?: {
    input: PromptTextInput;
    streamingBehavior: "steer" | "followUp";
    session: () => string | undefined;
  };
  readonly onConfirmDestructive: (command: StudioSlashCommand, args: string) => boolean;
  readonly onUnavailable: (command: StudioSlashCommand) => void;
  readonly onNativeUi: (ui: SlashNativeUi, args?: string) => void;
  readonly onBtw: (question: string, command: StudioSlashCommand, args: string, images?: readonly PromptImageInput[] | undefined) => Promise<boolean>;
  readonly onPreview: (command: StudioSlashCommand, args: string) => Promise<boolean> | boolean;
  readonly onTyped: (command: BoundSlashCommand) => Promise<boolean>;
  readonly onSchedule?: (command: BoundSlashCommand) => Promise<boolean>;
  readonly onCommit: (intent: Omit<SelectiveCommitIntent, "key">) => void;
  readonly onPinCompleted: () => Promise<void> | void;
  readonly onCompactPending: (pending: boolean, token?: number) => number | void;
  readonly isCompactCancelled: (token?: number) => boolean;
  readonly onCompactCancelled: () => void;
  readonly onCompactComplete: (output: readonly string[]) => void;
  readonly onInvokeOutcome: (command: StudioSlashCommand, outcome: OperatorInvokeOutcome) => Promise<boolean> | boolean;
  readonly onInvokeError: (command: StudioSlashCommand, error: unknown) => void;
  readonly onBindError: (message: string) => void;
  readonly prepareSession?: () => Promise<string | void>;
  readonly fromUnboundDraft?: boolean;
};

/** One slash dispatch and domain-completion pipeline for Composer and the Capabilities catalog. */
export async function executeSlashCommand(command: StudioSlashCommand, args: string, context: SlashExecution): Promise<boolean> {
  // Local files remain available even while the Runtime is waiting for input.
  if (command.ui === "local-files") { context.onNativeUi("local-files", args.trim()); return true; }
  // OMP v19.5.0: `/move` (alias `/cd`) opens the folder picker, `/handoff --local`
  // the editable local hand-off, `/perf [days]` the perf tab; all carry their args.
  if (command.ui === "session-move" || command.ui === "perf-diagnostics") { context.onNativeUi(command.ui, args.trim()); return true; }
  if (command.name === "handoff" && /^--local(?:\s|$)/u.test(args.trim())) { context.onNativeUi("local-handoff", args.trim().replace(/^--local\s*/u, "")); return true; }
  if (command.availability === "disabled") {
    context.onUnavailable(command);
    return false;
  }
  recordCommandUse(command.name);
  const destructive = command.risk === "destructive" || isDestructiveMemoryClear(command, args);
  if (destructive && !context.preview && !context.onConfirmDestructive(command, args)) return false;
  const execute = resolveSlashExecute(command, args, context.zh);
  if (execute.kind === "none") return false;
  if (execute.kind === "error") { context.onBindError(execute.error); return false; }
  const coldMode = context.fromUnboundDraft && isSessionModeCommand(command);
  if (coldMode && (execute.kind !== "typed" || execute.name !== command.typed?.name)) {
    context.onBindError(context.zh ? "此操作需要会话中已有的目标。" : "This action requires an existing goal in a session.");
    return false;
  }
  if (execute.kind === "native-ui") {
    const forward = ["scheduled-prompts", "wrapped", "conversation-copy", "conversation-open", "annotations"].includes(execute.ui);
    context.onNativeUi(execute.ui, forward ? args.trim() : undefined);
    return true;
  }
  if (command.side && execute.kind === "invoke") {
    if (!context.preview) await context.prepareSession?.();
    return context.onBtw(`/${command.name}${args ? ` ${args}` : ""}`, command, args, context.images);
  }
  if (execute.kind === "typed" && execute.name === "btw.ask") {
    const question = typeof execute.input.question === "string" ? execute.input.question : args.trim();
    if (!context.preview && question.length > 0) await context.prepareSession?.();
    return context.onBtw(question, command, args, context.images);
  }
  if (execute.kind === "typed" && execute.name.startsWith("session.schedule.") && context.onSchedule) {
    const sessionId = context.preview ? context.sessionId : await context.prepareSession?.() ?? context.sessionId;
    return context.onSchedule({ ...execute, input: { ...execute.input, sessionId } });
  }
  if (context.preview) {
    if (execute.kind === "invoke" && execute.commandId === "builtin.commit") {
      context.onCommit(args.trim() ? { instructions: args.trim() } : {});
      return true;
    }
    return context.onPreview(command, args);
  }
  if (execute.kind === "typed") {
    const bound = bindSlashTypedCommand(
      execute,
      context.threadId === undefined ? {} : { threadId: context.threadId },
      context.zh,
    );
    if (!bound.ok) { context.onBindError(bound.error); return false; }
    const sessionId = await context.prepareSession?.() ?? context.sessionId;
    if (coldMode) {
      // The cold menu is an intent, not a grant from the newly attached Runtime.
      const [manifest, capabilities] = await Promise.all([
        context.client.query("commands.getManifest", {}), context.client.query("capabilities.get", {}),
      ]);
      if (!hasAvailableBuiltin(manifest, command) || !capabilities.capabilities.some(entry => entry.id === bound.name && entry.grade !== "unavailable")) {
        context.onUnavailable(command);
        return false;
      }
    }
    if (bound.name === "secrets.session.remove" || bound.name.startsWith("session.schedule.") || bound.name.startsWith("session.sampling.")) {
      return context.onTyped({ name: bound.name, input: { ...bound.input, sessionId } });
    }
    return context.onTyped(bound);
  }
  const sessionId = await context.prepareSession?.() ?? context.sessionId;
  const compacting = execute.commandId === "builtin.compact";
  const compactToken = compacting ? context.onCompactPending(true) : undefined;
  const token = typeof compactToken === "number" ? compactToken : undefined;
  try {
    const prompt = context.commandPrompt;
    const handle = prompt
      ? await submitPromptWithImages(context.client, prompt.input, prompt.session, context.zh, input => {
          if (!sessionId || prompt.session() !== sessionId)
            throw new Error(context.zh ? "输入准备期间已切换会话" : "The session changed while preparing input");
          return context.client.command("operator.invoke", {
            commandId: execute.commandId,
            prompt: {
              sessionId, richText: input.richText ?? [input.text], streamingBehavior: prompt.streamingBehavior,
              ...(input.images && { images: input.images }),
            },
          });
        })
      : await context.client.command("operator.invoke", {
          commandId: execute.commandId,
          ...(execute.arguments ? { arguments: execute.arguments } : {}),
        });
    const outcome = await waitReceipt<OperatorInvokeOutcome>(context.client, handle.requestId);
    if (compacting) {
      if (context.isCompactCancelled(token)) context.onCompactCancelled();
      else context.onCompactComplete(outcome.output);
      return true;
    }
    const commit = execute.commandId === "builtin.commit" ? selectiveCommitHandoff(outcome.result) : undefined;
    if (commit) { context.onCommit(commit); return true; }
    if (command.name === "pin") await context.onPinCompleted();
    return await context.onInvokeOutcome(command, outcome);
  } catch (error) {
    if (compacting && context.isCompactCancelled(token)) {
      context.onCompactCancelled();
      return true;
    }
    context.onInvokeError(command, error);
    return false;
  } finally {
    if (compacting) context.onCompactPending(false, token);
  }
}
