import { useConversationOwner, useOwnerState, useSessionLifetime } from "./conversationWorkspace/SessionSurface";
import { useEffect, useMemo, useRef, useState } from "react";
import { DialogText } from "./composer/DialogFiles";
import { ExtensionSearchCard } from "./deck/ExtensionSearchCard";
import type { ClientInteraction, InteractionResponseValue, StudioClient } from "@omp-studio/client-contract";
import { ApprovalCard } from "./deck/ApprovalCard";
import { InteractionFailure, type InteractionFailureDetail } from "./deck/InteractionFailure";
import { AskActions, AskBody, AskHead } from "./deck/AskCard";
import { ASK_GENIE_MS } from "./deck/askGenie";
import { motionReduced } from "./motion";
import { approvalFromInteraction } from "./deck/approvalContent";
import {
  askAnswered,
  askToDeckView,
  NO_ASK_ANSWER,
  nextPicked,
  initialAskAnswer,
  patchAskAnswer,
  selectToAskView,
  submitAskValue,
  submitSelectValue,
} from "./deck/askContent";
import { QueuedDeck, type QueuedAskItem, type QueuedDeckItem } from "./deck/QueuedDeck";
import { PromptHead, type DeckQueue } from "./deck/PromptHead";
import type { DeckAskAnswer } from "./deck/types";
import { closeFormSession, useFormInteractionLifecycle, useFormSession, type FormInteraction, type ReadInteractionForm } from "./deck/FormSession";
import { FormCard } from "./deck/FormCard";
import { QuestionHeightHandle } from "./deck/QuestionHeightHandle";
import { isZh, useI18n } from "./i18n/I18nContext";

export type { DeckQueue } from "./deck/PromptHead";
export { PromptHead, QueueNav } from "./deck/PromptHead";

export type ExternalApprovalResolution = {
  readonly by: "extension";
  readonly toolCallId: string;
  readonly parentToolCallId?: string;
  readonly toolName?: string;
  readonly approved?: boolean;
  readonly interactionId?: string;
  readonly leaseGeneration?: number;
};

function externalApprovalMatches(interaction: ClientInteraction | null, resolution: ExternalApprovalResolution | null | undefined): boolean {
  if (interaction?.kind !== "approval" || !resolution) return false;
  if (resolution.interactionId !== undefined && resolution.interactionId !== interaction.interactionId) return false;
  if (resolution.leaseGeneration !== undefined && resolution.leaseGeneration !== interaction.leaseGeneration) return false;
  return interaction.detail.toolCallId === resolution.toolCallId
    && (resolution.parentToolCallId === undefined || interaction.detail.parentToolCallId === resolution.parentToolCallId);
}

export type InteractionCaption = {
  readonly title: string;
  readonly description?: string;
  readonly meta?: string;
};

