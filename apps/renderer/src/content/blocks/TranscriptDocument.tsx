import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { WindowFrame } from "../../dock/WindowFrame";
import { surfaceWindow, useSurfaceDocument } from "../../dock/SurfaceContext";
import { beginDockResize } from "../../dock/gestures";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import type { BlockPage, OmittedField } from "../blockReader";
import { useBlockRead } from "../useBlockRead";
import type { InlineDocument, ReadAccess } from "../TranscriptContent";
import { CopyControl } from "./CopyControl";

const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

/** Retain only the current page and navigation offsets. Source is always inert,
 * including when a page boundary falls in the middle of Markdown or JSON. */
export function TranscriptDocument({ access, target, inline, visible, onClose }: {
  visible: boolean; onClose(): void;
} & ({ access: ReadAccess; target: OmittedField; inline?: never } | { access: null; inline: InlineDocument; target?: never })) {
  const { t, resolvedLanguage } = useI18n();
  const doc = useSurfaceDocument(), owner = surfaceWindow(doc);
  const boundsOf = () => ({ x: 0, y: 0, width: owner.innerWidth, height: owner.innerHeight });
  const [bounds, setBounds] = useState(boundsOf);
  const [rect, setRect] = useState(() => {
    const width = Math.min(840, bounds.width * .86), height = Math.min(660, bounds.height * .8);
    return { x: Math.round((bounds.width - width) / 2), y: Math.round((bounds.height - height) / 2), width, height };
  });
  const [maximized, maximize] = useState(false), [minimized, minimize] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [page, setPage] = useState<Omit<BlockPage, "ref">>();
  const [history, setHistory] = useState<number[]>([]);
  const pending = useRef({ offset: 0, history: [] as number[] });
  const viewport = useRef<HTMLPreElement>(null);
  const { state, run, cancel } = useBlockRead(access, target, next => {
    const moved = next.offset !== page?.offset || next.restartedFromZero;
    if (moved && viewport.current) viewport.current.scrollTop = viewport.current.scrollLeft = 0;
    if (next.restartedFromZero) pending.current = { offset: 0, history: [] };
    setHistory(pending.current.history);
    const { ref: _ref, ...display } = next;
    setPage(display);
  }, () => setPage(undefined));
  useEffect(() => { if (!inline) run(0, false); }, [run, inline]);
  useEffect(() => {
    const priorFocus = doc.activeElement as HTMLElement | null;
    viewport.current?.focus({ preventScroll: true });
    return () => priorFocus?.focus({ preventScroll: true });
  }, [doc]);
  useEffect(() => {
    const resized = () => setBounds(boundsOf());
    owner.addEventListener("resize", resized);
    return () => owner.removeEventListener("resize", resized);
  }, [owner]);
  const current = maximized ? bounds : { width: Math.min(rect.width, bounds.width), height: Math.min(rect.height, bounds.height),
    x: clamp(rect.x, bounds.width - rect.width), y: clamp(rect.y, bounds.height - rect.height) };
  const title = inline?.title ?? t("content.part." + target!.location.part);
  const busy = state === "loading";
  const format = (n: number) => n.toLocaleString(resolvedLanguage);
  const step = (offset: number, offsets: number[]) => {
    pending.current = { offset, history: offsets };
    run(offset, false);
  };
  const retry = () => run(pending.current.offset, false);
  return createPortal(<div className="md-document-host" hidden={!visible}>
    {minimized && <button className="btn md-document-return" type="button" aria-label={t("content.resume")} onClick={() => minimize(false)}>
      <Icon name="file" />{title}<Icon name="restore" />
    </button>}
      <WindowFrame title={title} icon="file" rect={current} bounds={bounds} maximized={maximized} visible={visible && !minimized}
        frameProps={{ className: "md-document", hidden: minimized, role: "dialog", "aria-label": title,
          onKeyDown: event => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } } }}
        titleExtra={<span className="md-readonly">{inline?.language ? inline.language + " · " : ""}{t("content.readOnly")}</span>}
        onRectChange={setRect} onControl={action => action === "minimize" ? minimize(true) : maximize(!maximized)}
        onClose={onClose} closeLabel={t("content.close")}
        onTitleDrag={event => {
          if (maximized || (event.target as Element).closest("button")) return;
          beginDockResize(event, (dx, dy) => setRect({ ...current, x: current.x + dx, y: current.y + dy }),
            () => {}, () => setRect(current));
        }}>
        <div className="md-document-actions">
          {inline ? <span className="md-page-range ellipsis">
            {inline.generatingArgs && <>{t("toolCard.generatingArgs")}{inline.subtitle && " · "}</>}{inline.subtitle}
          </span> : <>
          <button type="button" className="icon-btn" disabled={busy || !history.length} aria-label={t("content.previousPage")}
            onClick={() => step(history.at(-1)!, history.slice(0, -1))}><Icon name="chevron-l" /></button>
          <span>{t("content.page", { page: history.length + 1 })}</span>
          <button type="button" className="icon-btn" disabled={busy || page?.nextOffset === undefined} aria-label={t("content.nextPage")}
            onClick={() => step(page!.nextOffset!, [...history, page!.offset])}><Icon name="chevron-r" /></button>
          <span className="md-page-range">{page && t("content.range", {
            from: format(page.totalBytes ? page.offset + 1 : 0), to: format(page.nextOffset ?? page.totalBytes), total: format(page.totalBytes),
          })}</span></>}
          <button className="icon-btn" type="button" aria-pressed={wrap} aria-label={t(wrap ? "content.noWrap" : "content.wrap")}
            onClick={() => setWrap(!wrap)}><Icon name="wrap" /></button>
          <CopyControl value={inline?.text ?? page?.text ?? ""} label={t(inline?.generatingArgs ? "toolCard.copy" : inline ? "content.copyFull" : "content.copyPage")} disabled={!inline && !page} />
        </div>
        {busy && <div className="md-document-status" role="status">{t("content.loading")}
          <button className="btn small ghost" type="button" onClick={cancel}>{t("content.cancel")}</button></div>}
        {!inline && !busy && (state === "error" || !page) && <div className="md-document-status" role="status">
          {state === "error" && t("content.failed")}<button className="btn small" type="button" onClick={retry}>{t("content.retry")}</button>
        </div>}
        {page?.restartedFromZero && <div role="status" className="md-document-status">{t("content.changed")}</div>}
        <pre className={"md-document-text" + (wrap ? " is-wrapped" : "")} ref={viewport} tabIndex={0}>{inline?.text ?? page?.text}</pre>
      </WindowFrame>
  </div>, doc.body);
}
