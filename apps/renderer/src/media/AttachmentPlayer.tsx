import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { RichTextAtom } from "@omp-studio/studio-protocol";
import { ComposerDialog } from "../composer/ComposerDialog";
import { InternalResourceRouter } from "../content/resourceRoutes";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { readMediaBlob } from "./readMediaBlob";
import "./attachmentPlayer.css";

type Media = Extract<RichTextAtom, { type: "audio" | "video" }>;
type Target = { atom: Media; file?: File | undefined };
type OpenPlayer = (target: Target) => void;
const Player = createContext<OpenPlayer | null>(null);

export function AttachmentPlayerProvider({ children, client, sessionId, owner }: {
  children: ReactNode; client: StudioClient; sessionId: string | undefined; owner: string;
}) {
  const [target, setTarget] = useState<{ owner: string; sessionId: string | undefined; media: Target }>();
  const open = useCallback((media: Target) => setTarget({ owner, sessionId, media }), [owner, sessionId]);
  useEffect(() => { setTarget(undefined); }, [owner, sessionId]);
  return <Player.Provider value={open}>
    {children}
    {target && target.owner === owner && target.sessionId === sessionId && (
      <AttachmentDialog key={target.media.atom.link ?? `${target.media.atom.type}:${target.media.atom.n}`}
        {...target.media} client={client} sessionId={sessionId} onClose={() => setTarget(undefined)} />
    )}
  </Player.Provider>;
}

export function useAttachmentPlayer() {
  const play = useContext(Player);
  const routes = useContext(InternalResourceRouter);
  return routes?.child ? null : play;
}

function useMediaLabel(atom: Media) {
  const zh = useI18n().resolvedLanguage === "zh";
  return (atom.type === "audio" ? zh ? "音频" : "Audio" : zh ? "视频" : "Video") + atom.n;
}

export function MediaCapsule({ atom, payload }: { atom: Media; payload?: string }) {
  const play = useAttachmentPlayer();
  const routes = useContext(InternalResourceRouter);
  const label = useMediaLabel(atom);
  const link = atom.link;
  const open = link?.startsWith("local://attachment-") && play ? () => play({ atom })
    : link && !link.includes("://") && routes?.file && !routes.child ? () => routes.file!(link) : undefined;
  return <span className={`cm-chip cm-chip-${atom.type} is-static`} data-chip={payload}
    {...(open && { role: "button", tabIndex: 0, onClick: open, onKeyDown: event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
    } })}>
    <Icon name={atom.type === "audio" ? "speaker" : "play"} extra="sm" />
    <span className="cm-chip-label">{label}</span>
    {atom.type === "audio" && atom.duration !== undefined && <small>{Math.round(atom.duration)}s</small>}
  </span>;
}

function AttachmentDialog({ atom, file, client, sessionId, onClose }: Target & {
  client: StudioClient; sessionId: string | undefined; onClose(): void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const label = useMediaLabel(atom);
  const [media, setMedia] = useState<{ atom: Media; file: File | undefined; client: StudioClient; sessionId: string | undefined; url?: string; failed?: boolean }>();
  const current = media && media.atom === atom && media.file === file && media.client === client && media.sessionId === sessionId ? media : undefined;
  const url = current?.url;
  const failed = !!current?.failed;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let objectUrl: string | undefined;
    async function load() {
      const uri = atom.link;
      const blob = file ?? (sessionId && uri ? await readMediaBlob(
        offset => client.query("composer.attachment.read", { sessionId, uri, offset }), signal,
      ) : undefined);
      if (signal.aborted) return;
      if (!blob) { setMedia({ atom, file, client, sessionId, failed: true }); return; }
      objectUrl = URL.createObjectURL(blob);
      setMedia({ atom, file, client, sessionId, url: objectUrl });
    }
    void load().catch(() => { if (!signal.aborted) setMedia({ atom, file, client, sessionId, failed: true }); });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [atom, file, client, sessionId]);

  const MediaTag = atom.type;
  return <ComposerDialog className="attachment-player" aria-label={label} onDismiss={onClose}>
    <div className="modal-head">
      <Icon name={atom.type === "audio" ? "speaker" : "play"} />
      <strong>{label}</strong>
      {file && <span title={file.name}>{file.name}</span>}
      <button className="icon-btn" data-initial-focus type="button" onClick={onClose} aria-label={zh ? "关闭" : "Close"}><Icon name="x" /></button>
    </div>
    <div className="modal-body">
      {failed ? <p role="alert">{zh ? "无法播放此附件。请检查所属会话和媒体格式。" : "Can't play this attachment. Check the session and media format."}</p>
        : !url ? <p role="status">{zh ? "正在读取附件…" : "Loading attachment…"}</p>
        : <>
          {atom.type === "audio" && atom.waveform && <span className="attachment-waveform" aria-hidden>
            {atom.waveform.map((value, i) => <i key={i} style={{ height: `${Math.max(4, Math.min(100, value * 100))}%` }} />)}
          </span>}
          <MediaTag controls preload="metadata" src={url} aria-label={label} onError={() => setMedia({ atom, file, client, sessionId, failed: true })} />
        </>}
    </div>
  </ComposerDialog>;
}
