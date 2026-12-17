import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toolSummaryOnly, type TimelineRow, type ToolStatus } from "../conversation/conversationViewModel";
import { onAuthorityReset } from "../conversationWorkspace/projectReads";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import type { AgentId, StreamingToolArgsPreview, ToolProjection, TranscriptContentCursor } from "@omp-studio/studio-protocol";
import { createConversationSource, type ConversationSourceClient } from "../conversation/conversationSource";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { expandedBlocksCache } from "./expandedBlocksCache";
import { blockReaderKey, fieldProjection, permitsProjection, type BlockQuery, type BlockScope, type OmittedField } from "./blockReader";
import { TranscriptDocument } from "./blocks/TranscriptDocument";

type LoadContent = (cursor: TranscriptContentCursor, signal: AbortSignal) => Promise<void>;
export type InlineDocument = {
  title: string; subtitle?: string; text: string; language?: string;
  generatingArgs?: true;
  owner?: { itemId: string; toolCallId: string; status: ToolStatus; projection?: ToolProjection };
};

export type ReadAccess = {
  client: ConversationSourceClient;
  scope: BlockScope;
  key: string;
  query: BlockQuery;
  live: boolean;
  loadContent: LoadContent;
  open: (target: OmittedField) => void;
  openInline: (document: InlineDocument) => void;
};

const LocalDocument = createContext<((document: InlineDocument) => void) | null>(null);

function previewDocument(document: InlineDocument, preview?: StreamingToolArgsPreview): InlineDocument | undefined {
  if (!document.generatingArgs) return document;
  if (preview) return { ...document, text: preview.text, subtitle: preview.targetPath ?? "" };
}

export function useInlineDocument(preview?: StreamingToolArgsPreview) {
  const shared = useContext(LocalDocument);
  const [local, setLocal] = useState<InlineDocument>();
  const current = local && previewDocument(local, preview);
  useLayoutEffect(() => { if (local && !current) setLocal(undefined); }, [local, current]);
  return {
    openInline: shared ?? setLocal,
    window: current && <TranscriptDocument access={null} inline={current} visible onClose={() => setLocal(undefined)} />,
  };
}

const Access = createContext<ReadAccess | null>(null);
export const useTranscriptContent = () => useContext(Access);

function documentTool(rows: readonly TimelineRow[], itemId: string, toolCallId: string) {
  const row = rows.find(item => item.type === "assistant" && item.itemId === itemId);
  if (row?.type !== "assistant") return;
  for (const segment of row.segments) {
    if (segment.type !== "batch") continue;
    const tool = segment.tools.find(item => item.toolCallId === toolCallId && (item.itemId ?? itemId) === itemId);
    if (tool) return toolSummaryOnly(tool) ? undefined : tool;
  }
}

function currentInlineDocument(document: InlineDocument, rows?: readonly TimelineRow[]) {
  const { owner } = document;
  if (!owner || !rows) return document;
  const tool = documentTool(rows, owner.itemId, owner.toolCallId);
  if (!tool || tool.status !== owner.status || (tool.result?.toolProjection ?? tool.toolProjection) !== owner.projection) return;
  return previewDocument(document, tool.argsPreview);
}

/** A detached document can outlive its virtualized card. Follow the canonical
 * row when a running receipt settles, including inline and inaccessible results. */
function documentTarget(target: OmittedField, rows?: readonly TimelineRow[]): OmittedField | undefined {
  const { itemId, toolCallId, part } = target.location;
  if (!rows || !toolCallId) return target;
  const tool = documentTool(rows, itemId, toolCallId);
  if (!tool) return;
  const field = tool.omittedFields?.find(entry => entry.location.part === part);
  if (field) {
    if (!permitsProjection(target, fieldProjection(field))) return;
    return !field.omission || field.omission.state === "deferred" ? field : undefined;
  }
  const projection = tool.result?.toolProjection ?? tool.toolProjection;
  if (!permitsProjection(target, projection)) return;
  return { location: target.location, toolProjection: fieldProjection(target), previousVersion: target.omission?.ref?.version };
}

