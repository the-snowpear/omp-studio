import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toolSummaryOnly, type TimelineRow } from "../conversation/conversationViewModel";
import { onAuthorityReset } from "../conversationWorkspace/projectReads";
import type { SessionId, StudioClient } from "@omp-studio/client-contract";
import type { AgentId, TranscriptContentCursor } from "@omp-studio/studio-protocol";
import { createConversationSource, type ConversationSourceClient } from "../conversation/conversationSource";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { expandedBlocksCache } from "./expandedBlocksCache";
import type { BlockQuery, BlockScope, OmittedField } from "./blockReader";
import { TranscriptDocument } from "./blocks/TranscriptDocument";

type LoadContent = (cursor: TranscriptContentCursor, signal: AbortSignal) => Promise<void>;
export type ReadAccess = {
  client: ConversationSourceClient;
  scope: BlockScope;
  key: string;
  query: BlockQuery;
  live: boolean;
  loadContent: LoadContent;
  open: (target: OmittedField) => void;
};

const Access = createContext<ReadAccess | null>(null);
export const useTranscriptContent = () => useContext(Access);

/** A detached document can outlive its virtualized card. Follow the canonical
 * row when a running receipt settles, including inline and inaccessible results. */
function documentTarget(target: OmittedField, rows?: readonly TimelineRow[]): OmittedField | undefined {
  const { itemId, toolCallId, part } = target.location;
  if (!rows || !toolCallId) return target;
  const row = rows.find(item => item.type === "assistant" && item.itemId === itemId);
  if (row?.type !== "assistant") return;
  const tool = row.segments.flatMap(segment => segment.type === "batch" ? segment.tools : [])
    .find(item => item.toolCallId === toolCallId);
  if (!tool || toolSummaryOnly(tool)) return;
  const field = tool.omittedFields?.find(entry => entry.location.part === part);
  if (field) return !field.omission || field.omission.state === "deferred" ? field : undefined;
  return { location: target.location, toolProjection: target.toolProjection, previousVersion: target.omission?.ref?.version };
}

export function TranscriptContentProvider({ children, client, sessionId, agentId, childSessionId, live, visible, loadContent, rows }: {
  children: ReactNode;
  rows?: readonly TimelineRow[];
  client: ConversationSourceClient | null;
  sessionId: string | undefined;
  agentId?: string | undefined;
  childSessionId?: string | undefined;
  visible: boolean;
  live: boolean;
  loadContent: LoadContent;
}) {
  const [viewer, setViewer] = useState<{ key: string; target: OmittedField }>();
  const access = useMemo<ReadAccess | null>(() => {
    if (!client || !sessionId) return null;
    const key = expandedBlocksCache.scope(client, sessionId, agentId, childSessionId);
    return {
      client, key, live, loadContent, query: createConversationSource(client).readBlock,
      scope: { sessionId: sessionId as SessionId, ...(agentId && { agentId: agentId as AgentId }),
        ...(childSessionId && { childSessionId: childSessionId as SessionId }) },
      open: target => setViewer({ key, target }),
    };
  }, [client, sessionId, agentId, childSessionId, loadContent, live]);
  const key = access?.key;
  const document = viewer && viewer.key === key ? documentTarget(viewer.target, rows) : undefined;
  useLayoutEffect(() => {
    if (!key || !client) return;
    const clear = () => expandedBlocksCache.invalidate(key);
    const stop = typeof client.subscribe === "function" ? onAuthorityReset(client as StudioClient, clear) : undefined;
    return () => { stop?.(); clear(); };
  }, [client, key, live]);
  useEffect(() => key && visible ? expandedBlocksCache.retain(key) : undefined, [key, visible]);
  useLayoutEffect(() => { if (viewer && !document) setViewer(undefined); }, [viewer, document]);
  return <Access.Provider value={access}>
    {children}
    {access && document && <TranscriptDocument key={JSON.stringify([key, document.location, document.omission?.ref?.version, document.toolProjection])}
      access={access} target={document} visible={visible} onClose={() => setViewer(undefined)} />}
  </Access.Provider>;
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
