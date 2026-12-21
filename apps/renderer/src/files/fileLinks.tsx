import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { isSystemFilePath } from "@omp-studio/client-contract";
import { useConversationView } from "../conversationWorkspace/Context";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewFile, previewFileBlob, previewPathKind } from "../preview/filesPreview";
import { useOpenFileBrowser } from "../fileBrowser/fileBrowserLinks";
import { useI18n } from "../i18n";
import { OmpResourceChip } from "../content/inline/OmpResourceChip";
import { isResourceCitation } from "../content/resourceRoutes";
import type { FileViewerActions } from "./fileActions";
import { FileLinkContextMenu } from "./FileLinkMenu";
import { parseFileReference, relativeFileReference, type FileReference } from "./references";
import { hasPathResolver, peekFilePathKind, resolvePathOnOpen, useFilePathKind } from "./pathResolution";

/** `rect`: open a new file window floating there (workbench coordinates), e.g. where an Explorer row was dropped. */
export interface FileOpenIntent extends FileReference {
  source?: "system";
  workspaceId?: string;
  ownerId?: string;
  targetId?: string | null;
  onOpened?: () => void;
  /** The caller can display an archived document when the original cannot be opened. */
  onUnavailable?: () => void;
  rect?: { x: number; y: number; width: number; height: number };
  /** Preferred dock region when opening a new file tab (default: floating window). */
  region?: "right" | "float";
  /** When true, also moves an already-open file panel into `region`. */
  forceRegion?: boolean;
}
type Opener = (intent: FileOpenIntent) => void;
const openers = new Map<string, Opener>();
export function registerFileOpener(owner: string, open: Opener) { openers.set(owner, open); return () => { if (openers.get(owner) === open) openers.delete(owner); }; }

export interface FileOwnerContext {
  readonly actions: FileViewerActions | undefined;
  readonly workspaceId: string | undefined;
  readonly targetId: string | null;
}
const ownerContextGetters = new Map<string, () => FileOwnerContext>();
const ownerContextListeners = new Set<() => void>();
const subscribeOwnerContext = (listener: () => void) => {
  ownerContextListeners.add(listener);
  return () => { ownerContextListeners.delete(listener); };
};
export function registerFileOwnerContext(owner: string, getter: () => FileOwnerContext) {
  ownerContextGetters.set(owner, getter);
  for (const listener of ownerContextListeners) listener();
  return () => {
    if (ownerContextGetters.get(owner) === getter) {
      ownerContextGetters.delete(owner);
      for (const listener of ownerContextListeners) listener();
    }
  };
}
export function getFileOwnerContext(owner: string): FileOwnerContext | undefined {
  return ownerContextGetters.get(owner)?.();
}

export const FileDocumentContext = createContext<{ targetId: string | null; workspaceId: string; basePath: string; preview: boolean; source?: "system" } | null>(null);
export function useOpenFile() {
  const view = useConversationView();
  return (intent: FileOpenIntent) => {
    const owner = intent.ownerId ?? view?.document.id ?? "standalone";
    const open = openers.get(owner);
    if (open) { open(intent); return true; }
    return false;
  };
}

function fileDisplayName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return index >= 0 ? trimmed.slice(index + 1) : trimmed || path;
}

