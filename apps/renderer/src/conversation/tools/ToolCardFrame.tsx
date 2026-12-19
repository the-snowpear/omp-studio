import { useCallback, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useInlineDocument, useTranscriptContent } from "../../content/TranscriptContent";
import { BlockExpansionActions } from "../../content/blocks/TruncatedBlockBar";
import type { BlockHydrationController } from "../../content/blocks/blockHydrationController";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { jsonString } from "../conversationViewModel";
import { useToolCardFollowScroll } from "../useToolCardFollowScroll";
import { CardActions, OpenCardDocument, ToolButton } from "./CardActions";
import { bashCommand, cardDocument, publicCardText } from "./cardText";
import { extractErrorSummary, type NormalizedToolEnvelope, type ToolBodyProps } from "./envelope";
import { usePreviewMode } from "../../preview/PreviewContext";
import { statusLabel } from "./registry";
import { TerminalDraft } from "./TerminalDraft";
import { ToolOutputMetaFooter } from "./ToolOutputMetaFooter";
import { durationText } from "./values";
import "./toolCards.css";

function ToolNotice({ env }: ToolBodyProps) {
  const { t } = useI18n();
  const [full, setFull] = useState(false);
  const declineNotice = env.decline;
  const cause = useMemo(() => extractErrorSummary(env, code => t("toolCard.exitCode", { code })), [env, t]);
  if (declineNotice?.kind === "user-refusal") return (
    <p className="tc-user-refusal" role="status"><Icon name="slash" extra="xs" />{t("toolInterceptor.denied")}</p>
  );
  if (declineNotice?.kind === "redirect") return (
    <aside className="tc-policy-notice" role="status" aria-label={t("toolInterceptor.redirect")}>
      <span className="tc-policy-icon" aria-hidden="true"><Icon name="steering" extra="sm" /></span>
      <div className="tc-policy-copy">
        <strong>{t("toolInterceptor.redirect")}</strong>
        <span className="tc-policy-swap">
          {declineNotice.suggestedTool ? <>
            <code className="is-from" aria-hidden="true" data-tip={t("toolInterceptor.originalTool", { tool: declineNotice.toolName })}>{declineNotice.toolName}</code>
            <Icon name="arrow-r" extra="xs" />
            <span className="sr-only">{t("toolInterceptor.originalTool", { tool: declineNotice.toolName })}</span>
          </> : null}
          <code className="is-to">{declineNotice.suggestedTool ?? declineNotice.toolName}</code>
        </span>
        {declineNotice.reason ? <p>{declineNotice.reason}</p> : null}
      </div>
    </aside>
  );
  if (!cause) return null;
  const long = cause.length > 92 || cause.includes("\n");
  const content = <><Icon name="alert-c" extra="sm" /><span>{cause}</span></>;
  return long ? <button type="button" className="tc-error-banner" aria-expanded={full}
    aria-label={t(full ? "toolCard.errorCollapse" : "toolCard.errorDetails")} onClick={() => setFull(!full)}>
    {content}<Icon name={full ? "chevron-u" : "chevron-d"} extra="xs" />
  </button> : <div className="tc-error-banner" role="status">{content}</div>;
}

export function toolDurationMs({ result }: NormalizedToolEnvelope): number | undefined {
  const value = result.wallTimeMs ?? result.durationMs ?? result.elapsedMs;
  return typeof value === "number" ? value : undefined;
}
export function toolDuration(env: NormalizedToolEnvelope) {
  return durationText(toolDurationMs(env)) ?? jsonString(env.result.dur);
}

function CardStatus({ env }: ToolBodyProps) {
  const { t, resolvedLanguage } = useI18n();
  const { preview, marks } = usePreviewMode();
  const { result, status, isLive, isError } = env;
  const time = isLive ? undefined : toolDuration(env);
  const code = env.kind === "bash" ? result.exitCode ?? result.exit : undefined;
  const label = env.argsPreview ? t("toolCard.generatingArgs")
    : result.timedOut ? t("toolCard.timeout") : !isLive && typeof code === "number" ? t("toolCard.exitCode", { code })
    : statusLabel(isError ? "failed" : status, resolvedLanguage === "zh");
  const tone = isError ? "error" : isLive ? "live" : status === "succeeded" && !result.timedOut ? "done" : "muted";
  const notes = Object.values(env.sanitizations ?? {});
  return <div className="tc-status">
    <span className="tc-state" data-tone={tone}><i aria-hidden="true" />{label}</span>
    {time && <span className="tc-dur">{time}</span>}
    {preview && marks && <span className="chip gray xs tc-demo">{t("common.demo")}</span>}
    {notes.some(note => note?.hasRedactions) && <span className="tc-safe"><Icon name="lock" extra="xs" />{t("toolCard.sanitized")}</span>}
    {notes.some(note => note?.mediaStripped) && <span className="tc-safe">{t("toolCard.mediaFiltered")}</span>}
    {notes.some(note => note?.unsupportedStripped) && <span className="tc-safe">{t("toolCard.unsupported")}</span>}
  </div>;
}

