import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import type { FormChoiceField, FormSpan, FormTextField, InteractionForm, InteractionFormBlock, InteractionFormCard, InteractionFormField } from "@omp-studio/studio-protocol";
import { spansText } from "@oh-my-pi/pi-tui/html-form/model";
import { OTHER_LABEL } from "@oh-my-pi/pi-tui/html-form/data";
import { videoTextDrop } from "./videoDrop";
import { DialogText } from "../composer/DialogFiles";
import { questionSummary } from "./askContent";
import { QuestionText } from "./QuestionText";
import { askImage } from "./AskImages";
import { AppSelect } from "../AppSelect";
import { SvgFigureImage } from "../graphics/SvgFigureImage";
import { LazyMermaid } from "../conversation/LazyMermaid";
import { useI18n } from "../i18n";
import { FormSession } from "./FormSession";
import type { FormPage } from "./formPages";
import { Icon } from "../icons";
import { StepNode } from "../conversation/StepRail";

/** Render native inline spans as text and fixed semantic tags, never Host HTML. */
export function FormSpans({ spans }: { spans: readonly FormSpan[] }) {
  return <>{spans.map((span, index) => span.style === "code" ? <code key={index}>{span.text}</code>
    : span.style === "strong" ? <strong key={index}>{span.text}</strong>
    : span.style === "em" ? <em key={index}>{span.text}</em>
    : span.style === "mark" ? <mark key={index}>{span.text}</mark> : <span key={index}>{span.text}</span>)}</>;
}

export function FormFields({ form, session, pages, current, disabled, jump }: {
  form: InteractionForm; session: FormSession; pages: FormPage[]; current: number; jump: (page: number) => void; disabled?: boolean | undefined;
}) {
  const fields = useMemo(() => new Map(form.fields.map(field => [field.id, field])), [form]);
  const locked = useSyncExternalStore(session.subscribeMeta, () => session.getMeta().phase !== "open", () => true);
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const stacked = pages.length > 1;
  useSyncExternalStore(session.subscribeMeta, () => session.getMeta().filled, () => 0);
  return <div className={`form-stack${stacked ? " is-stacked" : ""}`} role={stacked ? "navigation" : undefined} aria-label={zh ? "表单题组" : "Form sections"}>{pages.map((page, pageIndex) => {
    const open = pageIndex === current;
    const done = page.card ? session.getDraft(page.card.id).verdict !== undefined
      : page.fields.length > 0 && page.fields.every(field => session.isFieldFilled(field.id));
    return <div key={pageIndex} className={`form-stack-section${open ? " is-open" : ""}${done ? " is-done" : ""}`}>
    {stacked && <button type="button" className="form-stack-summary" data-tip={questionSummary(page.label)} aria-current={open ? "step" : undefined} aria-expanded={open} onClick={() => jump(pageIndex)}>
      <StepNode tone={open ? "active" : done ? "done" : "pending"} label={pageIndex + 1} />
      <span className="sr-only">{pageIndex + 1}</span>
      <span className="form-stack-title">{page.label || (zh ? `问题 ${pageIndex + 1}` : `Question ${pageIndex + 1}`)}</span>
      {!open ? <span className="form-stack-answers">{page.card
        ? <VerdictSummary card={page.card} session={session} />
        : page.fields.map(field => <FieldSummary key={field.id} field={field} session={session} />)}</span> : null}
      {!open && !done ? <span className="form-stack-pending">{zh ? "待回答" : "Unanswered"}</span> : null}
      <Icon name="chevron-r" extra="sm form-stack-chevron" />
    </button>}
    <div className="form-page" hidden={!open}>{page.sections.map((group, index) => {
    const content = group.blocks.map((block, at) => block.kind === "field" ? (
      <FormFieldView key={at} field={fields.get(block.fieldId)!} session={session} disabled={disabled || locked} />
    ) : page.card && block.kind === "text" && block.heading && at === 0
      ? <QuestionText key={at}><FormSpans spans={block.spans} /></QuestionText>
      : <FormContextBlock key={at} block={block} />);
    if (group.fieldset) return <fieldset key={index} className="form-section" aria-label={page.label}>
      {group.title.length ? <legend><FormSpans spans={group.title} /></legend> : null}{content}
    </fieldset>;
    return <section key={index} className="form-section form-loose">
      {group.title.length ? <h3><FormSpans spans={group.title} /></h3> : null}{content}
    </section>;
  })}{page.card && <VerdictControls card={page.card} session={session} disabled={disabled || locked} />}</div></div>;
  })}{stacked && <div className={`form-stack-section is-review${current === pages.length ? " is-open" : ""}`}>
    <button type="button" className="form-stack-summary" aria-current={current === pages.length ? "step" : undefined} onClick={() => jump(pages.length)}>
      <StepNode tone={current === pages.length ? "active" : "pending"} icon="check" />
      <span className="form-stack-title">{zh ? "核对答案" : "Review answers"}</span>
      <span className="form-stack-count" aria-hidden>{session.getMeta().filled}/{session.getMeta().total}</span>
    </button>
  </div>}</div>;
}