export function TranscriptContentProvider({ children, client, sessionId, agentId, childSessionId, live, visible, loadContent, rows, generation }: {
  children: ReactNode;
  rows?: readonly TimelineRow[];
  generation?: number | undefined;
  client: ConversationSourceClient | null;
  sessionId: string | undefined;
  agentId?: string | undefined;
  childSessionId?: string | undefined;
  visible: boolean;
  live: boolean;
  loadContent: LoadContent;
}) {
  const [inline, setInline] = useState<InlineDocument>();
  const [viewer, setViewer] = useState<{ key: string; target: OmittedField }>();
  const openInline = useMemo(() => (doc: InlineDocument) => {
    setViewer(undefined);
    setInline(doc);
  }, []);
  const access = useMemo<ReadAccess | null>(() => {
    if (!client || !sessionId) return null;
    const key = expandedBlocksCache.scope(client, sessionId, agentId, childSessionId, generation);
    return {
      client, key, live, loadContent, query: createConversationSource(client).readBlock,
      scope: { sessionId: sessionId as SessionId, ...(agentId && { agentId: agentId as AgentId }),
        ...(childSessionId && { childSessionId: childSessionId as SessionId }) },
      openInline,
      open: target => { setInline(undefined); setViewer({ key, target }); },
    };
  }, [client, sessionId, agentId, childSessionId, loadContent, live, generation, openInline]);
  const key = access?.key;
  const local = inline && currentInlineDocument(inline, rows);
  const document = viewer && viewer.key === key ? documentTarget(viewer.target, rows) : undefined;
  useLayoutEffect(() => {
    if (!key || !client) return;
    const clear = () => { expandedBlocksCache.invalidate(key); setInline(undefined); };
    const stop = typeof client.subscribe === "function" ? onAuthorityReset(client as StudioClient, clear) : undefined;
    return () => { stop?.(); clear(); };
  }, [client, key, live]);
  useEffect(() => key && visible ? expandedBlocksCache.retain(key) : undefined, [key, visible]);
  useLayoutEffect(() => { if (inline && !local) setInline(undefined); }, [inline, local]);
  useLayoutEffect(() => { if (viewer && !document) setViewer(undefined); }, [viewer, document]);
  useLayoutEffect(() => { setInline(undefined); }, [key, sessionId, agentId, childSessionId, generation]);
  return <Access.Provider value={access}><LocalDocument.Provider value={openInline}>
    {children}
    {access && document && <TranscriptDocument key={blockReaderKey(access.key, document)}
      access={access} target={document} visible={visible} onClose={() => setViewer(undefined)} />}
    {local && <TranscriptDocument access={null} inline={local} visible={visible} onClose={() => setInline(undefined)} />}
  </LocalDocument.Provider></Access.Provider>;
}

export function ContentContinuation({ cursor }: { cursor: TranscriptContentCursor }) {
  const { t } = useI18n();
  const access = useTranscriptContent();
  const [status, setStatus] = useState<"ready" | "busy" | "failed">("ready");
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    setStatus("ready");
    return () => pending.current?.abort();
  }, [access?.key, cursor.itemId, cursor.blockIndex, cursor.version]);
  if (!access) return null;
  const load = async () => {
    const controller = pending.current = new AbortController();
    setStatus("busy");
    try {
      await access.loadContent(cursor, controller.signal);
      if (!controller.signal.aborted) setStatus("ready");
    } catch { if (!controller.signal.aborted) setStatus("failed"); }
  };
  return <button type="button" disabled={status === "busy"} className="md-content-more" onClick={() => void load()}>
    <Icon name="chevron-d" extra="sm" />{t(status === "busy" ? "content.loading" : status === "failed" ? "content.retry" : "content.continue")}
  </button>;
}
