import "./ssh.css";
import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { SystemFileMutationResult } from "@omp-studio/client-contract";
import { Icon, type IconName } from "../icons";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { useExecutionTarget, useExecutionTargets } from "./ExecutionTargets";
import { RemoteHostLabel } from "./RemoteHostLabel";
import type { RemoteHostBadgeInfo } from "./remoteHostBadge";

export interface RemoteDirectoryPickerViewProps {
  readonly active: boolean;
  readonly targetId: string;
  readonly kind: "ssh" | "wsl";
  readonly hostName: string;
  readonly badge: RemoteHostBadgeInfo;
  readonly initialPath?: string | undefined;
  readonly confirmLabel?: string | undefined;
  readonly backLabel?: string | undefined;
  readonly titleId?: string | undefined;
  readonly busy?: boolean;
  readonly onBack?: () => void;
  readonly onConfirm: (selectedPath: string) => Promise<void> | void;
  readonly onClose: () => void;
}

export interface RemoteDirectoryPickerDialogProps {
  readonly open: boolean;
  readonly targetId: string;
  readonly kind: "ssh" | "wsl";
  readonly hostName: string;
  readonly badge: RemoteHostBadgeInfo;
  readonly initialPath?: string | undefined;
  readonly confirmLabel?: string | undefined;
  readonly busy?: boolean;
  readonly onConfirm: (selectedPath: string) => Promise<void> | void;
  readonly onClose: () => void;
}

interface FolderEntry {
  readonly name: string;
  readonly path: string;
  readonly modified?: number;
  readonly hidden?: boolean;
  readonly denied?: boolean;
  readonly isProject?: boolean;
}

interface QuickPlace {
  readonly id: string;
  readonly label: string;
  readonly labelKey?: string;
  readonly path: string;
  readonly icon: IconName;
  readonly group: "quick" | "drives" | "projects";
}

interface PathSegment {
  readonly label: string;
  readonly path: string;
}

type SortField = "name" | "modified";
type SortOrder = "asc" | "desc";

function detectSeparator(path: string, platform?: "linux" | "win32" | "darwin"): "/" | "\\" {
  if (platform === "win32") return "\\";
  if (/^[a-zA-Z]:[\\/]/u.test(path) || path.includes("\\")) return "\\";
  return "/";
}