const FormContextBlock = memo(function FormContextBlock({ block }: { block: Exclude<InteractionFormBlock, { kind: "field" }> }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  switch (block.kind) {
    case "text": return <p className={block.heading ? "form-heading" : "form-context"}><FormSpans spans={block.spans} /></p>;
    case "pre": return <pre className="form-pre"><code>{block.text}</code></pre>;
    case "mermaid": return <LazyMermaid code={block.source} />;
    case "list": {
      const items = block.items.map((spans, index) => <li key={index}><FormSpans spans={spans} /></li>);
      return block.ordered ? <ol className="form-list">{items}</ol> : <ul className="form-list">{items}</ul>;
    }
    case "table": return <div className="form-table-scroll"><table className="form-table"><tbody>{block.rows.map((row, index) => <tr key={index}>{row.map((cell, at) => index < block.headerRows ? <th key={at}><FormSpans spans={cell} /></th> : <td key={at}><FormSpans spans={cell} /></td>)}</tr>)}</tbody></table></div>;
    case "image": return <FormRasterImage src={block.src} alt={block.alt} />;
    case "graphic": return <figure className="form-figure"><SvgFigureImage source={block.source} alt={block.alt} />{block.alt ? <figcaption>{block.alt}</figcaption> : null}</figure>;
    case "media-unavailable": return <p className="form-media-error" role="status">{block.alt || (zh ? "图示" : "Figure")}{zh ? "：" : ": "}{block.reason}</p>;
  }
});

function FormRasterImage({ src, alt }: { src: string; alt: string }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return <figure className="form-figure">{failed ? <p className="form-media-error" role="status">{zh ? `${alt || "图示"}：图片无法显示` : `${alt || "Figure"}: image failed to load`}</p> : <img src={src} alt={alt} decoding="async" loading="lazy" onError={() => setFailed(true)} />}{alt ? <figcaption>{alt}</figcaption> : null}</figure>;
}