/** One vertical scroller. Observe the aggregate content box, never code lines. */
export function ToolViewport({ follow, children, className = "" }: {
  follow: boolean; children: ReactNode; className?: string;
}) {
  const { ref, onScroll } = useToolCardFollowScroll(follow);
  const active = !!children;
  const measure = useCallback(() => {
    const box = ref.current;
    if (!box) return;
    box.classList.toggle("is-overflowing", box.scrollHeight - box.clientHeight - box.scrollTop > 2);
  }, [ref]);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!active) return;
    const Observer = box?.ownerDocument.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    measure();
    if (!box || !Observer) return;
    const observer = new Observer(measure);
    observer.observe(box);
    if (box.firstElementChild) observer.observe(box.firstElementChild);
    return () => observer.disconnect();
  }, [ref, measure, follow, active]);
  return <div ref={ref} className={`tc-viewport ${className}${follow ? " is-live" : ""}`} data-live={follow ? "tail" : undefined}
    onScroll={event => { onScroll(event); measure(); }}>
    <div className="tc-content">{children}</div>
  </div>;
}

export function ToolCardFrame({ env, slots, children, follow }: ToolBodyProps & {
  slots: readonly BlockHydrationController[]; children: ReactNode; follow: boolean;
}) {
  const { t } = useI18n();
  const [raised, setRaised] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [editing, setEditing] = useState(false);
  const access = useTranscriptContent();
  const { openInline, window } = useInlineDocument(env.argsPreview);
  const copy = useCallback(() => env.argsPreview?.text ?? publicCardText(env), [env]);
  const command = env.kind === "bash" && env.argsComplete && !env.decline && env.projection !== "mcp-v1"
    ? bashCommand(env.args) : undefined;
  const fields = slots.filter(slot => slot.target);
  const open = () => {
    if (env.argsPreview) return openInline({ ...cardDocument(env, env.argsPreview.text), generatingArgs: true });
    const remote = fields.find(slot => slot.readable && slot.target?.location.part === "output")
      ?? fields.find(slot => slot.readable && slot.target?.location.part === "data")
      ?? fields.find(slot => slot.readable && slot.large);
    if (remote) return remote.open();
    openInline(cardDocument(env, copy()));
  };
  useLayoutEffect(() => setEditing(false), [access?.key, env.tool.itemId, env.tool.toolCallId, command]);
  return <OpenCardDocument.Provider value={open}>
    <section className={`tc-frame${raised ? " is-raised" : ""}${wrap ? " is-wrapped" : ""}`} data-tool-kind={env.kind}>
      <div className="tc-head">
        <CardStatus env={env} />
        <CardActions value={copy} raised={raised} setRaised={setRaised} open={open}>
          {command && <ToolButton icon="terminal" label={t("toolCard.draft")} pressed={editing}
            onClick={() => setEditing(!editing)}><span>{t("toolCard.shortDraft")}</span></ToolButton>}
          <ToolButton icon="wrap" pressed={wrap} label={t(wrap ? "content.noWrap" : "content.wrap")} onClick={() => setWrap(!wrap)} />
        </CardActions>
      </div>
      <ToolNotice env={env} />
      {env.argsPreview && (env.argsPreview.targetPath || env.argsPreview.truncated) && <div className="tc-args-context">
        {env.argsPreview.targetPath && <code title={env.argsPreview.targetPath}>{env.argsPreview.targetPath}</code>}
        {env.argsPreview.truncated && <span>{t("toolCard.argsTail")}</span>}
      </div>}
      {editing && command && <TerminalDraft initial={command} onClose={() => setEditing(false)} />}
      <ToolViewport follow={follow}>{children}</ToolViewport>
      <ToolOutputMetaFooter env={env}>{fields.length ? fields.map(slot =>
        <BlockExpansionActions key={slot.target!.location.part} controller={slot} publicField />) : null}</ToolOutputMetaFooter>
    </section>
    {window}
  </OpenCardDocument.Provider>;
}
