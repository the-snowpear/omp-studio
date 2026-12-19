import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { ClientInteraction, StudioClient } from "@omp-studio/client-contract";
import type { InteractionSearch, InteractionSearchPage } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon, isIconName } from "../icons";
import { hostErrorMessage } from "../hostError";
import { PromptHead, type DeckQueue } from "./PromptHead";
import "./extensionSearch.css";

type Props = {
  search: InteractionSearch;
  disabled: boolean;
  retryNote?: ReactNode;
  demo?: boolean;
  queue?: DeckQueue;
  meta?: string;
  onSelect(id: string): void;
  onCancel(): void;
};

export function ExtensionSearchCard({ client, interaction, ...props }: Props & {
  client: StudioClient;
  interaction: Extract<ClientInteraction, { kind: "select" }>;
}) {
  const { sessionId, interactionId, leaseGeneration } = interaction;
  const read = useCallback((query: string, more: boolean) => client.query("interaction.search.read", {
    sessionId, interactionId, leaseGeneration, query, more,
  }), [client, sessionId, interactionId, leaseGeneration]);
  return <SearchPicker {...props} title={interaction.title} read={read} />;
}

const empty: InteractionSearchPage = { options: [], more: false };

export function SearchPicker({ title, search, read, disabled, retryNote, onSelect, onCancel, demo, queue, meta }: Props & {
  title: string;
  read(query: string, more: boolean): Promise<InteractionSearchPage>;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(empty);
  const [selected, setSelected] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>();
  const sequence = useRef(0);
  const list = useId();
  const focused = useRef<HTMLButtonElement>(null);
  const current = page.options[selected];
  const searchPage = useCallback(async (more: boolean) => {
    const generation = ++sequence.current;
    if (!more) { setPage(empty); setSelected(0); }
    setLoading(true);
    setError(undefined);
    try {
      const result = await read(query.trim(), more);
      if (generation !== sequence.current) return;
      setPage(old => {
        if (!more) return result;
        const seen = new Set(old.options.map(option => option.id));
        const options = [...old.options];
        for (const option of result.options) {
          if (seen.has(option.id)) continue;
          seen.add(option.id);
          options.push(option);
        }
        return { more: result.more, options };
      });
    } catch (cause) {
      if (generation === sequence.current) setError(cause);
    } finally {
      if (generation === sequence.current) setLoading(false);
    }
  }, [query, read]);

  useEffect(() => {
    setPage(empty);
    setSelected(0);
    setError(undefined);
    setLoading(true);
    const timer = setTimeout(() => void searchPage(false), query ? search.debounceMs : 0);
    return () => { clearTimeout(timer); ++sequence.current; };
  }, [query, search.debounceMs, searchPage]);
  useEffect(() => { focused.current?.scrollIntoView?.({ block: "nearest" }); }, [selected]);

  const placeholder = search.placeholder || (zh ? "搜索选项" : "Search options");
  return <div className="ask-card extension-search">
    <PromptHead title={title} icon="message" demo={!!demo} {...(meta && { meta })} {...(queue && { queue })} />
    <div className="extension-query">
      <Icon name="search" extra="sm" />
      <input role="combobox" autoComplete="off" aria-autocomplete="list" aria-expanded="true" aria-controls={list}
        aria-activedescendant={current ? `${list}-${selected}` : undefined} aria-label={placeholder}
        placeholder={placeholder} value={query} disabled={disabled} autoFocus={!demo}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") onCancel();
          else if (event.key === "Enter" && current && !loading) onSelect(current.id);
          else if (event.key === "ArrowDown" && current) setSelected(Math.min(page.options.length - 1, selected + 1));
          else if (event.key === "ArrowUp" && current) setSelected(Math.max(0, selected - 1));
          else return;
          event.preventDefault();
          event.stopPropagation();
        }} />
    </div>
    <div className="extension-choices" role="listbox" aria-label={title} id={list} aria-busy={loading}>
      {page.options.map((option, i) => <button key={option.id} type="button" role="option" tabIndex={-1}
        id={`${list}-${i}`} aria-selected={i === selected} ref={i === selected ? focused : undefined}
        disabled={disabled || loading} onClick={() => onSelect(option.id)}>
        {option.icon && isIconName(option.icon) && <Icon name={option.icon} extra="sm" />}
        <span>{option.label}{option.description && <small>{option.description}</small>}</span>
        {i === selected && <Icon name="arrow-r" extra="sm" />}
      </button>)}
    </div>
    {loading || error || page.searchFailed || !current ? <div className="extension-search-note" role="status">
      {loading ? (zh ? "正在搜索…" : "Searching…") : error ? hostErrorMessage(error, zh ? "搜索失败" : "Search failed")
        : page.searchFailed ? (zh ? "搜索暂不可用，仍可选择直接匹配的选项。" : "Search is unavailable. Direct matches are still selectable.")
        : (zh ? "没有匹配的选项" : "No matching options")}
    </div> : null}
    {retryNote}
    <div className="dk-actions">
      {retryNote ? <button type="button" className="btn small ghost" disabled={disabled || loading}
        onClick={() => void searchPage(false)}>{zh ? "刷新选项" : "Refresh options"}</button> : null}
      {page.more || (!retryNote && (error || page.searchFailed)) ? <button type="button" className="btn small ghost" disabled={disabled || loading}
        onClick={() => void searchPage(page.more)}>{error || page.searchFailed ? zh ? "重试" : "Retry" : zh ? "加载更多" : "Load more"}</button> : null}
      <span className="spacer" />
      <button type="button" className="btn outline" disabled={disabled} onClick={onCancel}>{zh ? "取消" : "Cancel"}</button>
      <button type="button" className="btn primary" disabled={disabled || loading || !current} onClick={() => current && onSelect(current.id)}>{zh ? "选择" : "Select"}</button>
    </div>
  </div>;
}