function useFieldDraft(session: FormSession, id: string) {
  const subscribe = useCallback((listener: () => void) => session.subscribeField(id, listener), [session, id]);
  const snapshot = useCallback(() => session.getDraft(id), [session, id]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

function VerdictSummary({ card, session }: { card: InteractionFormCard; session: FormSession }) {
  const { resolvedLanguage } = useI18n();
  const { verdict } = useFieldDraft(session, card.id);
  if (verdict === undefined) return null;
  const label = verdict === "skip" ? (resolvedLanguage === "zh" ? "已跳过" : "Skipped") : verdict ? card.yes : card.no;
  return <span className="form-answer-chip" data-tip={label}>{label}</span>;
}

function VerdictControls({ card, session, disabled }: { card: InteractionFormCard; session: FormSession; disabled: boolean }) {
  const { resolvedLanguage } = useI18n();
  const { verdict: selected, text } = useFieldDraft(session, card.id);
  const choices = [
    { verdict: true, label: card.yes },
    { verdict: false, label: card.no },
    { verdict: "skip", label: resolvedLanguage === "zh" ? "跳过" : "Skip" },
  ] as const;
  return <>
  <div className="form-verdicts" role="group" aria-label={card.question} data-form-field-id={card.id}>
    {choices.map(({ verdict, label }) => <button
      key={String(verdict)} type="button" data-form-control disabled={disabled}
      className={`btn small ${selected === verdict ? "primary" : "outline"}`}
      aria-pressed={selected === verdict} onClick={() => session.setVerdict(card.id, verdict)}
    >{label}</button>)}
  </div>
  <label className="form-card-note">
    <span className="form-note-label">{resolvedLanguage === "zh" ? "补充说明" : "Additional note"}<span>↑ / K</span></span>
    <DialogText as="textarea" className="input form-textarea" rows={2} value={text} disabled={disabled}
      aria-label={resolvedLanguage === "zh" ? "卡片备注" : "Card note"}
      placeholder={resolvedLanguage === "zh" ? "可选，跳过时也会保留…" : "Optional, kept even if you skip…"}
      {...videoTextDrop(value => session.setText(card.id, value))}
      onText={value => session.setText(card.id, value)} />
  </label>
  </>;
}

function FieldSummary({ field, session }: { field: InteractionFormField; session: FormSession }) {
  const draft = useFieldDraft(session, field.id);
  const answer = field.kind === "text" ? (field.type === "password" ? "•".repeat(draft.text.length) : draft.text)
    : draft.checked.map(index => spansText(field.options[index]?.label ?? [])).join(", ");
  return <>{answer && <span className="form-answer-chip" title={answer}>{answer}</span>}{Object.values(draft.noteImages).flat().map((image, index) => <img key={index} className="form-answer-thumb" alt="" width="20" height="20" src={`data:${image.mimeType};base64,${image.data}`} />)}</>;
}

const FormFieldView = memo(function FormFieldView({ field, session, disabled }: {
  field: InteractionFormField; session: FormSession; disabled?: boolean | undefined;
}) {
  const draft = useFieldDraft(session, field.id);
  const id = useId();
  const errorId = `${id}-error`;
  return <div className="form-field" data-form-field-id={field.id} onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) session.validateField(field.id);
  }}>
    {field.kind === "text" ? <TextFormField field={field} session={session} disabled={disabled} inputId={id} errorId={draft.error ? errorId : undefined} />
      : <ChoiceFormField field={field} session={session} disabled={disabled} inputId={id} errorId={draft.error ? errorId : undefined} />}
    {draft.error ? <p className="form-field-error" id={errorId} role="alert">{draft.error}</p> : null}
  </div>;
});