export function useToolFileLink({
  path,
  line,
  column,
  endLine,
  endColumn,
  allowDirectory = false,
  probe = true,
  defaultRegion = "right",
}: {
  path: string | undefined;
  line?: number | undefined;
  column?: number | undefined;
  endLine?: number | undefined;
  endColumn?: number | undefined;
  allowDirectory?: boolean | undefined;
  probe?: boolean | undefined;
  defaultRegion?: "right" | "float" | undefined;
}) {
  const view = useConversationView();
  const mode = usePreviewMode();
  const openFile = useOpenFile();
  const openBrowser = useOpenFileBrowser();
  const { t } = useI18n();
  const [opening, setOpening] = useState(false);
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const owner = view?.document.id ?? "standalone";
  const hasOwnerContext = useSyncExternalStore(subscribeOwnerContext, () => ownerContextGetters.has(owner), () => false);
  const ownerCtx = hasOwnerContext ? ownerContextGetters.get(owner)?.() : undefined;
  const preview = mode.preview;
  const trimmed = path?.trim();
  const trailingSlash = trimmed !== undefined && /[\\/]$/.test(trimmed);
  const cleanPath = trimmed === undefined ? undefined : (trailingSlash ? trimmed.replace(/[\\/]+$/, "") || trimmed : trimmed);
  const system = cleanPath !== undefined && isSystemFilePath(cleanPath);
  const targetId = view?.document.ref.targetId ?? ownerCtx?.targetId ?? null;
  const workspaceId = system ? "" : (view?.document.ref.workspaceId ?? ownerCtx?.workspaceId);
  const target = { targetId, workspaceId: workspaceId ?? "" };
  const shouldProbe = !preview && probe && cleanPath !== undefined && (system || workspaceId !== undefined) && !isNetworkPath(cleanPath);
  const { kind: reported, refresh } = useFilePathKind(shouldProbe ? cleanPath : undefined, target);

  let kind: "file" | "directory" | "missing" | "deferred" | undefined;
  if (cleanPath === undefined) {
    kind = undefined;
  } else if (preview) {
    kind = (trailingSlash && allowDirectory) || previewPathKind(cleanPath) === "directory" ? "directory" : "file";
  } else if (isNetworkPath(cleanPath)) {
    kind = "deferred";
  } else if (shouldProbe) {
    kind = reported;
  } else if (!probe && (system || workspaceId !== undefined)) {
    const cached = peekFilePathKind(owner, cleanPath, target);
    kind = cached ?? (hasPathResolver(owner) || openers.has(owner) ? (trailingSlash && allowDirectory ? "directory" : "file") : undefined);
  } else {
    kind = undefined;
  }

  const openable = cleanPath !== undefined && (kind === "file" || kind === "directory" || kind === "deferred");

  const activate = useCallback(async (options?: { region?: "right" | "float"; forceRegion?: boolean }) => {
    if (cleanPath === undefined || !openable || opening) return;
    setOpening(true);
    try {
      const resolved = preview
        ? kind
        : hasPathResolver(owner)
          ? await resolvePathOnOpen(owner, cleanPath, target)
          : kind;
      if (resolved === "directory") {
        openBrowser({ path: cleanPath, ...(workspaceId ? { workspaceId } : {}), targetId });
      } else if (resolved === "file") {
        openFile({
          path: cleanPath,
          ...(line !== undefined ? { line } : {}),
          ...(column !== undefined ? { column } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
          ...(endColumn !== undefined ? { endColumn } : {}),
          ...(workspaceId === undefined ? {} : { workspaceId }),
          targetId,
          ...(system ? { source: "system" } : {}),
          region: options?.region ?? defaultRegion,
          ...(options?.forceRegion ? { forceRegion: true } : {}),
        });
      }
    } finally {
      setOpening(false);
    }
  }, [cleanPath, column, endLine, endColumn, defaultRegion, kind, line, openBrowser, openFile, openable, opening, owner, preview, system, target, targetId, workspaceId]);

  const onContextMenu = useCallback((event: ReactMouseEvent<HTMLElement>) => {
    if (!openable) return;
    event.preventDefault();
    event.stopPropagation();
    setMenuPoint({ x: event.clientX, y: event.clientY });
  }, [openable]);

  const closeMenu = useCallback(() => setMenuPoint(null), []);

  const tip = openable ? t("shell.fileOpenTip") : undefined;

  const menu = menuPoint !== null && openable && cleanPath !== undefined ? (
    <FileLinkContextMenu
      point={menuPoint}
      target={{
        path: cleanPath,
        name: fileDisplayName(cleanPath),
        kind: kind === "directory" ? "directory" : kind === "deferred" ? "deferred" : "file",
        ...(line !== undefined ? { line } : {}),
        ...(endLine !== undefined ? { endLine } : {}),
        system,
        workspaceId: workspaceId || undefined,
        targetId,
      }}
      preview={preview}
      actions={getFileOwnerContext(owner)?.actions}
      onClose={closeMenu}
      onOpenRight={() => { void activate({ region: "right", forceRegion: true }); }}
      onOpenFloat={() => { void activate({ region: "float", forceRegion: true }); }}
      onOpenBrowser={() => { openBrowser({ path: cleanPath, ...(workspaceId ? { workspaceId } : {}), targetId }); }}
    />
  ) : null;

  return {
    openable,
    opening,
    kind,
    tip,
    refresh: preview ? undefined : refresh,
    activate,
    onContextMenu,
    menu,
  };
}

export function FileLink({ href, children, inline = false }: { href: string; children: ReactNode; inline?: boolean }) {
  const document = useContext(FileDocumentContext), open = useOpenFile(), openBrowser = useOpenFileBrowser();
  const view = useConversationView(), mode = usePreviewMode();
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh";
  const [opening, setOpening] = useState(false), [failure, setFailure] = useState<"missing" | "unavailable">();
  const [menuPoint, setMenuPoint] = useState<{ x: number; y: number } | null>(null);
  const preview = document?.preview ?? mode.preview;
  const reference = parseFileReference(href, !inline);
  const path = reference && (document ? relativeFileReference(document.basePath, reference.path) : reference.path);
  const system = document?.source === "system" || (path !== null && isSystemFilePath(path));
  const owner = view?.document.id ?? "standalone";
  const targetId = document ? document.targetId : view?.document.ref.targetId ?? null;
  const workspaceId = system ? "" : document?.workspaceId ?? view?.document.ref.workspaceId;
  const target = { targetId, workspaceId: workspaceId ?? "" };
  // Network references stay clickable and skip the automatic query.
  const probe = !preview && (system || workspaceId !== undefined) && path !== null && !isNetworkPath(path);
  const { kind: reported, refresh } = useFilePathKind(probe ? path : undefined, target);
  const kind = path === null ? undefined : preview ? previewPathKind(path) : isNetworkPath(path) ? "deferred" : reported;
  useEffect(() => { setFailure(undefined); }, [path, targetId, workspaceId, preview]);
  useEffect(() => { if (kind === "file" || kind === "directory") setFailure(undefined); }, [kind]);
  if (isResourceCitation(href)) return <OmpResourceChip uri={href} readOnly>{children}</OmpResourceChip>;
  if (!reference || path === null) return <>{children}</>;
  const message = failure === "missing" ? (zh ? "路径不存在" : "Path does not exist")
    : failure === "unavailable" ? (zh ? "暂时无法确认此路径，请重试" : "Unable to resolve this path right now. Try again.") : undefined;
  const clickable = kind === "file" || kind === "directory" || kind === "deferred";
  const openResolved = async (options?: { region?: "right" | "float"; forceRegion?: boolean }) => {
    if (opening) return;
    setOpening(true); setFailure(undefined);
    try {
      const resolved = preview ? kind : await resolvePathOnOpen(owner, path, target);
      if (resolved === "directory") openBrowser({ path, ...(workspaceId ? { workspaceId } : {}), targetId });
      else if (resolved === "file") {
        if (!open({
          ...reference,
          path,
          ...(workspaceId === undefined ? {} : { workspaceId }),
          targetId,
          ...(system ? { source: "system" } : {}),
          ...(options?.region ? { region: options.region } : {}),
          ...(options?.forceRegion ? { forceRegion: true } : {}),
        })) setFailure("unavailable");
      } else setFailure(resolved === "missing" ? "missing" : "unavailable");
    } finally { setOpening(false); }
  };
  return <span className="file-path-reference" onMouseEnter={preview ? undefined : refresh} onFocus={preview ? undefined : refresh} tabIndex={kind === "missing" && !preview ? 0 : undefined}>
    {clickable ? <a href={href} className={`file-reference${kind === "directory" ? " is-directory" : kind === "deferred" ? " is-deferred" : ""}`}
      aria-busy={opening || undefined} data-tip={opening ? (zh ? "正在确认路径…" : "Checking path…") : kind === "deferred" ? (zh ? "点击确认并打开此路径" : "Check and open this path") : undefined}
      onContextMenu={event => {
        event.preventDefault();
        event.stopPropagation();
        setMenuPoint({ x: event.clientX, y: event.clientY });
      }}
      onClick={event => {
        event.preventDefault();
        void openResolved();
      }}>{children}</a> : children}
    {message ? <span className="file-path-notice" role="status">{message}</span> : null}
    {menuPoint !== null && clickable ? (
      <FileLinkContextMenu
        point={menuPoint}
        target={{
          path,
          name: fileDisplayName(path),
          kind: kind === "directory" ? "directory" : kind === "deferred" ? "deferred" : "file",
          ...(reference.line !== undefined ? { line: reference.line } : {}),
          ...(reference.endLine !== undefined ? { endLine: reference.endLine } : {}),
          system,
          workspaceId: workspaceId || undefined,
          targetId,
        }}
        preview={preview}
        actions={getFileOwnerContext(owner)?.actions}
        onClose={() => setMenuPoint(null)}
        onOpenRight={() => { void openResolved({ region: "right", forceRegion: true }); }}
        onOpenFloat={() => { void openResolved({ region: "float", forceRegion: true }); }}
        onOpenBrowser={() => { openBrowser({ path, ...(workspaceId ? { workspaceId } : {}), targetId }); }}
      />
    ) : null}
  </span>;
}

const isNetworkPath = (path: string) => /^[\\/]{2}/.test(path);

export function LocalFileImage({ src, alt }: { src: string; alt: string }) {
  const context = useContext(FileDocumentContext), view = useConversationView(), mode = usePreviewMode();
  const [url, setUrl] = useState<string>();
  const targetId = context ? context.targetId : view?.document.ref.targetId ?? null;
  const workspaceId = context?.workspaceId ?? view?.document.ref.workspaceId;
  const preview = context?.preview ?? mode.preview;
  const reference = parseFileReference(src, true)?.path ?? src;
  const path = context ? relativeFileReference(context.basePath, reference) : reference;
  const network = isNetworkPath(path);
  const isSystem = context?.source === "system" || isSystemFilePath(path);
  useEffect(() => {
    setUrl(undefined);
    let active = true, id: string | undefined, blob: string | undefined;
    if (preview) {
      void previewFileBlob(previewFile(path, workspaceId ?? "preview")).then(value => { if (value && active) { blob = URL.createObjectURL(value); setUrl(blob); } });
      return () => { active = false; if (blob) URL.revokeObjectURL(blob); };
    }
    const api = globalThis.ompStudioChrome?.files;
    if (globalThis.OMP_STUDIO_WEB_ENTRY && !network && (isSystem || workspaceId)) {
      setUrl(`/api/web/file?${new URLSearchParams({ workspaceId: workspaceId ?? "", path, ...(isSystem ? { source: "system" } : {}) })}`);
      return;
    }
    if (network || !api || !workspaceId && !isSystem) return;
    void api.open({ targetId, workspaceId: isSystem ? "" : (workspaceId ?? ""), path, ...(isSystem ? { source: "system" } : {}) }).then(resource => { id = resource.id; if (active) setUrl(resource.url); else void api.release(id); }).catch(() => { if (active) setUrl(undefined); });
    return () => { active = false; if (id) void api.release(id); };
  }, [path, network, isSystem, preview, targetId, workspaceId]);
  if (!preview && network) return <FileLink href={src}>{alt || src}</FileLink>;
  return url ? <img src={url} alt={alt} decoding="async" /> : <span className="file-muted">{alt || src}</span>;
}
