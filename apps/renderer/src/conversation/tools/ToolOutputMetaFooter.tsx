import { type ReactNode } from "react";
import { OmpResourceChip } from "../../content/inline/OmpResourceChip";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import type { NormalizedOutputMeta, NormalizedToolEnvelope } from "./envelope";

export function byteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes >= 1024 * 1024 ? "MiB" : "KiB";
  return `${Number((bytes / (unit === "MiB" ? 1024 * 1024 : 1024)).toFixed(1))} ${unit}`;
}

function LogLink({ id, omitted, incomplete, raw }: {
  id: string; omitted?: number | undefined; incomplete: boolean; raw?: boolean;
}) {
  const { t } = useI18n();
  const uri = id.startsWith("artifact://") ? id : "artifact://" + id;
  const sample = omitted !== undefined && omitted > 0;
  const label = sample ? "sample" : incomplete ? "savedLog" : raw ? "rawLog" : "fullLog";
  return <>
    <OmpResourceChip uri={uri} readOnly>{t("toolCard." + label)}</OmpResourceChip>
    {sample && <span>{t("toolCard.notSaved", { size: byteSize(omitted) })}</span>}
  </>;
}

export function ToolDiagnostics({ value }: { value: NonNullable<NormalizedOutputMeta["diagnostics"]> }) {
  const { t } = useI18n();
  return <details className={`tc-diagnostics${value.errored ? " has-errors" : ""}`}>
    <summary data-marker="none"><Icon name="chevron-r" extra="xs" /><strong>{t("toolCard.diagnostics")}</strong>
      {value.server && <code>{value.server}</code>}<span>{value.summary || value.messages.length}</span>
    </summary>
    {value.messages.map((message, index) => <div key={index}>{message}</div>)}
    {!!value.unreported?.length && <div>{t("toolCard.unreported")} · {value.unreported.join(", ")}</div>}
  </details>;
}

export function ToolOutputMetaFooter({ env, children }: { env: NormalizedToolEnvelope; children?: ReactNode }) {
  const { t } = useI18n();
  const { tool } = env;
  // A server can choose arbitrary metadata keys. They never confer Studio
  // resource capabilities, even on an otherwise trusted shell wrapper.
  const meta = env.kind !== "mcp" && env.projection !== "mcp-v1" ? env.outputMeta : undefined;
  const { truncation: cut, columnTruncated: col, limits, minimized, diagnostics } = meta ?? {};
  const legacy = !!(tool.truncated || tool.result?.truncated) &&
    !tool.omittedFields?.some(field => field.omission?.ref) && !env.hydratedParts?.size;
  const incomplete = !!(meta?.outputIncomplete || meta?.artifactError || legacy);
  const paged = meta?.pagedSource || cut?.nextOffset !== undefined || !!col?.selectorBase;
  const source = col?.selectorBase ?? meta?.source?.value;
  const changes = tool.result?.changesSummary;
  const media = tool.result?.mediaSummary;
  const hiddenRefs = !env.hydratedParts?.has("data") && media?.frameRefsOmitted;
  const logs = new Map<string, { omitted?: number | undefined; raw?: boolean }>();
  for (const part of [cut, col]) {
    if (part?.artifactId) logs.set(part.artifactId, {
      omitted: part.artifactElidedBytes ?? logs.get(part.artifactId)?.omitted,
    });
  }
  if (minimized?.artifactId && !logs.has(minimized.artifactId)) logs.set(minimized.artifactId, { raw: true });
  const bits: string[] = [];
  if (cut?.headRange && cut.tailRange) {
    bits.push(t("toolCard.sampleRange", { first: cut.headRange.start, last: cut.headRange.end,
      from: cut.tailRange.start, to: cut.tailRange.end }));
  } else if (cut?.shownRange) bits.push(t("toolCard.shownRange", { ...cut.shownRange }));
  if (cut?.partialLine) bits.push(t("toolCard.partialLine"));
  if (cut?.elidedLines) bits.push(t("toolCard.truncLines", { count: cut.elidedLines }));
  if (cut?.elidedBytes) bits.push(t("toolCard.truncBytes", { size: byteSize(cut.elidedBytes) }));
  if (col) {
    const size = col.unit === "bytes" ? byteSize(col.maxColumn)
      : col.unit === "chars" ? t("toolCard.characters", { count: col.maxColumn }) : String(col.maxColumn);
    bits.push(t("toolCard.column", { size }));
    if (col.lines) bits.push(t("toolCard.shownRange", { start: col.lines.first, end: col.lines.last }));
    if (col.rawByteCap) bits.push(t("toolCard.rawCap", { size: byteSize(col.rawByteCap) }));
  }
  for (const key of ["matchLimit", "resultLimit", "headLimit"] as const) {
    const limit = limits?.[key];
    if (!limit) continue;
    bits.push(t("toolCard.limit", { kind: t("toolCard." + key), count: limit.reached }));
    if (limit.suggestion) bits.push(t("toolCard.suggestion", { count: limit.suggestion }));
  }
  if (limits?.resultLimit?.requested) bits.push(t("toolCard.requested", { count: limits.resultLimit.requested }));
  if (minimized) {
    const { inputBytes, outputBytes, filter } = minimized;
    const ratio = inputBytes !== undefined && outputBytes !== undefined ? ` · ${byteSize(inputBytes)} → ${byteSize(outputBytes)}` : "";
    bits.push(`${t("toolCard.minimized")} · ${filter}${ratio}`);
  }
  if (changes?.state === "incomplete" && !env.hydratedParts?.has("data")) {
    bits.push(changes.omittedFiles ? t("toolCard.moreChanges", { count: changes.omittedFiles }) : t("toolCard.unknownChanges"));
  }
  if (hiddenRefs) bits.push(t("toolCard.frameOmitted", { count: hiddenRefs }));
  if (tool.metadataTruncated) bits.push(t("toolCard.metadataGap"));
  if (cut && !bits.length && !paged && !logs.size) bits.push(t("toolCard.outputGap"));
  if (!children && !incomplete && !bits.length && !logs.size && !paged && !diagnostics) return null;
  return <footer className="tc-footer">
    {incomplete && <div className="tc-warning" role="status"><Icon name="alert" extra="xs" />
      {t(meta?.outputIncomplete ? "toolCard.incomplete" : meta?.artifactError ? "toolCard.artifactError" : "toolCard.truncatedLegacy")}
      {meta?.artifactError && <code>{meta.artifactError}</code>}
    </div>}
    {children}
    {(!!bits.length || !!logs.size) && <div className="tc-meta-line">
      {bits.map((bit, index) => <span key={index}>{bit}</span>)}
      {Array.from(logs, ([id, info]) => <LogLink key={id} id={id} {...info} incomplete={incomplete} />)}
    </div>}
    {paged && <div className="tc-meta-line">
      <span>{t("toolCard.sourcePage")}</span>
      {source && <code>{source}</code>}
      {cut?.nextOffset !== undefined && <span>{t("toolCard.nextOffset", { offset: cut.nextOffset })}</span>}
    </div>}
    {diagnostics && <ToolDiagnostics value={diagnostics} />}
  </footer>;
}