function TextFormField({ field, session, disabled, inputId, errorId }: {
  field: FormTextField; session: FormSession; disabled?: boolean | undefined; inputId: string; errorId?: string | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const draft = useFieldDraft(session, field.id);
  const paths = field.multiline || field.type === "text";
  const common = {
    id: inputId, "aria-label": field.question, "aria-describedby": errorId, "aria-invalid": Boolean(errorId), "aria-required": field.required,
    "data-form-control": true, disabled, value: draft.text, placeholder: field.placeholder, paths,
    ...(paths ? videoTextDrop(value => session.setText(field.id, value)) : {}),
    onText: (value: string) => session.setText(field.id, value),
  };
  return <>
    <label className="form-field-label" htmlFor={inputId}><FormSpans spans={field.label.length ? field.label : [{ text: field.question }]} />{field.required ? <span className="form-required" aria-label={zh ? "必填" : "Required"}>*</span> : null}</label>
    {field.multiline ? <DialogText as="textarea" {...common} className="input form-textarea" rows={Math.min(10, Math.max(2, field.rows, draft.text.split("\n").length))} />
      : <DialogText as="input" {...common} className="input form-input" type={["password", "email", "url", "tel", "search"].includes(field.type) ? field.type : "text"} inputMode={field.type === "number" || field.type === "range" ? "decimal" : field.type === "email" ? "email" : field.type === "url" ? "url" : field.type === "tel" ? "tel" : "text"} />}
  </>;
}

function ChoiceFormField({ field, session, disabled, inputId, errorId }: {
  field: FormChoiceField; session: FormSession; disabled?: boolean | undefined; inputId: string; errorId?: string | undefined;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const draft = useFieldDraft(session, field.id);
  const host = useRef<HTMLDivElement>(null);
  const otherInput = useRef<HTMLInputElement>(null);
  const chosen = session.otherChosen(field);
  const picked = draft.checked;
  const enabled = field.options.flatMap((option, index) => option.disabled ? [] : [index]);
  const first = picked.find(index => !field.options[index]?.disabled) ?? enabled[0];
  const openOther = () => { session.openOther(field.id); queueMicrotask(() => otherInput.current?.focus()); };
  const moveChoice = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    if (field.multi || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const stops = field.other ? [...enabled, -1] : enabled;
    const pos = stops.indexOf(at);
    const index = event.key === "Home" ? stops[0] : event.key === "End" ? stops.at(-1)
      : stops[(pos + (event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1) + stops.length) % stops.length];
    if (index === undefined) return;
    if (index === -1) { openOther(); return; }
    session.choose(field.id, index);
    host.current?.querySelector<HTMLButtonElement>(`[data-form-option="${index}"]`)?.focus();
  };
  const [pasteError, setPasteError] = useState("");
  const anyOption = session.form?.acceptUnchosenNotes;
  const showNote = (index: number) => {
    session.openNote(field.id, index);
    queueMicrotask(() => host.current?.querySelector<HTMLTextAreaElement>(`[data-form-note="${index}"]`)?.focus());
  };
  const optionLabel = (index: number) => spansText(field.options[index]!.label) || field.options[index]!.value;
  const noteFor = (index: number): ReactNode => {
    const selected = picked.includes(index);
    if (field.options[index]?.disabled || (!selected && !anyOption)) return null;
    const label = optionLabel(index);
    if (!draft.noteOpen[index]) {
      const add = zh ? `添加附注：${label}` : `Add note: ${label}`;
      return <button type="button" className="icon-btn small form-add-note" aria-label={add} data-tip={add} disabled={disabled}
        onClick={() => showNote(index)}><Icon name="message" extra="sm" /></button>;
    }
    const remove = zh ? `移除附注：${label}` : `Remove note: ${label}`;
    return <div className="form-option-note" key={index} data-unchosen={!selected || undefined}>
        <div className="form-note-label">
          <span>{zh ? `附注 · ${label}` : `Note · ${label}`}</span>
          {!selected && <small>{zh ? "未选中，仍会提交附注" : "Not selected · note will be sent"}</small>}
          <button type="button" className="icon-btn small" disabled={disabled} aria-label={remove} data-tip={remove}
            onClick={() => session.removeNote(field.id, index)}><Icon name="x" extra="sm" /></button>
        </div>
        <DialogText as="textarea" {...videoTextDrop(value => session.setNote(field.id, index, value))} className="input form-textarea form-note-input" rows={2} value={draft.notes[index] ?? ""} data-form-note={index} aria-label={zh ? `附注：${label}` : `Note: ${label}`} disabled={disabled} placeholder={zh ? "补充这个选项的细节…" : "Add details for this option…"} onText={value => session.setNote(field.id, index, value)} onPaste={async event => {
          const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith("image/"));
          if (!files.length) return;
          event.preventDefault();
          if (!session.form?.acceptImages) { setPasteError("unsupported"); return; }
          try {
            const images = await Promise.all(files.map(file => askImage(file, zh)));
            const current = session.getDraft(field.id);
            if (current.noteOpen[index]) session.setNoteImages(field.id, index, [...(current.noteImages[index] ?? []), ...images]);
            setPasteError("");
          } catch (cause) { setPasteError(String(cause)); }
        }} />
        {pasteError && <small className={`form-note-paste${pasteError === "unsupported" ? "" : " is-error"}`} role="status"><Icon name={pasteError === "unsupported" ? "info" : "alert-c"} extra="xs" />{pasteError === "unsupported" ? zh ? "此提问不接受图片，附注只保留文字" : "This question does not accept images. Notes keep text only." : pasteError}</small>}
        {draft.noteImages[index]?.length ? <span className="form-note-images">{draft.noteImages[index]!.map((image, at) => <button key={at} type="button" className="form-note-thumbnail" aria-label={zh ? `移除图片 ${at + 1}` : `Remove image ${at + 1}`} data-tip={zh ? "移除图片" : "Remove image"} disabled={disabled} onClick={() => session.setNoteImages(field.id, index, draft.noteImages[index]!.filter((_, n) => n !== at))}><img alt="" width="44" height="44" src={`data:${image.mimeType};base64,${image.data}`} /><span className="form-note-thumbnail-x" aria-hidden><Icon name="x" extra="xs" /></span></button>)}</span> : null}
    </div>;
  };
  return <>
    <label className="form-field-label" id={`${inputId}-label`} {...(field.select && !field.multi ? { htmlFor: inputId } : {})}><FormSpans spans={field.label.length ? field.label : [{ text: field.question }]} />{field.required ? <span className="form-required" aria-label={zh ? "必选" : "Required"}>*</span> : null}</label>
    {field.select && !field.multi ? <div ref={host} className="form-select-field">
      <AppSelect id={inputId} className="select form-input" aria-label={field.question} aria-describedby={errorId} aria-invalid={Boolean(errorId)} aria-required={field.required} data-form-control value={picked[0] === undefined ? "" : String(picked[0])} disabled={disabled || !enabled.length} onChange={event => session.choose(field.id, Number(event.target.value))}>
        {picked.length === 0 ? <option value="" disabled>{zh ? "选择一项…" : "Select an option…"}</option> : null}
        {field.options.map((option, index) => <option key={index} value={String(index)} disabled={option.disabled}>{spansText(option.label) || option.value}</option>)}
      </AppSelect>
      {anyOption ? <>
        {enabled.some(index => !draft.noteOpen[index]) && <AppSelect className="select form-note-picker" value="" disabled={disabled}
          aria-label={zh ? "为选项添加附注" : "Add a note to an option"} onChange={event => showNote(Number(event.target.value))}>
          <option value="" disabled>{zh ? "添加选项附注…" : "Add an option note…"}</option>
          {enabled.filter(index => !draft.noteOpen[index]).map(index =>
            <option key={index} value={String(index)}>{optionLabel(index)}</option>)}
        </AppSelect>}
        {enabled.filter(index => draft.noteOpen[index]).map(noteFor)}
      </> : picked[0] !== undefined && noteFor(picked[0])}
    </div> : <div ref={host} className="dk-opts form-choices" role={field.multi ? "group" : "radiogroup"} aria-label={field.question} aria-describedby={errorId} aria-invalid={Boolean(errorId)}>
      {field.options.map((option, index) => {
        const checked = picked.includes(index);
        return <div key={index} className="form-option">
          <button type="button" className={`dk-opt${checked ? " sel" : ""}`} role={field.multi ? "checkbox" : "radio"} aria-checked={checked} disabled={disabled || option.disabled} data-form-control data-form-option={index} tabIndex={field.multi || (!chosen && first === index) ? 0 : -1} onKeyDown={event => moveChoice(event, index)} onClick={() => session.choose(field.id, index)}>
            <span className="dk-opt-row"><span className={field.multi ? "o-check" : "o-radio"} aria-hidden /><span className="o-label"><FormSpans spans={option.label.length ? option.label : [{ text: option.value }]} /></span></span>
          </button>{noteFor(index)}
        </div>;
      })}
      {field.other ? <div className="form-other">
        <button type="button" className={`dk-opt${chosen ? " sel" : ""}`} role={field.multi ? "checkbox" : "radio"} aria-checked={chosen} aria-label={zh ? `${OTHER_LABEL}：${field.question}` : `${OTHER_LABEL}: ${field.question}`} disabled={disabled} data-form-control data-form-option="other" tabIndex={field.multi || chosen || first === undefined ? 0 : -1} onKeyDown={event => moveChoice(event, -1)} onClick={openOther}>
          <span className="dk-opt-row"><span className={field.multi ? "o-check" : "o-radio"} aria-hidden /><span className="o-label">{OTHER_LABEL} <span className="muted">· {zh ? "填写其他答案" : "enter another answer"}</span></span></span>
        </button>
        <div hidden={!draft.otherEditing && !draft.other} className="form-other-input">
          <DialogText as="input" {...videoTextDrop(value => session.setOther(field.id, value))} ref={otherInput} className="input form-input" data-form-control aria-label={zh ? `${OTHER_LABEL}：${field.question}` : `${OTHER_LABEL}: ${field.question}`} type="text" value={draft.other} disabled={disabled} placeholder={zh ? "填写其他答案…" : "Enter another answer…"} onText={value => session.setOther(field.id, value)} />
          {!field.multi && draft.other && !chosen ? <span className="muted small">{zh ? "当前使用已选项；编辑这里会改用 Other。" : "Currently using selected option; editing here switches to Other."}</span> : null}
        </div>
      </div> : null}
    </div>}
  </>;
}