function parentPathOf(path: string, sep: "/" | "\\"): string {
  const trimmed = path.trim();
  if (!trimmed) return sep;
  if (sep === "\\") {
    const normalized = trimmed.replace(/\//g, "\\").replace(/\\+$/, "");
    if (/^[a-zA-Z]:$/u.test(normalized)) return `${normalized}\\`;
    const idx = normalized.lastIndexOf("\\");
    if (idx <= 2) return normalized.slice(0, 3) || `${normalized}\\`;
    return normalized.slice(0, idx);
  }
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return "/";
  const idx = normalized.lastIndexOf("/");
  return idx <= 0 ? "/" : normalized.slice(0, idx);
}

function splitPathSegments(path: string, sep: "/" | "\\"): PathSegment[] {
  const trimmed = path.trim();
  if (!trimmed) return [];
  if (sep === "\\") {
    const normalized = trimmed.replace(/\//g, "\\").replace(/\\+$/, "");
    const parts = normalized.split("\\").filter(Boolean);
    if (!parts.length) return [];
    const result: PathSegment[] = [];
    let current = "";
    parts.forEach((part, index) => {
      if (index === 0) {
        current = `${part}\\`;
        result.push({ label: part, path: current });
      } else {
        current = current.endsWith("\\") ? `${current}${part}` : `${current}\\${part}`;
        result.push({ label: part, path: current });
      }
    });
    return result;
  }
  const normalized = trimmed.replace(/\/+$/, "");
  if (!normalized || normalized === "/") return [{ label: "/", path: "/" }];
  const parts = normalized.split("/").filter(Boolean);
  const result: PathSegment[] = [{ label: "/", path: "/" }];
  let current = "";
  for (const part of parts) {
    current = `${current}/${part}`;
    result.push({ label: part, path: current });
  }
  return result;
}

function joinPath(base: string, name: string, sep: "/" | "\\"): string {
  if (!base) return name;
  return base.endsWith(sep) ? `${base}${name}` : `${base}${sep}${name}`;
}

function formatModifiedTime(ms: number | undefined, zh: boolean): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  try {
    return new Date(ms).toLocaleDateString(zh ? "zh-CN" : "en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    return "—";
  }
}

/* ---------- Preview Virtual Filesystem ---------- */
interface PreviewDirSeed {
  readonly folders: readonly { name: string; modified: number; hidden?: boolean; isProject?: boolean }[];
}

function buildPreviewFs(isWsl: boolean): Record<string, PreviewDirSeed> {
  const now = Date.parse("2026-12-10T10:00:00Z");
  const day = 86_400_000;
  if (isWsl) {
    return {
      "/": {
        folders: [
          { name: "home", modified: now - day },
          { name: "mnt", modified: now - day * 3 },
          { name: "opt", modified: now - day * 10 },
          { name: "var", modified: now - day * 14 },
        ],
      },
      "/home": { folders: [{ name: "dev", modified: now - day }] },
      "/home/dev": {
        folders: [
          { name: "project", modified: now - day },
          { name: "ml-worker", modified: now - day * 2, isProject: true },
          { name: "Downloads", modified: now - day * 4 },
          { name: ".config", modified: now - day * 5, hidden: true },
          { name: ".local", modified: now - day * 8, hidden: true },
        ],
      },
      "/home/dev/project": {
        folders: [
          { name: "omp-studio", modified: now - 3_600_000, isProject: true },
          { name: "services-api", modified: now - day },
          { name: "scripts", modified: now - day * 4 },
          { name: ".git", modified: now - day, hidden: true },
        ],
      },
      "/home/dev/project/omp-studio": {
        folders: [
          { name: "apps", modified: now - 3_600_000 },
          { name: "packages", modified: now - day },
          { name: "docs", modified: now - day * 2 },
        ],
      },
      "/home/dev/project/services-api": {
        folders: [
          { name: "cmd", modified: now - day },
          { name: "internal", modified: now - day * 2 },
        ],
      },
      "/mnt": { folders: [{ name: "c", modified: now - day * 2 }, { name: "d", modified: now - day * 2 }] },
      "/mnt/c": { folders: [{ name: "Users", modified: now - day * 2 }] },
    };
  }
  return {
    "/": {
      folders: [
        { name: "srv", modified: now - day },
        { name: "home", modified: now - day * 2 },
        { name: "opt", modified: now - day * 8 },
        { name: "var", modified: now - day * 12 },
      ],
    },
    "/srv": {
      folders: [
        { name: "prod-api", modified: now - 3_600_000, isProject: true },
        { name: "worker-pool", modified: now - day },
        { name: "gateway", modified: now - day * 3 },
        { name: ".cache", modified: now - day * 6, hidden: true },
      ],
    },
    "/srv/prod-api": {
      folders: [
        { name: "src", modified: now - 3_600_000 },
        { name: "deploy", modified: now - day },
        { name: "migrations", modified: now - day * 4 },
        { name: ".github", modified: now - day * 5, hidden: true },
      ],
    },
    "/srv/worker-pool": {
      folders: [
        { name: "jobs", modified: now - day },
        { name: "config", modified: now - day * 3 },
      ],
    },
    "/home": { folders: [{ name: "dev", modified: now - day * 2 }] },
    "/home/dev": {
      folders: [
        { name: "workspace", modified: now - day },
        { name: "sandbox", modified: now - day * 5 },
        { name: ".ssh", modified: now - day * 9, hidden: true },
      ],
    },
  };
}

export function RemoteDirectoryPickerView({
  active,
  targetId,
  kind,
  hostName,
  badge,
  initialPath,
  confirmLabel,
  backLabel,
  titleId = "rdpTitle",
  busy: externalBusy = false,
  onBack,
  onConfirm,
  onClose,
}: RemoteDirectoryPickerViewProps) {
  const { t, resolvedLanguage } = useI18n();
  const window = surfaceWindow(useSurfaceDocument());
  const zh = resolvedLanguage === "zh";
  const target = useExecutionTarget();
  const registry = useExecutionTargets();
  const { preview, marks } = usePreviewMode();
  const isWsl = kind === "wsl";

  const [currentPath, setCurrentPath] = useState("");
  const [parentPath, setParentPath] = useState("");
  const [separator, setSeparator] = useState<"/" | "\\">("/");
  const [homePath, setHomePath] = useState<string | undefined>();
  const [places, setPlaces] = useState<readonly QuickPlace[]>([]);
  const projectRootsRef = useRef<Set<string>>(new Set());
  const [entries, setEntries] = useState<readonly FolderEntry[]>([]);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [backStack, setBackStack] = useState<readonly string[]>([]);
  const [forwardStack, setForwardStack] = useState<readonly string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [filter, setFilter] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [sortField, setSortField] = useState<SortField>("name");
  const [sortOrder, setSortOrder] = useState<SortOrder>("asc");
  const [addressDraft, setAddressDraft] = useState("");
  const [canCreateFolder, setCanCreateFolder] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState("");
  const [newFolderBusy, setNewFolderBusy] = useState(false);
  const [previewExtraFolders, setPreviewExtraFolders] = useState<Record<string, FolderEntry[]>>({});

  const navSeq = useRef(0);
  const fsModeRef = useRef<"unknown" | "fs" | "legacy">("unknown");
  const userEditedAddressRef = useRef(false);
  const currentPathRef = useRef("");
  currentPathRef.current = currentPath;
  const filterInputRef = useRef<HTMLInputElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const newFolderInputRef = useRef<HTMLInputElement>(null);
  const crumbsRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = crumbsRef.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [currentPath]);

  const previewFs = useMemo(() => buildPreviewFs(isWsl), [isWsl]);

  const loadPlaces = useCallback(async () => {
    if (preview) {
      const home = "/home/dev";
      setHomePath(home);
      setSeparator("/");
      setCanCreateFolder(true);
      const quick: QuickPlace[] = [
        { id: "home", label: home, labelKey: "shell.rdpPlaceHome", path: home, icon: "home", group: "quick" },
        ...(isWsl
          ? [{ id: "project", label: "project", path: "/home/dev/project", icon: "folder" as const, group: "quick" as const }]
          : [{ id: "srv", label: "/srv", path: "/srv", icon: "folder" as const, group: "quick" as const }]),
        { id: "root", label: "/", path: "/", icon: "drive", group: "drives" },
        ...(isWsl
          ? [{ id: "proj-omp", label: "omp-studio", path: "/home/dev/project/omp-studio", icon: "folder-open" as const, group: "projects" as const }]
          : [{ id: "proj-api", label: "prod-api", path: "/srv/prod-api", icon: "folder-open" as const, group: "projects" as const }]),
      ];
      setPlaces(quick);
      return;
    }

    // Attempt rich fs.places via remote client; gracefully degrade to basic places if unavailable.
    try {
      const client = await registry.readyClient(targetId);
      if (typeof client.query === "function") {
        const [system, projects] = await Promise.all([
          client.query("fs.places", {}),
          client.query("projects.list", {}).catch(() => ({ workspaces: [] })),
        ]);
        fsModeRef.current = "fs";
        const sep = system.separator === "\\" ? "\\" : "/";
        setSeparator(sep);
        setHomePath(system.home);
        setCanCreateFolder(true);
        const quickLabels = {
          home: "shell.rdpPlaceHome", desktop: "shell.rdpPlaceDesktop", downloads: "shell.rdpPlaceDownloads",
          documents: "shell.rdpPlaceDocuments", pictures: "shell.rdpPlacePictures",
        };
        const quickIcons: Record<string, IconName> = {
          home: "home",
          desktop: "monitor",
          downloads: "download",
          documents: "doc",
          pictures: "image",
        };
        const next: QuickPlace[] = [];
        const seen = new Set<string>();
        const pushPlace = (place: QuickPlace) => {
          const key = `${place.group}:${place.path}`;
          if (!place.path || seen.has(key)) return;
          seen.add(key);
          next.push(place);
        };
        if (initialPath) {
          pushPlace({ id: "recent", label: initialPath, labelKey: "shell.rdpPlaceRecent", path: initialPath, icon: "clock", group: "quick" });
        }
        for (const item of system.quick) {
          pushPlace({
            id: `quick:${item.kind}`,
            label: item.label, labelKey: quickLabels[item.kind],
            path: item.path,
            icon: quickIcons[item.kind] ?? "folder",
            group: "quick",
          });
        }
        for (const volume of system.volumes) {
          pushPlace({
            id: `drive:${volume.path}`,
            label: volume.label ? `${volume.label} (${volume.path})` : volume.path,
            path: volume.path,
            icon: "drive",
            group: "drives",
          });
        }
        const roots = new Set<string>();
        for (const ws of projects.workspaces) {
          if (ws.root) {
            roots.add(ws.root);
            pushPlace({
              id: `project:${ws.workspaceId}`,
              label: ws.name,
              path: ws.root,
              icon: "folder-open",
              group: "projects",
            });
          }
        }
        projectRootsRef.current = roots;
        setPlaces(next);
        return;
      }
    } catch {
      fsModeRef.current = "legacy";
    }

    // Legacy fallback: derive minimal quick places from initialPath / root.
    setCanCreateFolder(false);
    const sep = detectSeparator(initialPath ?? "", badge.platformLabel?.startsWith("Windows") ? "win32" : "linux");
    setSeparator(sep);
    const fallback: QuickPlace[] = [];
    if (initialPath) {
      fallback.push({ id: "recent", label: initialPath, labelKey: "shell.rdpPlaceRecent", path: initialPath, icon: "clock", group: "quick" });
    }
    if (sep === "/") {
      fallback.push({ id: "root", label: "/", path: "/", icon: "drive", group: "drives" });
    }
    setPlaces(fallback);
  }, [preview, isWsl, registry, targetId, initialPath, badge.platformLabel]);

  const loadDirectory = useCallback(async (
    requestedPath: string | undefined,
    navMode: "push" | "replace" | "back" | "forward",
    hiddenFlag: boolean,
  ) => {
    const seq = ++navSeq.current;
    if (navMode !== "replace" && requestedPath !== currentPathRef.current) {
      setSelectedPath(null);
      setFilter("");
    }
    setLoading(true);
    setError(undefined);
    setCreatingFolder(false);

    const prevPath = currentPathRef.current;
    const expanded = requestedPath?.trim()
      ? (requestedPath.trim().startsWith("~") && homePath
        ? `${homePath}${requestedPath.trim().slice(1)}`
        : requestedPath.trim())
      : undefined;

    try {
      let resolvedPath = expanded ?? (isWsl ? "/home/dev/project" : "/srv/prod-api");
      let resolvedParent = "/";
      let loadedEntries: FolderEntry[] = [];
      let detectedSep: "/" | "\\" = separator;

      if (preview) {
        const normalized = resolvedPath.replace(/\/+$/, "") || "/";
        resolvedPath = normalized;
        resolvedParent = parentPathOf(normalized, "/");
        detectedSep = "/";
        const seed = previewFs[normalized];
        const baseFolders: FolderEntry[] = (seed?.folders ?? []).map((item) => ({
          name: item.name,
          path: joinPath(normalized, item.name, "/"),
          modified: item.modified,
          ...(item.hidden ? { hidden: true } : {}),
          ...(item.isProject ? { isProject: true } : {}),
        }));
        const extras = previewExtraFolders[normalized] ?? [];
        loadedEntries = [...baseFolders, ...extras].filter((item) => hiddenFlag || !item.hidden);
      } else if (fsModeRef.current !== "legacy" && expanded) {
        try {
          const client = await registry.readyClient(targetId);
          if (typeof client.query === "function") {
            const listed = await client.query("fs.list", { path: expanded, showHidden: hiddenFlag });
            fsModeRef.current = "fs";
            resolvedPath = listed.path;
            detectedSep = detectSeparator(listed.path);
            resolvedParent = parentPathOf(listed.path, detectedSep);
            loadedEntries = listed.entries
              .filter((entry) => entry.type === "dir")
              .map((entry) => ({
                name: entry.name,
                path: entry.path,
                ...(entry.mtimeMs !== undefined ? { modified: entry.mtimeMs } : {}),
                ...(entry.hidden ? { hidden: true } : {}),
                ...(entry.denied ? { denied: true } : {}),
                ...(projectRootsRef.current.has(entry.path) ? { isProject: true } : {}),
              }));
          } else {
            throw new Error("no-fs-query");
          }
        } catch (fsError) {
          // If fs.list is unsupported by this Host, fall back seamlessly to api.directories.
          const code = (fsError as { code?: string })?.code;
          const msg = fsError instanceof Error ? fsError.message : String(fsError);
          const isUnsupported = msg === "no-fs-query"
            || code === "CAPABILITY_UNAVAILABLE"
            || /fs\.list|Unknown query/i.test(msg);
          if (!isUnsupported && fsModeRef.current === "fs") {
            throw fsError;
          }
          fsModeRef.current = "legacy";
          setCanCreateFolder(false);
          if (!target.api) throw fsError;
          const legacy = await target.api.directories(targetId, expanded);
          resolvedPath = legacy.path;
          detectedSep = detectSeparator(legacy.path);
          resolvedParent = legacy.parent || parentPathOf(legacy.path, detectedSep);
          loadedEntries = legacy.directories
            .filter((dir) => hiddenFlag || !dir.name.startsWith("."))
            .map((dir) => ({
              name: dir.name,
              path: dir.path,
              ...(dir.name.startsWith(".") ? { hidden: true } : {}),
            }));
        }
      } else {
        if (!target.api) throw new Error(zh ? "远程连接不可用" : "Remote connection unavailable");
        const legacy = await target.api.directories(targetId, expanded);
        resolvedPath = legacy.path;
        detectedSep = detectSeparator(legacy.path);
        resolvedParent = legacy.parent || parentPathOf(legacy.path, detectedSep);
        loadedEntries = legacy.directories
          .filter((dir) => hiddenFlag || !dir.name.startsWith("."))
          .map((dir) => ({
            name: dir.name,
            path: dir.path,
            ...(dir.name.startsWith(".") ? { hidden: true } : {}),
          }));
      }

      if (seq !== navSeq.current) return;
      setSeparator(detectedSep);
      setCurrentPath(resolvedPath);
      if (!userEditedAddressRef.current) {
        setAddressDraft(resolvedPath);
      }
      setParentPath(resolvedParent);
      setEntries(loadedEntries);
      setSelectedPath(selected => selected && loadedEntries.some(entry => entry.path === selected) ? selected : null);

      if (navMode === "push" && prevPath && prevPath !== resolvedPath) {
        setBackStack((stack) => [...stack.slice(-31), prevPath]);
        setForwardStack([]);
      }
    } catch (cause) {
      if (seq !== navSeq.current) return;
      setError(hostErrorMessage(cause, zh ? "无法读取远端目录" : "Unable to load remote directory"));
    } finally {
      if (seq === navSeq.current) setLoading(false);
    }
  }, [preview, previewFs, previewExtraFolders, homePath, isWsl, separator, registry, targetId, target.api, zh]);

  // Reset & initialize when view activates or target changes.
  useEffect(() => {
    if (!active) return;
    fsModeRef.current = "unknown";
    userEditedAddressRef.current = false;
    setBackStack([]);
    setForwardStack([]);
    setSelectedPath(null);
    setFilter("");
    setError(undefined);
    setCreatingFolder(false);
    setNewFolderName("");
    if (initialPath) setAddressDraft(initialPath);
    const sequence = navSeq.current;
    void loadPlaces().then(() => {
      if (sequence === navSeq.current) void loadDirectory(initialPath || undefined, "replace", showHidden);
    });
    return () => { navSeq.current++; };
    // Intentionally only trigger when opening for a target/path.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, targetId]);

  useEffect(() => {
    if (creatingFolder) {
      newFolderInputRef.current?.focus();
    }
  }, [creatingFolder]);

  const navigateTo = useCallback((nextPath: string) => {
    userEditedAddressRef.current = false;
    void loadDirectory(nextPath, "push", showHidden);
  }, [loadDirectory, showHidden]);

  const goBack = useCallback(() => {
    if (!backStack.length || loading) return;
    userEditedAddressRef.current = false;
    const prev = backStack[backStack.length - 1]!;
    setBackStack((stack) => stack.slice(0, -1));
    if (currentPath) setForwardStack((stack) => [...stack.slice(-31), currentPath]);
    void loadDirectory(prev, "back", showHidden);
  }, [backStack, currentPath, loadDirectory, loading, showHidden]);

  const goForward = useCallback(() => {
    if (!forwardStack.length || loading) return;
    userEditedAddressRef.current = false;
    const next = forwardStack[forwardStack.length - 1]!;
    setForwardStack((stack) => stack.slice(0, -1));
    if (currentPath) setBackStack((stack) => [...stack.slice(-31), currentPath]);
    void loadDirectory(next, "forward", showHidden);
  }, [forwardStack, currentPath, loadDirectory, loading, showHidden]);

  const canGoUp = Boolean(currentPath && parentPath && parentPath !== currentPath);
  const goUp = useCallback(() => {
    if (!canGoUp || loading) return;
    navigateTo(parentPath);
  }, [canGoUp, loading, navigateTo, parentPath]);

  const refresh = useCallback(() => {
    if (!currentPath || loading) return;
    void loadDirectory(currentPath, "replace", showHidden);
  }, [currentPath, loadDirectory, loading, showHidden]);

  const toggleHidden = useCallback(() => {
    const next = !showHidden;
    setShowHidden(next);
    if (currentPath) {
      void loadDirectory(currentPath, "replace", next);
    }
  }, [showHidden, currentPath, loadDirectory]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortOrder((order) => (order === "asc" ? "desc" : "asc"));
    } else {
      setSortField(field);
      setSortOrder(field === "modified" ? "desc" : "asc");
    }
  };

  const visibleEntries = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    const filtered = query
      ? entries.filter((entry) => entry.name.toLocaleLowerCase().includes(query))
      : entries;
    const dir = sortOrder === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortField === "modified") {
        const diff = ((a.modified ?? 0) - (b.modified ?? 0)) * dir;
        if (diff !== 0) return diff;
      }
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }) * dir;
    });
  }, [entries, filter, sortField, sortOrder]);

  const handleCreateFolder = async () => {
    const name = newFolderName.trim();
    if (!name || !currentPath || newFolderBusy) return;
    if (name.includes("/") || name.includes("\\") || name === "." || name === "..") {
      setError(zh ? "文件夹名不能包含路径分隔符或特殊名称" : "Folder name cannot contain path separators or special names");
      return;
    }
    setNewFolderBusy(true);
    setError(undefined);
    try {
      if (preview) {
        const createdPath = joinPath(currentPath, name, "/");
        const created: FolderEntry = { name, path: createdPath, modified: Date.now() };
        setPreviewExtraFolders((prev) => ({
          ...prev,
          [currentPath]: [...(prev[currentPath] ?? []), created],
        }));
        setEntries((prev) => [...prev, created]);
        setSelectedPath(createdPath);
        setCreatingFolder(false);
        setNewFolderName("");
        return;
      }
      const client = await registry.readyClient(targetId);
      const handle = await client.command("fs.directory.create", { parent: currentPath, name });
      const result = await waitReceipt<SystemFileMutationResult>(client, handle.requestId);
      setCreatingFolder(false);
      setNewFolderName("");
      await loadDirectory(currentPath, "replace", showHidden);
      if (result.path) setSelectedPath(result.path);
    } catch (cause) {
      setError(hostErrorMessage(cause, zh ? "新建文件夹失败" : "Failed to create folder"));
    } finally {
      setNewFolderBusy(false);
    }
  };

  const targetSelectionPath = selectedPath ?? (addressDraft.trim() || currentPath);
  const isBusy = loading || externalBusy || newFolderBusy;
  const segments = useMemo(() => splitPathSegments(currentPath, separator), [currentPath, separator]);
  const confirmDirectory = async () => {
    const path = targetSelectionPath.trim();
    if (!path) return;
    setError(undefined);
    try { await onConfirm(path); }
    catch (cause) { setError(hostErrorMessage(cause, t("shell.rdpOpenFailed"))); }
  };

  // Modal keyboard shortcuts (scoped inside picker, stopped before reaching parent dialogs!).
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const targetEl = event.target as HTMLElement | null;
      const inInput = Boolean(targetEl && (targetEl.tagName === "INPUT" || targetEl.tagName === "TEXTAREA" || targetEl.isContentEditable));

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (creatingFolder) { setCreatingFolder(false); setNewFolderName(""); return; }
        if (filter && targetEl === filterInputRef.current) { setFilter(""); return; }
        if (!externalBusy && !newFolderBusy) {
          if (onBack) onBack();
          else onClose();
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l") {
        event.preventDefault();
        addressInputRef.current?.focus();
        addressInputRef.current?.select();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
        return;
      }
      if (event.altKey && event.key === "ArrowLeft") {
        event.preventDefault();
        goBack();
        return;
      }
      if (event.altKey && event.key === "ArrowRight") {
        event.preventDefault();
        goForward();
        return;
      }
      if (event.altKey && event.key === "ArrowUp") {
        event.preventDefault();
        goUp();
        return;
      }
      if (event.key === "F5") {
        event.preventDefault();
        refresh();
        return;
      }
      if (inInput) return;

      if (event.key === "Backspace") {
        event.preventDefault();
        goUp();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!visibleEntries.length) return;
        event.preventDefault();
        const currentIndex = visibleEntries.findIndex((item) => item.path === selectedPath);
        const nextIndex = currentIndex === -1
          ? (event.key === "ArrowDown" ? 0 : visibleEntries.length - 1)
          : Math.max(0, Math.min(visibleEntries.length - 1, currentIndex + (event.key === "ArrowDown" ? 1 : -1)));
        setSelectedPath(visibleEntries[nextIndex]!.path);
        return;
      }
      if (event.key === "Enter" && selectedPath) {
        event.preventDefault();
        navigateTo(selectedPath);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    active, creatingFolder, filter, externalBusy, newFolderBusy, window,
    onBack, onClose, goBack, goForward, goUp, refresh, visibleEntries, selectedPath, navigateTo,
  ]);

  if (!active) return null;

  const quickPlaces = places.filter((p) => p.group === "quick");
  const drivePlaces = places.filter((p) => p.group === "drives");
  const projectPlaces = places.filter((p) => p.group === "projects");
  const showTargetMeta = Boolean(badge.targetLabel && badge.targetLabel !== badge.name && badge.targetLabel !== `WSL · ${hostName}`);

  return (
    <div className="rdp-view">
      <header className="rdp-head">
        <div className="rdp-head-left">
          {onBack ? (
            <button
              type="button"
              className="icon-btn rdp-back-btn"
              aria-label={backLabel ?? t("common.back")}
              data-tip={`${backLabel ?? t("common.back")} · Esc`}
              disabled={externalBusy || newFolderBusy}
              onClick={onBack}
            >
              <Icon name="chevron-l" />
            </button>
          ) : null}
          <div className="rdp-head-title-row">
            <h2 id={titleId}>
              {isWsl ? t("shell.rdpTitleWsl") : t("shell.rdpTitleSsh")}
            </h2>
            <RemoteHostLabel badge={badge} size="compact" />
            {showTargetMeta ? <code className="rdp-head-target">{badge.targetLabel}</code> : null}
          </div>
        </div>
        <button
          type="button"
          className="icon-btn"
          aria-label={t("common.close")}
          disabled={externalBusy || newFolderBusy}
          onClick={onClose}
        >
          <Icon name="x" />
        </button>
      </header>

        <div className="rdp-toolbar" role="toolbar" aria-label={t("shell.rdpToolbarAria")}>
          <div className="rdp-nav-group">
            <button
              type="button"
              className="icon-btn"
              aria-label={t("shell.rdpBack")}
              data-tip={`${t("shell.rdpBack")} · Alt ←`}
              disabled={loading || !backStack.length}
              onClick={goBack}
            >
              <Icon name="arrow-l" extra="sm" />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("shell.rdpForward")}
              data-tip={`${t("shell.rdpForward")} · Alt →`}
              disabled={loading || !forwardStack.length}
              onClick={goForward}
            >
              <Icon name="arrow-r" extra="sm" />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("shell.rdpUp")}
              data-tip={`${t("shell.rdpUp")} · Alt ↑`}
              disabled={loading || !canGoUp}
              onClick={goUp}
            >
              <Icon name="arrow-u" extra="sm" />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("common.refresh")}
              data-tip={`${t("common.refresh")} · F5`}
              disabled={loading || !currentPath}
              onClick={refresh}
            >
              <Icon name="refresh" extra="sm" />
            </button>
          </div>

          <div className="rdp-address-wrap">
            <div ref={crumbsRef} className="rdp-crumbs" aria-label={t("shell.rdpBreadcrumbsAria")}>
              {segments.map((seg, index) => {
                const isLast = index === segments.length - 1;
                return (
                  <Fragment key={seg.path}>
                    {index > 0 ? <Icon name="chevron-r" extra="sm rdp-crumb-sep" /> : null}
                    <button
                      type="button"
                      className={`rdp-crumb${isLast ? " is-current" : ""}`}
                      onClick={() => {
                        if (isLast) {
                          addressInputRef.current?.focus();
                          addressInputRef.current?.select();
                        } else {
                          navigateTo(seg.path);
                        }
                      }}
                    >
                      {seg.label}
                    </button>
                  </Fragment>
                );
              })}
            </div>
          </div>

          <div className="rdp-tool-actions">
            <label className={`rdp-filter${filter ? " has-value" : ""}`}>
              <Icon name="search" extra="sm" />
              <input
                ref={filterInputRef}
                value={filter}
                placeholder={t("shell.rdpFilterPlaceholder")}
                aria-label={t("shell.rdpFilterPlaceholder")}
                spellCheck={false}
                onChange={(event) => setFilter(event.target.value)}
              />
              {filter ? (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t("common.clear")}
                  onClick={() => setFilter("")}
                >
                  <Icon name="x" extra="sm" />
                </button>
              ) : null}
            </label>

            <button
              type="button"
              className={`icon-btn${showHidden ? " active" : ""}`}
              aria-pressed={showHidden}
              aria-label={t("shell.rdpToggleHidden")}
              data-tip={t("shell.rdpToggleHidden")}
              disabled={loading}
              onClick={toggleHidden}
            >
              <Icon name="eye" extra="sm" />
            </button>

            {canCreateFolder ? (
              <button
                type="button"
                className={`icon-btn${creatingFolder ? " active" : ""}`}
                aria-label={t("shell.rdpNewFolder")}
                aria-pressed={creatingFolder}
                data-tip={t("shell.rdpNewFolder")}
                disabled={isBusy || !currentPath}
                onClick={() => {
                  setCreatingFolder((open) => !open);
                  setNewFolderName("");
                  setError(undefined);
                }}
              >
                <Icon name="folder-plus" extra="sm" />
              </button>
            ) : null}
          </div>
        </div>

        <form
          className="rdp-path-strip"
          onSubmit={(event) => {
            event.preventDefault();
            const next = addressDraft.trim();
            if (next) navigateTo(next);
          }}
        >
          <span className="rdp-path-label">{isWsl ? t("shell.rdpPathWsl") : t("shell.rdpPathSsh")}</span>
          <div className="ssh-input-affix rdp-path-input-wrap">
            <Icon name="folder-open" extra="sm" />
            <input
              ref={addressInputRef}
              className="ssh-input is-mono"
              value={addressDraft}
              spellCheck={false}
              aria-label={isWsl ? t("shell.rdpPathWsl") : t("shell.rdpPathSsh")}
              placeholder={isWsl ? "/home/dev/project" : "/srv/project"}
              disabled={externalBusy || newFolderBusy}
              onChange={(event) => {
                userEditedAddressRef.current = true;
                setSelectedPath(null);
                setAddressDraft(event.target.value);
              }}
            />
          </div>
          <button type="submit" className="btn small outline" disabled={loading || !addressDraft.trim()}>
            {t("shell.rdpGo")}
          </button>
        </form>

        <div className="rdp-body">
          {places.length > 0 ? (
            <aside className="rdp-sidebar" aria-label={t("shell.rdpPlacesAria")}>
              {quickPlaces.length > 0 ? (
                <div className="rdp-place-group">
                  <div className="rdp-place-label">{t("shell.rdpQuickPlaces")}</div>
                  {quickPlaces.map((place) => (
                    <button
                      key={place.id}
                      type="button"
                      className={`rdp-place-btn${currentPath === place.path ? " is-active" : ""}`}
                      onClick={() => navigateTo(place.path)}
                    >
                      <Icon name={place.icon} extra="sm" />
                      <span className="ellipsis">{place.labelKey ? t(place.labelKey) : place.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {drivePlaces.length > 0 ? (
                <div className="rdp-place-group">
                  <div className="rdp-place-label">{t("shell.rdpDrives")}</div>
                  {drivePlaces.map((place) => (
                    <button
                      key={place.id}
                      type="button"
                      className={`rdp-place-btn${currentPath === place.path ? " is-active" : ""}`}
                      onClick={() => navigateTo(place.path)}
                    >
                      <Icon name={place.icon} extra="sm" />
                      <span className="ellipsis">{place.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {projectPlaces.length > 0 ? (
                <div className="rdp-place-group">
                  <div className="rdp-place-label">{t("shell.rdpHostProjects")}</div>
                  {projectPlaces.map((place) => (
                    <button
                      key={place.id}
                      type="button"
                      className={`rdp-place-btn${currentPath === place.path ? " is-active" : ""}`}
                      onClick={() => navigateTo(place.path)}
                    >
                      <Icon name={place.icon} extra="sm" />
                      <span className="ellipsis">{place.label}</span>
                    </button>
                  ))}
                </div>
              ) : null}
            </aside>
          ) : null}

          <div className="rdp-main">
            {isWsl && /^\/mnt\/[a-z](\/|$)/u.test(targetSelectionPath) ? (
              <p className="ssh-alert is-warn rdp-banner">
                <Icon name="alert" extra="sm" />
                <span>
                  {zh
                    ? "该目录位于 Windows 磁盘，文件访问和 Git 会明显变慢，建议放在 Linux 主目录下。"
                    : "This directory is on a Windows drive, so file access and Git will be slower. Prefer a folder under your Linux home."}
                </span>
              </p>
            ) : null}

            {error ? (
              <p role="alert" className="ssh-alert rdp-banner">
                <Icon name="alert-c" extra="sm" />
                <span>{error}</span>
              </p>
            ) : null}

            {creatingFolder ? (
              <form
                className="rdp-new-folder-bar"
                onSubmit={(event) => {
                  event.preventDefault();
                  void handleCreateFolder();
                }}
              >
                <Icon name="folder" extra="sm" />
                <input
                  ref={newFolderInputRef}
                  className="ssh-input"
                  value={newFolderName}
                  placeholder={t("shell.rdpNewFolderPlaceholder")}
                  aria-label={t("shell.rdpNewFolderPlaceholder")}
                  disabled={newFolderBusy}
                  onChange={(event) => setNewFolderName(event.target.value)}
                />
                <button type="submit" className="btn small primary" disabled={newFolderBusy || !newFolderName.trim()}>
                  {newFolderBusy ? <span className="spinner" aria-hidden="true" /> : t("common.confirm")}
                </button>
                <button
                  type="button"
                  className="btn small outline"
                  disabled={newFolderBusy}
                  onClick={() => { setCreatingFolder(false); setNewFolderName(""); }}
                >
                  {t("common.cancel")}
                </button>
              </form>
            ) : null}

            <div className="rdp-list-head">
              <button
                type="button"
                className={`rdp-col-btn${sortField === "name" ? " is-sorted" : ""}`}
                onClick={() => toggleSort("name")}
              >
                <span>{t("shell.rdpColName")}</span>
                {sortField === "name" ? <Icon name={sortOrder === "asc" ? "chevron-u" : "chevron-d"} extra="sm" /> : null}
              </button>
              <button
                type="button"
                className={`rdp-col-btn is-date${sortField === "modified" ? " is-sorted" : ""}`}
                onClick={() => toggleSort("modified")}
              >
                <span>{t("shell.rdpColModified")}</span>
                {sortField === "modified" ? <Icon name={sortOrder === "asc" ? "chevron-u" : "chevron-d"} extra="sm" /> : null}
              </button>
              <span aria-hidden="true" />
            </div>

            <div
              ref={listRef}
              className="rdp-list"
              role="listbox"
              aria-label={isWsl ? t("shell.rdpListWsl") : t("shell.rdpListSsh")}
              aria-busy={loading}
              onClick={(event) => {
                if (event.target === event.currentTarget) setSelectedPath(null);
              }}
            >
              {loading ? (
                <div className="rdp-empty" role="status">
                  <span className="spinner" aria-hidden="true" />
                  <span>{zh ? "正在读取目录…" : "Loading directory…"}</span>
                </div>
              ) : visibleEntries.length === 0 ? (
                <div className="rdp-empty">
                  <Icon name="folder-open" />
                  <span>
                    {filter.trim()
                      ? t("shell.rdpNoFilterMatch")
                      : t("shell.rdpEmptyDir")}
                  </span>
                </div>
              ) : (
                visibleEntries.map((entry) => {
                  const selected = selectedPath === entry.path;
                  return (
                    <div
                      key={entry.path}
                      role="option"
                      aria-selected={selected}
                      className={`rdp-row${selected ? " is-selected" : ""}${entry.hidden ? " is-hidden" : ""}${entry.denied ? " is-denied" : ""}`}
                      onClick={() => setSelectedPath(entry.path)}
                      onDoubleClick={() => { if (!entry.denied) navigateTo(entry.path); }}
                    >
                      <span className="rdp-row-name">
                        <Icon name="folder" extra="sm" />
                        <span className="rdp-row-label" title={entry.name}>{entry.name}</span>
                        {entry.isProject ? <span className="chip xs purple">{t("shell.rdpExistingProject")}</span> : null}
                        {entry.denied ? <span className="chip xs">{zh ? "无权限" : "Denied"}</span> : null}
                      </span>
                      <span className="rdp-row-date">{formatModifiedTime(entry.modified, zh)}</span>
                      <button
                        type="button"
                        className="icon-btn rdp-row-enter"
                        aria-label={zh ? `进入 ${entry.name}` : `Open ${entry.name}`}
                        data-tip={zh ? "进入文件夹" : "Open folder"}
                        disabled={entry.denied}
                        onClick={(event) => {
                          event.stopPropagation();
                          navigateTo(entry.path);
                        }}
                      >
                        <Icon name="chevron-r" extra="sm" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>

        <footer className="rdp-foot">
          <div className="rdp-selection-preview">
            <span className="rdp-selection-tag">
              {selectedPath ? t("shell.rdpSelectedSubfolder") : t("shell.rdpCurrentFolder")}
            </span>
            <code title={targetSelectionPath}>{targetSelectionPath || "—"}</code>
            {preview && marks ? <span className="chip xs">{t("common.demo")}</span> : null}
          </div>
          <div className="rdp-foot-actions">
            <button
              type="button"
              className="btn outline"
              disabled={externalBusy || newFolderBusy}
              onClick={onBack ?? onClose}
            >
              {onBack ? (backLabel ?? t("common.back")) : t("common.cancel")}
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={isBusy || !targetSelectionPath.trim()}
              onClick={() => void confirmDirectory()}
            >
              {externalBusy ? <span className="spinner" aria-hidden="true" /> : null}
              <span>{confirmLabel ?? t("shell.rdpSelectFolder")}</span>
            </button>
          </div>
        </footer>
    </div>
  );
}

export function RemoteDirectoryPickerDialog({
  open,
  busy = false,
  onClose,
  ...rest
}: RemoteDirectoryPickerDialogProps) {
  const document = useSurfaceDocument();
  const titleId = useId();
  if (!open) return null;
  return createPortal(
    <div
      className="modal-backdrop rdp-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        event.stopPropagation();
        if (!busy) onClose();
      }}
    >
      <section
        className="modal rdp-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <RemoteDirectoryPickerView
          key={rest.targetId}
          active={open}
          busy={busy}
          onClose={onClose}
          titleId={titleId}
          {...rest}
        />
      </section>
    </div>,
    document.body,
  );
}
