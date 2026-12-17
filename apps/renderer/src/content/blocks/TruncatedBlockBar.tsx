import { useMemo, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { fieldProjection, type OmittedField } from "../blockReader";
import { useBlockHydrationController, type BlockHydrationController } from "./blockHydrationController";
import { CopyControl } from "./CopyControl";

interface FieldProps {
  target: OmittedField;
  children?: ReactNode;
  renderFull?: ((text: string) => ReactNode) | undefined;
}

function presentation(text: string, target: OmittedField) {
  if (!target.presentation) return text;
  const data = JSON.parse(text);
  if (target.presentation === "reply") return typeof data?.content === "string" ? data.content : text;
  return Array.isArray(data?.replies) ? data.replies.join("\n\n") : text;
}

export function BlockExpansionActions({ controller, content = controller.text, publicField = false }: {
  controller: BlockHydrationController; content?: string | undefined; publicField?: boolean;
}) {
  const { t, resolvedLanguage } = useI18n();
  const { target, readable, large, pending, error, open, toggle } = controller;
  if (!target) return null;
  const omission = target.omission;
  const ref = omission?.ref;
  if (!readable) {
    const reason = omission?.state === "redacted" ? "content.redacted" : omission?.state === "unavailable"
      ? omission.reason === "binary_image" ? "content.binary" : "content.lost" : "content.incomplete";
    return <span className="md-omission is-disabled">{t("content.part." + target.location.part)} · {t(reason)}</span>;
  }
  const action = pending ? "content.cancel" : content !== undefined ? "content.collapse" : error ? "content.retry"
    : large ? "content.openDocument" : publicField ? "toolCard.projection" : "content.expand";
  return (
    <div className="md-omission" data-part={target.location.part}>
      <Icon name="file" extra="sm" />
      <span>{t("content.part." + target.location.part)}</span>
      {ref && <span className="md-omission-size">{Math.ceil(ref.totalBytes / 1024).toLocaleString(resolvedLanguage)} KiB</span>}
      {error && <span role="status">{t("content.failed")}</span>}
      <button type="button" className="btn small ghost" onClick={toggle} aria-expanded={large ? undefined : content !== undefined}>
        {pending ? <span className="spinner" /> : <Icon name={large ? "expand" : content !== undefined ? "chevron-u" : "chevron-d"} extra="sm" />}
        {t(action)}
      </button>
      {!large && <button type="button" className="icon-btn" aria-label={t("content.openDocument")} data-tip={t("content.openDocument")} onClick={open}>
        <Icon name="expand" extra="sm" /></button>}
      {content !== undefined && <CopyControl label={t("content.copyFull")} value={content} />}
    </div>
  );
}

function Field({ target, children, renderFull }: FieldProps) {
  const controller = useBlockHydrationController(target);
  const raw = controller.text;
  const content = useMemo(() => raw !== undefined && renderFull ? presentation(raw, target) : raw, [raw, target, renderFull]);
  return <>
    {content === undefined ? children : renderFull ? renderFull(content) : <pre className="md-expanded-field">{content}</pre>}
    <BlockExpansionActions controller={controller} content={content} />
  </>;
}

/** Legacy truncated rows can only be relocated by a surface that owns their public address. */
export function TruncatedBlockBar({ truncated, mark, fields, children, renderFull }: {
  truncated?: boolean | undefined; mark?: ReactNode; fields?: readonly OmittedField[] | undefined;
  children?: ReactNode; renderFull?: (text: string) => ReactNode;
}) {
  const { t } = useI18n();
  if (!fields?.length) return <>{children}{truncated && (mark ?? <span className="md-truncated">{t("content.incomplete")}</span>)}</>;
  // Only a message body can replace a Markdown preview. Auxiliary tool data
  // always stays inert, even when carried by a reply tool.
  const primary = fields.filter(field => field.presentation || field.location.part === "text" || field.location.part === "thinking");
  const owner = fields.length === 1 && !renderFull ? fields[0] : primary.length === 1 ? primary[0] : undefined;
  return <>
    {!owner && children}
    {fields.map(target => <Field key={JSON.stringify([target.location, target.omission?.ref?.version, target.omission?.ref?.source, fieldProjection(target)])} target={target}
      renderFull={primary.includes(target) ? renderFull : undefined}>
      {target === owner && children}
    </Field>)}
  </>;
}
