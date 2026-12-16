import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import { blockCacheKey, fieldProjection, reference, type OmittedField } from "../blockReader";
import { expandedBlocksCache, INLINE_BLOCK_BYTES } from "../expandedBlocksCache";
import { useBlockRead } from "../useBlockRead";
import { useTranscriptContent, type ReadAccess } from "../TranscriptContent";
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

function ExpandableField({ access, target, children, renderFull }: FieldProps & { access: ReadAccess }) {
  const { t, resolvedLanguage } = useI18n();
  const ref = target.omission?.ref;
  const [expanded, setExpanded] = useState<{ key: string; origin: Pick<NonNullable<typeof ref>, "source" | "toolProjection"> }>();
  const key = expanded?.key;
  const read = useBlockRead(access, target, page => {
    if (page.totalBytes > INLINE_BLOCK_BYTES) {
      access.open({ ...target, omission: { state: "deferred", ref: reference(page) } });
      read.cancel();
      return;
    }
    const next = blockCacheKey(access.key, target, page.version);
    if (key && key !== next) expandedBlocksCache.remove(key);
    expandedBlocksCache.put(access.key, next, page.text, page);
    setExpanded({ key: next, origin: reference(page) });
  }, () => {
    if (key) expandedBlocksCache.remove(key);
    setExpanded(undefined);
  });
  const subscribe = useCallback((notify: () => void) => key ? expandedBlocksCache.subscribe(key, notify) : () => {}, [key]);
  const raw = useSyncExternalStore(subscribe, () => key ? expandedBlocksCache.get(key, expanded?.origin) : undefined);
  const content = useMemo(() => raw !== undefined && renderFull ? presentation(raw, target) : raw, [raw, target, renderFull]);
  const large = ref && ref.totalBytes > INLINE_BLOCK_BYTES;
  const pending = read.state === "loading";
  const open = () => access.open(read.currentTarget());
  const toggle = () => {
    if (pending || content !== undefined) { read.cancel(); setExpanded(undefined); return; }
    if (large) { open(); return; }
    const cached = read.currentTarget().omission?.ref;
    const hit = cached && blockCacheKey(access.key, target, cached.version);
    if (cached && hit && expandedBlocksCache.get(hit, cached) !== undefined && (!target.toolProjection || cached.toolProjection === target.toolProjection)) {
      read.resumeCached(); setExpanded({ key: hit, origin: cached }); return;
    }
    read.run(0, true);
  };
  const action = pending ? "content.cancel" : content !== undefined ? "content.collapse" : read.state === "error" ? "content.retry"
    : large ? "content.openDocument" : "content.expand";
  return <>
    {content === undefined ? children : renderFull ? renderFull(content) : <pre className="md-expanded-field">{content}</pre>}
    <div className="md-omission" data-part={target.location.part}>
      <Icon name="file" extra="sm" />
      <span>{t("content.part." + target.location.part)}</span>
      {ref && <span className="md-omission-size">{Math.ceil(ref.totalBytes / 1024).toLocaleString(resolvedLanguage)} KiB</span>}
      {read.state === "error" && <span role="status">{t("content.failed")}</span>}
      <button type="button" className="btn small ghost" onClick={toggle} aria-expanded={large ? undefined : content !== undefined}>
        {pending ? <span className="spinner" /> : <Icon name={large ? "expand" : content !== undefined ? "chevron-u" : "chevron-d"} extra="sm" />}
        {t(action)}
      </button>
      {!large && <button type="button" className="icon-btn" aria-label={t("content.openDocument")} data-tip={t("content.openDocument")} onClick={open}>
        <Icon name="expand" extra="sm" /></button>}
      {content !== undefined && <CopyControl label={t("content.copyFull")} value={content} />}
    </div>
  </>;
}

function Field({ target, children, renderFull }: FieldProps) {
  const access = useTranscriptContent();
  const { t } = useI18n();
  const omission = target.omission;
  if (access && fieldProjection(target) !== "mcp-summary" && (!omission || omission.state === "deferred")) {
    return <ExpandableField key={access.key} access={access} target={target} renderFull={renderFull}>{children}</ExpandableField>;
  }
  const reason = omission?.state === "redacted" ? "content.redacted" : omission?.state === "unavailable"
    ? omission.reason === "binary_image" ? "content.binary" : "content.lost" : "content.incomplete";
  return <>{children}<span className="md-omission is-disabled">{t("content.part." + target.location.part)} · {t(reason)}</span></>;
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