export function InteractionPrompt({ client, interaction, onRespond, onRefresh, disabled, caption, demo, queue, readForm }: {
  client?: StudioClient | undefined;
  interaction: ClientInteraction;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  onRefresh?: (() => Promise<unknown>) | undefined;
  disabled?: boolean;
  caption?: InteractionCaption;
  demo?: boolean;
  queue?: DeckQueue;
  readForm?: ReadInteractionForm | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [text, setText] = useState(interaction.kind === "editor" ? (interaction.content ?? "") : "");
  const [answer, setAnswer] = useState<DeckAskAnswer>(NO_ASK_ANSWER);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<InteractionFailureDetail | null>(null);
  const identity = `${interaction.interactionId}:${interaction.leaseGeneration}`;
  const currentIdentity = useRef(identity); currentIdentity.current = identity;
  const responding = useRef<string | null>(null);
  useEffect(() => {
    if (interaction.kind === "editor") setText(interaction.content ?? "");
    else setText("");
    setAnswer(interaction.kind === "select" ? initialAskAnswer(selectToAskView(interaction).question) : NO_ASK_ANSWER);
    setSubmitError(null); setSubmitting(false); responding.current = null;
  }, [interaction.interactionId, interaction.leaseGeneration]); // eslint-disable-line react-hooks/exhaustive-deps
  const busy = disabled || submitting;
  const respond = async (decision: "submit" | "cancel", value?: InteractionResponseValue) => {
    if (busy || responding.current === identity) return;
    responding.current = identity;
    setSubmitting(true); setSubmitError(null);
    try {
      const accepted = decision === "cancel" ? await onRespond(decision) : await onRespond(decision, value);
      if (currentIdentity.current === identity && accepted === false) setSubmitError({});
    } catch (cause) {
      if (currentIdentity.current === identity) setSubmitError({ cause });
    } finally {
      if (currentIdentity.current === identity) { setSubmitting(false); responding.current = null; }
    }
  };
  const submit = (value?: InteractionResponseValue) => respond("submit", value);
  const cancel = () => respond("cancel");
  const refresh = async () => {
    if (submitting || !onRefresh) return;
    setSubmitting(true);
    try {
      await onRefresh();
      if (currentIdentity.current === identity) setSubmitError(null);
    } catch (cause) {
      if (currentIdentity.current === identity) setSubmitError({ cause });
    } finally {
      if (currentIdentity.current === identity) setSubmitting(false);
    }
  };
  const retryNote = submitError ? <InteractionFailure failure={submitError} onRefresh={onRefresh ? () => { void refresh(); } : undefined} refreshing={submitting} /> : null;
  if (interaction.kind === "form") return <LiveFormPrompt interaction={interaction} readForm={readForm} onRespond={onRespond} disabled={busy} caption={caption} demo={demo} queue={queue} />;
  if (interaction.kind === "confirm") {
    return (
      <div className="approval-card">
        <PromptHead icon="alert" title={interaction.title || (zh ? "确认" : "Confirm")} {...(demo === true ? { demo: true } : {})} {...(caption?.meta ? { meta: caption.meta } : {})} {...(queue ? { queue } : {})} />
        <div className="approval-body">{interaction.message}</div>
        {retryNote}
        <div className="dk-actions">
          <button className="btn lg outline" disabled={busy} onClick={cancel}>{zh ? "取消" : "Cancel"}</button>
          <button className="btn lg primary" disabled={busy} onClick={() => submit(true)}>{zh ? "确认" : "Confirm"}</button>
        </div>
      </div>
    );
  }
  if (interaction.kind === "select") {
    if (interaction.search && client) {
      return <ExtensionSearchCard key={identity} client={client} interaction={interaction} search={interaction.search}
        disabled={busy} retryNote={retryNote} onSelect={submit} onCancel={cancel} demo={!!demo}
        {...(caption?.meta && { meta: caption.meta })} {...(queue && { queue })} />;
    }
    const view = selectToAskView(interaction, zh);
    const pick = (label: string) => {
      if (busy) return;
      setAnswer(previous => patchAskAnswer(view.question, previous, { picked: nextPicked(view.question, previous.picked, label) }));
    };
    const send = () => {
      const value = submitSelectValue(view, answer, interaction.multiple);
      if (value === undefined) return;
      submit(value);
    };
    return (
      <div className="ask-card">
        <QuestionHeightHandle />
        <AskHead
          {...(demo === true ? { demo: true } : {})}
          {...(caption?.meta ? { meta: caption.meta } : {})}
          {...(queue ? { queue } : {})}
          headers={[]}
          onJump={() => undefined}
        />
        <AskBody
          question={view.question}
          answer={answer}
          {...(busy ? { disabled: true } : {})}
          onPick={pick}
          {...(view.question.toggleList ? { onChoose: (label: string) => { const id = view.idByLabel[label]; if (id !== undefined) submit(id); } } : {})}
          onCustom={custom => setAnswer(previous => patchAskAnswer(view.question, previous, { custom }))}
          onSubmit={send}
        />
        {retryNote}
        <AskActions
          {...(busy ? { disabled: true } : {})}
          canSubmit={askAnswered(answer)}
          onCancel={cancel}
          onSubmit={send}
        />
      </div>
    );
  }
  if (interaction.kind === "input") {
    return (
      <div className="ask-card">
        <QuestionHeightHandle />
        <PromptHead icon="pencil" title={interaction.title || (zh ? "输入" : "Input")} {...(demo === true ? { demo: true } : {})} {...(caption?.meta ? { meta: caption.meta } : {})} {...(queue ? { queue } : {})} />
        <div className="ask-body">
          {interaction.riskAcknowledgement && <p className="model-native-warning">{zh ? "登录前请阅读上面的风险说明，并输入 yes 确认。" : "Review the sign-in risk above and type yes to continue."}</p>}
          <DialogText as="input" paths={!interaction.secret && !interaction.riskAcknowledgement} className="input dk-input" value={text} onText={setText} disabled={busy} placeholder={interaction.placeholder ?? (zh ? "输入回答" : "Response")} type={interaction.secret ? "password" : "text"} />
        </div>
        {retryNote}
        <AskActions {...(busy ? { disabled: true } : {})} canSubmit={interaction.riskAcknowledgement ? text.trim().toLowerCase() === "yes" : text.trim().length > 0} onCancel={cancel} onSubmit={() => submit(text)} />
      </div>
    );
  }
  if (interaction.kind === "editor") {
    return (
      <div className="ask-card">
        <QuestionHeightHandle />
        <PromptHead icon="pencil" title={interaction.title || (zh ? "编辑" : "Edit")} {...(demo === true ? { demo: true } : {})} {...(caption?.meta ? { meta: caption.meta } : {})} {...(queue ? { queue } : {})} />
        <div className="ask-body">
          {interaction.language ? <p className="muted small">{interaction.language}</p> : null}
          <DialogText as="textarea"
            className="editor-input"
            rows={6}
            value={text}
            onText={setText}
            disabled={busy}
            aria-label={interaction.title || (zh ? "编辑内容" : "Edit content")}
          />
        </div>
        {retryNote}
        <AskActions {...(busy ? { disabled: true } : {})} canSubmit={true} onCancel={cancel} onSubmit={() => submit(text)} />
      </div>
    );
  }
  if (interaction.kind === "ask") {
    return (
      <LiveAskQueue
        interaction={interaction}
        onRespond={onRespond}
        disabled={busy}
      />
    );
  }
  if (interaction.kind !== "approval") return null;
  const view = approvalFromInteraction(interaction, zh);
  return (
    <ApprovalCard
      view={view}
      {...(demo === true ? { demo: true } : {})}
      {...(caption?.meta ? { meta: caption.meta } : {})}
      {...(busy ? { disabled: true } : {})}
      submitError={retryNote}
      onAllow={() => submit(view.configuration ? "once" : true)}
      onAlways={() => { if (view.configuration || view.session !== undefined) submit("session"); }}
      onGrant={(scope, always) => submit({ grant: scope, always })}
      onDeny={cancel}
    />
  );
}

function askItemsFrom(interaction: Extract<ClientInteraction, { kind: "ask" | "select" }>, zh = isZh()): readonly QueuedDeckItem[] {
  if (interaction.kind === "ask") return askToDeckView(interaction).items;
  const view = selectToAskView(interaction, zh);
  return [{ kind: "ask", id: view.question.id, question: view.question }];
}

function LiveAskQueue({
  interaction,
  onRespond,
  disabled,
  leaving,
  partialAsk,
}: {
  interaction: Extract<ClientInteraction, { kind: "ask" | "select" }>;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  disabled: boolean;
  leaving?: boolean;
  partialAsk?: { current: InteractionResponseValue | undefined } | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const items = askItemsFrom(interaction, zh);
  const answersRef = useRef<Record<string, DeckAskAnswer>>({});
  const outcomesRef = useRef<Record<string, "submit" | "cancel">>({});
  const [submitError, setSubmitError] = useState(false);

  const finishIfComplete = async (): Promise<boolean> => {
    if (items.some((item) => outcomesRef.current[item.id] === undefined)) return true;
    const allCancel = items.every((item) => outcomesRef.current[item.id] === "cancel");
    if (allCancel) {
      const result = await Promise.resolve(onRespond("cancel"));
      return result !== false;
    }
    const value = liveAskValue(interaction, answersRef.current, zh);
    if (value === undefined) return false;
    const result = await Promise.resolve(onRespond("submit", value));
    return result !== false;
  };

  const settle = async (item: QueuedAskItem, reason: "submit" | "cancel", answer?: DeckAskAnswer): Promise<boolean> => {
    if (reason === "submit") answersRef.current[item.id] = answer ?? NO_ASK_ANSWER;
    else answersRef.current[item.id] = NO_ASK_ANSWER;
    outcomesRef.current[item.id] = reason;
    let ok: boolean;
    try {
      ok = await finishIfComplete();
    } catch {
      ok = false;
    }
    if (!ok) {
      delete outcomesRef.current[item.id];
      setSubmitError(true);
      return false;
    }
    setSubmitError(false);
    return true;
  };

  return (
    <QueuedDeck
      items={items}
      readAskDraft={partialAsk ? draft => { partialAsk.current = liveAskValue(interaction, { ...answersRef.current, ...draft }, zh); } : undefined}
      regionLabel={zh ? "待处理的审批与提问" : "Pending approvals & questions"}
      {...(disabled ? { disabled: true } : {})}
      {...(submitError ? { submitError: true } : {})}
      {...(leaving === true ? { leaving: true } : {})}
      onAskSubmit={(item, answer) => settle(item, "submit", answer)}
      onAskCancel={(item) => settle(item, "cancel")}
    />
  );
}

function liveAskValue(
  interaction: Extract<ClientInteraction, { kind: "ask" | "select" }>,
  answers: Readonly<Record<string, DeckAskAnswer>>,
  zh = isZh(),
): InteractionResponseValue | undefined {
  if (interaction.kind === "ask") return submitAskValue(interaction.questions, answers);
  const view = selectToAskView(interaction, zh);
  return submitSelectValue(view, answers[view.question.id] ?? NO_ASK_ANSWER, interaction.multiple);
}

export function InteractionDeck({ client, interaction, onRespond, onRefresh, disabled, leaving, readForm, partialAsk, externalResolution, visible = true }: {
  client?: StudioClient;
  visible?: boolean;
  interaction: ClientInteraction | null;
  externalResolution?: ExternalApprovalResolution | null | undefined;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  onRefresh?: (() => Promise<unknown>) | undefined;
  disabled: boolean;
  leaving?: boolean;
  readForm?: ReadInteractionForm | undefined;
  partialAsk?: { current: InteractionResponseValue | undefined } | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  useFormInteractionLifecycle(interaction);
  useEffect(() => { if (interaction?.kind === "form" && leaving) closeFormSession(interaction); }, [interaction?.interactionId, interaction?.leaseGeneration, leaving]);
  const owner = useConversationOwner();
  const { scope } = useSessionLifetime();
  const [notice, setNotice] = useOwnerState<ExternalApprovalResolution | null>(scope, externalResolution ?? null);
  useEffect(() => { if (externalResolution) setNotice(externalResolution); }, [externalResolution]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [notice]);
  const resolutionNotice = notice ? <p className="tc-note" role="status" aria-live="polite" data-tool-call-id={notice.toolCallId} data-parent-tool-call-id={notice.parentToolCallId}>
    {notice.approved === true ? (zh ? "已由外部扩展批准" : "Approved by external extension")
      : notice.approved === false ? (zh ? "已由外部扩展拒绝" : "Denied by external extension")
        : (zh ? "已由外部扩展处理" : "Resolved by external extension")}
  </p> : null;
  if (interaction?.kind === "form") return <>{resolutionNotice}<LiveFormQueue key={`${owner}:${interaction.interactionId}:${interaction.leaseGeneration}`} interaction={interaction} onRespond={onRespond} readForm={readForm} disabled={disabled} {...(leaving === undefined ? {} : { leaving })} /></>;
  if (interaction === null || externalApprovalMatches(interaction, externalResolution)) {
    return <>{resolutionNotice}<div className="deck" role="region" aria-label={zh ? "待处理的审批与提问" : "Pending approvals & questions"} /></>;
  }
  // A hidden workbench stays mounted beneath secondary pages. Only the visible chooser owns the search cursor.
  if (interaction.kind === "select" && interaction.search && (!visible || leaving)) return null;
  if (interaction.kind === "ask" || (interaction.kind === "select" && !interaction.search)) {
    return (
      <>{resolutionNotice}<LiveAskQueue partialAsk={partialAsk}
        key={`${owner}:${interaction.interactionId}:${interaction.leaseGeneration}`}
        interaction={interaction}
        onRespond={onRespond}
        disabled={disabled}
        {...(leaving === true ? { leaving: true } : {})}
      /></>
    );
  }
  return (
    <>{resolutionNotice}<PromptDeckShell client={client} key={`${owner}:${interaction.interactionId}:${interaction.leaseGeneration}`} interaction={interaction} onRespond={onRespond} onRefresh={onRefresh} disabled={disabled} leaving={leaving === true} /></>
  );
}

function LiveFormPrompt({ interaction, readForm, onRespond, disabled, caption, demo, queue }: {
  interaction: FormInteraction;
  readForm?: ReadInteractionForm | undefined;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  disabled?: boolean | undefined;
  caption?: InteractionCaption | undefined;
  demo?: boolean | undefined;
  queue?: DeckQueue | undefined;
}) {
  const session = useFormSession(interaction, readForm);
  return <FormCard session={session} title={caption?.title ?? interaction.title} summary={interaction.summary} meta={caption?.meta} demo={demo} queue={queue} disabled={disabled} onRespond={onRespond} />;
}

function LiveFormQueue({ interaction, readForm, onRespond, disabled, leaving }: {
  interaction: FormInteraction;
  readForm?: ReadInteractionForm | undefined;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  disabled: boolean;
  leaving?: boolean | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const session = useFormSession(interaction, readForm);
  const { interactionId, title, summary } = interaction;
  const items = useMemo<readonly QueuedDeckItem[]>(() => [{ kind: "form", id: interactionId, title, summary, session }], [interactionId, title, summary, session]);
  return <QueuedDeck items={items} regionLabel={zh ? "待处理的审批与提问" : "Pending approvals & questions"} disabled={disabled} {...(leaving === undefined ? {} : { leaving })} onFormRespond={(_item, decision, value) => onRespond(decision, value)} />;
}

function PromptDeckShell({
  client,
  interaction,
  onRespond,
  onRefresh,
  disabled,
  leaving,
}: {
  client?: StudioClient | undefined;
  interaction: ClientInteraction;
  onRespond: (decision: "submit" | "cancel", value?: InteractionResponseValue) => void | Promise<boolean>;
  onRefresh?: (() => Promise<unknown>) | undefined;
  disabled: boolean;
  leaving: boolean;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [enter, setEnter] = useState(() => !motionReduced());
  useEffect(() => {
    if (motionReduced()) {
      setEnter(false);
      return;
    }
    setEnter(true);
    const timer = window.setTimeout(() => setEnter(false), ASK_GENIE_MS);
    return () => window.clearTimeout(timer);
  }, [interaction.interactionId]);
  const askLike = interaction.kind === "input" || interaction.kind === "editor" || interaction.kind === "select";
  const askEnter = askLike && enter && !leaving;
  const askLeave = askLike && leaving;
  return (
    <div
      className={`deck active preview-queue${askLike ? " is-ask" : ""}${askEnter ? " is-ask-enter" : ""}${askLeave ? " is-ask-leave" : ""}`}
      role="region"
      aria-label={zh ? "待处理的审批与提问" : "Pending approvals & questions"}
      aria-live="polite"
    >
      <div className="deck-card">
        <div className="dk-stage">
          <InteractionPrompt client={client} interaction={interaction} onRespond={onRespond} onRefresh={onRefresh} disabled={disabled || leaving} />
        </div>
      </div>
    </div>
  );
}
