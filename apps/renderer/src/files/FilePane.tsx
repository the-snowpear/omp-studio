import { useExecutionTarget } from "../workspaces/ExecutionTargets";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { WorkspaceId } from "@omp-studio/client-contract";
import type { FilePanelDescriptor, FileViewMode } from "../dock/types";
import type { FileResource } from "../../../desktop/src/file-viewer-shared";
import { MarkdownSource } from "./MarkdownSource";
import { GitDiffBody, DiffFailure } from "../git/GitDiffBody";
import { DiffDisplayMode } from "../review/DiffLine";
import { EMPTY_MARKS, patchFor } from "../git/parsePatch";
import { useFileReview } from "./fileReview";
import { Icon } from "../icons";
import { useI18n } from "../i18n";
import { fileManagerName } from "../platformCopy";
import type { FileMenuAction } from "../menus";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewFile, previewFileBlob } from "../preview/filesPreview";
import { extension, fileBadge, fileKind, formatBytes, textEditable } from "./fileTypes";
import type { FileDocument } from "./fileDocuments";
import type { FileViewerActions } from "./fileActions";
import { DEFAULT_EDITOR_PREFS, useEditorDisplayPrefs } from "./filePreferences";
import { FileHeader, MOD_KEY, type FileMenuEntry, type FileModeOption, type FileTool } from "./FileHeader";
import { ProjectLanguages } from "../languages/associations";
import { languageName } from "../languages/catalog";
import { useFileLanguage, type SyntaxStatus } from "./fileLanguage";
import { FileLanguageMenu } from "./FileLanguageMenu";
import { FileConflict } from "./FileConflict";
import { FileStatusBar } from "./FileStatusBar";
import { ImageHeaderTools, ImagePane, useImageView } from "./ImagePane";
import type { EditorCommands, EditorController, EditorCursor } from "./FileTextEditor";
import { OfficePane } from "./OfficePane";
import { MARKDOWN_SPLIT_MIN_WIDTH, markdownModes, revealMarkdownFragment, useMarkdownScroll } from "./markdownView";

const HighlightedSource = lazy(() => import("./HighlightedSource").then(module => ({ default: module.HighlightedSource })));
const TextEditor = lazy(() => import("./FileTextEditor"));
const PdfPane = lazy(() => import("./PdfPane"));
const SpreadsheetPane = lazy(() => import("./SpreadsheetPane"));
const NARROW_WIDTH = 560;

export default function FilePane({ id, descriptor, session, visible, onSettings, onViewState, actions }: { id: string; descriptor: FilePanelDescriptor; session: FileDocument; visible: boolean; onSettings: () => void; onViewState: (patch: Partial<FilePanelDescriptor>) => void; actions?: FileViewerActions | undefined }) {
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot), { preview, marks } = usePreviewMode();
  const { t, resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh", surface = useSurfaceDocument();
  const { inventory } = useExecutionTarget();
  const insensitive = descriptor.targetId ? inventory.statuses?.find(status => status.id === descriptor.targetId)?.platform === "win32"
    : !globalThis.OMP_STUDIO_WEB_ENTRY && navigator.platform.startsWith("Win");
  const decision = useFileLanguage(session, state, insensitive);
  const { language } = decision;
  const [languageOpen, setLanguageOpen] = useState(false);
  const [syntaxStatus, setSyntaxStatus] = useState<SyntaxStatus>("none"), [syntaxRetry, retrySyntax] = useState(0);
  const kind = fileKind(descriptor.path), editable = textEditable(descriptor.path), badge = fileBadge(descriptor.path, zh);
  const surfaceVisible = useSyncExternalStore(useCallback(notify => { surface.addEventListener("visibilitychange", notify); return () => surface.removeEventListener("visibilitychange", notify); }, [surface]), useCallback(() => surface.visibilityState !== "hidden", [surface]));
  const active = visible && surfaceVisible, needsResource = !editable || (kind === "spreadsheet" && !state.loaded && Boolean(state.error));
  const [resource, setResource] = useState<FileResource | null>(null), [error, setError] = useState(""), [reload, setReload] = useState(0);
  const [mode, setMode] = useState<FileViewMode>(descriptor.mode ?? (kind === "markdown" || kind === "spreadsheet" ? "preview" : "source"));
  const { prefs, setFont, toggleWrap } = useEditorDisplayPrefs(preview);
  const [cursor, setCursor] = useState<EditorCursor | null>(null), [info, setInfo] = useState("");
  const [imageView, setImageView] = useImageView(`${descriptor.path}\u0000${state.file.version}`);
  const [splitDiff, setSplitDiff] = useState(false);
  const review = useFileReview(session, active, reload, zh);
  const [notice, setNotice] = useState(""), [width, setWidth] = useState(900);
  const controller = useRef<EditorController | null>(null), pane = useRef<HTMLElement>(null);
  const { markdownRef, followEditor, previewScroll } = useMarkdownScroll(controller);
  const fragmentNavigation = useRef("");
  const [invalidPosition, setInvalidPosition] = useState(false);
  useEffect(() => {
    session.setVisible(id, active);
    if (active) surface.defaultView?.addEventListener("focus", session.focus);
    return () => {
      surface.defaultView?.removeEventListener("focus", session.focus);
      session.setVisible(id, false);
    };
  }, [id, session, surface, active]);
  useEffect(() => {
    if (!preview && state.installation && !descriptor.installation) onViewState({ installation: state.installation });
  }, [preview, state.installation, descriptor.installation]);
  const previewLocale = preview ? zh : undefined;
  useEffect(() => {
    if (active && editable && !state.loaded) void session.load(false, previewLocale);
  }, [session, editable, state.file.version, active, previewLocale]);
  useEffect(() => {
    if (preview && active && kind === "markdown" && state.loaded && !state.dirty && state.file.version === "demo-1") void session.load(false, previewLocale);
  }, [session, preview, active, editable, previewLocale]);
  useEffect(() => {
    setError(""); setResource(null);
    if (!active || !needsResource || state.blocked) return;
    let alive = true, lease: string | undefined, blob: string | undefined;
    if (preview) {
      const fixture = previewFile(descriptor.path, descriptor.workspaceId);
      void previewFileBlob(fixture).then(sample => { if (sample && alive) { blob = URL.createObjectURL(sample); setResource({ id: "demo", url: blob, file: { ...fixture, size: sample.size } }); } }).catch(error => { if (alive) setError(String(error)); });
    } else if (globalThis.OMP_STUDIO_WEB_ENTRY) {
      void session.client().then(client => descriptor.source === "system" ? client.query("fs.file.inspect", { path: descriptor.path }) : client.query("workspace.file.inspect", { workspaceId: descriptor.workspaceId as WorkspaceId, path: descriptor.path })).then(file => {
        if (alive) setResource({ id: file.id, file, url: `/api/web/file?${new URLSearchParams({ workspaceId: descriptor.workspaceId, path: descriptor.path, ...(descriptor.source ? { source: descriptor.source } : {}) })}` });
      }).catch(error => { if (alive) setError(String(error)); });
    } else if (globalThis.ompStudioChrome?.files) {
      void globalThis.ompStudioChrome.files.open({ targetId: descriptor.targetId, workspaceId: descriptor.workspaceId, path: descriptor.path, ...(descriptor.source ? { source: descriptor.source } : {}) }).then(result => { lease = result.id; if (alive) setResource(result); else void globalThis.ompStudioChrome?.files?.release(result.id); }).catch(error => { if (alive) setError(error instanceof Error ? error.message : String(error)); });
    } else setError(zh ? "此连接没有桌面文件资源通道" : "Desktop file resource channel unavailable on this connection");
    return () => { alive = false; if (lease) void globalThis.ompStudioChrome?.files?.release(lease); if (blob) URL.revokeObjectURL(blob); };
  }, [descriptor.path, descriptor.source, descriptor.targetId, descriptor.workspaceId, state.file.version, preview, reload, active, needsResource, state.blocked]);
  useEffect(() => { const element = pane.current; if (!element) return; const observer = new ResizeObserver(([entry]) => { if (entry) setWidth(entry.contentRect.width); }); observer.observe(element); return () => observer.disconnect(); }, []);
  useEffect(() => { if (!notice) return; const timer = setTimeout(() => setNotice(""), 1800); return () => clearTimeout(timer); }, [notice]);

  const source = resource?.url;
  const diff = review.kind === "ready" ? review.diff : undefined;
  const parsed = diff && !diff.binary ? patchFor(diff) : undefined;
  const gitMarks = parsed?.marks ?? EMPTY_MARKS;
  const git = !diff?.truncated && !parsed?.limited && (gitMarks.additions || gitMarks.deletions)
    ? { additions: gitMarks.additions, deletions: gitMarks.deletions } : null;
  const hasDiff = descriptor.source !== "system" && (review.kind === "ready" || review.kind === "failed" || mode === "diff");
  const narrow = width < NARROW_WIDTH, canSplit = kind === "markdown" && width >= MARKDOWN_SPLIT_MIN_WIDTH;
  const fallback: FileViewMode = kind === "markdown" || kind === "spreadsheet" ? "preview" : "source";
  const onlyHighlight = editable && state.loaded && !language?.codeMirror && language?.shiki;
  const view: FileViewMode = mode === "diff" && hasDiff ? "diff" : !editable ? "preview" :
    mode === "highlight" ? (onlyHighlight ? "highlight" : "source") :
    mode === "split" ? (canSplit ? "split" : "preview") : kind === "text" ? "source" : mode === "diff" ? fallback : mode;
  const showsEditor = editable && state.loaded && (view === "source" || view === "split");
  const languageLabel = !editable ? badge.label : [
    decision.reason === "ambiguous" ? (zh ? "选择语言" : "Choose language") : languageName(language, zh),
    onlyHighlight ? (zh ? "仅只读着色" : "Read-only highlight") : !showsEditor ? undefined
      : syntaxStatus === "loading" ? (zh ? "语法加载中" : "Loading syntax")
      : syntaxStatus === "failed" ? (zh ? "语法加载失败" : "Syntax failed")
      : syntaxStatus === "overBudget" ? (zh ? "超出着色范围" : "Highlight limit") : undefined,
  ].filter(Boolean).join(" · ");
  const closeLanguages = () => {
    setLanguageOpen(false);
    controller.current?.focus();
  };
  const changeMode = (next: FileViewMode) => {
    if (next !== "source" && state.comparisons.has(id)) session.hideComparison(id);
    setMode(next);
    onViewState({ mode: next });
  };
  useEffect(() => {
    if (descriptor.line !== undefined) setMode("source");
    else if (kind === "markdown" && descriptor.fragment) { setInvalidPosition(false); setMode("preview"); }
  }, [kind, descriptor.line, descriptor.fragment, descriptor.jump]);
  useEffect(() => {
    const navigation = `${descriptor.fragment}:${descriptor.jump ?? ""}`;
    if (!descriptor.fragment || !active || !state.loaded || view !== "preview" && view !== "split" || fragmentNavigation.current === navigation || !markdownRef.current) return;
    if (revealMarkdownFragment(markdownRef.current, descriptor.fragment)) fragmentNavigation.current = navigation;
  }, [descriptor.fragment, descriptor.jump, state.loaded, view, active, markdownRef]);
  const modes: FileModeOption[] = [
    ...(!editable ? [{ id: "preview", label: zh ? "预览" : "Preview", icon: "file" }] as FileModeOption[]
      : kind === "markdown" ? markdownModes(zh, canSplit)
      : kind === "spreadsheet" ? [{ id: "preview", label: zh ? "表格" : "Table", icon: "table" }, { id: "source", label: zh ? "源码" : "Source", icon: "code" }] as FileModeOption[]
      : [{ id: "source", label: zh ? "编辑" : "Edit", icon: "code" }] as FileModeOption[]),
    ...(onlyHighlight ? [{ id: "highlight", label: zh ? "只读着色" : "Read-only highlight", icon: "eye" }] as FileModeOption[] : []),
    ...(hasDiff ? [{ id: "diff", label: "Diff", icon: "diff" }] as FileModeOption[] : []),
  ];

  const name = state.file.name || descriptor.title, relativePath = state.file.path || descriptor.path;
  const mime = resource?.file.mime ?? state.file.mime, jpeg = mime ? mime === "image/jpeg" : ["jpg", "jpeg"].includes(extension(relativePath));
  const copy = (text: string, done: string) => { void (surface.defaultView?.navigator.clipboard ?? navigator.clipboard).writeText(text).then(() => setNotice(done), () => setNotice(zh ? "复制失败" : "Copy failed")); };
  const addContext = async (lines?: readonly [number, number]) => {
    if (!actions) return;
    try {
      let path = relativePath;
      if (!preview && descriptor.source !== "system" && actions.contextWorkspaceId !== descriptor.workspaceId) {
        const projects = await (await session.client()).query("projects.list", {});
        const root = projects.workspaces.find(project => project.workspaceId === descriptor.workspaceId)?.root;
        if (!root) throw new Error(zh ? "无法找到文件所属项目" : "Cannot find the file's project");
        path = `${root.replace(/[\\/]+$/, "")}/${relativePath}`;
      }
      actions.addContext({ path, label: name, lines });
      setNotice(lines ? (zh ? `已添加第 ${lines[0] === lines[1] ? lines[0] : `${lines[0]}–${lines[1]}`} 行到对话` : `Added ${lines[0] === lines[1] ? `line ${lines[0]}` : `lines ${lines[0]}–${lines[1]}`} to conversation`) : (zh ? "已添加到对话" : "Added to conversation"));
    } catch (error) { setNotice(error instanceof Error ? error.message : String(error)); }
  };
  const wsl = inventory.profiles.some(profile => profile.id === descriptor.targetId && profile.kind === "wsl");
  const desktopReason = preview ? (zh ? "预览演示中不可用" : "Unavailable in preview demo") : descriptor.targetId && (!wsl || descriptor.source === "system") ? (zh ? "远程文件请先下载，再用本机应用打开" : "Download remote files before opening with a local app") : !actions || !globalThis.ompStudioChrome?.openFile ? (zh ? "仅桌面工作台可用" : "Available in desktop app only") : undefined;
  const shell = (action: FileMenuAction) => {
    if (desktopReason) return;
    if (descriptor.source !== "system") { actions?.runShell(descriptor.workspaceId, action, { path: relativePath, name, kind: "file" }, descriptor.targetId ?? null); return; }
    const chrome = globalThis.ompStudioChrome!;
    const operation = action.type === "openSystem" ? chrome.systemFileOpen({ path: relativePath })
      : action.type === "openWith" ? chrome.systemFileOpenWith({ path: relativePath, openerId: action.openerId as "vscode" | "cursor" | "windsurf" | "choose" })
      : action.type === "reveal" ? chrome.systemFileReveal({ path: relativePath }) : undefined;
    void operation?.then(result => { if (result.status === "failed") setNotice(result.message); }).catch(error => setNotice(String(error)));
  };
  const refresh = () => { if (editable && !state.dirty && !state.write) void session.load(false, previewLocale); else void session.refresh(); setReload(value => value + 1); };
  const commands: EditorCommands = {
    onSyntax: setSyntaxStatus,
    onNavigation: exact => {
      setInvalidPosition(!exact);
      if (exact && state.dirty) setNotice(zh ? "草稿有未保存的修改，引用行号可能已偏移。" : "Unsaved edits may have shifted the referenced lines.");
    },
    onCursor: setCursor, onReady: value => { controller.current = value; if (!value) setCursor(null); },
    onToggleWrap: toggleWrap, onFontSize: setFont, onCopy: text => copy(text, zh ? "已复制选区" : "Copied selection"),
    ...(actions ? { onAddSelection: (selection: { from: number; to: number }) => addContext([selection.from, selection.to]) } : {}),
  };

  const tools: FileTool[] = narrow ? [] : [
    ...(showsEditor ? [{ id: "search", icon: "search", tip: zh ? `查找 / 替换（${MOD_KEY} F）` : `Find / Replace (${MOD_KEY} F)`, run: () => controller.current?.search() }, { id: "wrap", icon: "wrap", tip: zh ? "自动换行（Alt Z）" : "Word wrap (Alt Z)", active: prefs.wrap, run: toggleWrap }] as FileTool[] : []),
    { id: "refresh", icon: "refresh", tip: zh ? "从磁盘刷新" : "Reload from disk", run: refresh },
  ];
  const menu: FileMenuEntry[] = [
    ...(editable && state.loaded ? [{ kind: "item", id: "language", icon: "code",
      label: (zh ? "选择语言 · " : "Language · ") + languageLabel, run: () => setLanguageOpen(true) }] as FileMenuEntry[] : []),
    ...(narrow ? [
      ...(showsEditor ? [{ kind: "item", id: "search", label: zh ? "查找 / 替换" : "Find / Replace", icon: "search", kbd: `${MOD_KEY} F`, run: () => controller.current?.search() }, { kind: "item", id: "wrap", label: prefs.wrap ? (zh ? "关闭自动换行" : "Disable word wrap") : (zh ? "自动换行" : "Word wrap"), icon: "wrap", kbd: "Alt Z", run: toggleWrap }] as FileMenuEntry[] : []),
      { kind: "item", id: "refresh", label: zh ? "从磁盘刷新" : "Reload from disk", icon: "refresh", run: refresh }, { kind: "sep", id: "s0" },
    ] as FileMenuEntry[] : []),
    ...(descriptor.source === "system" ? [{ kind: "item", id: "copy-absolute", label: t("shell.copyAbsolutePath"), icon: "copy", run: () => copy(relativePath, zh ? "已复制路径" : "Copied path") }] as FileMenuEntry[] : [
      { kind: "item", id: "copy-relative", label: t("shell.copyRelativePath"), icon: "copy", run: () => copy(relativePath, zh ? "已复制相对路径" : "Copied relative path") },
      { kind: "item", id: "copy-absolute", label: t("shell.copyAbsolutePath"), icon: "copy", disabled: !!desktopReason, tip: desktopReason, run: () => shell({ type: "copyAbsolute" }) },
    ] as FileMenuEntry[]),
    ...(editable && state.loaded ? [{ kind: "item", id: "copy-content", label: zh ? "复制全部内容" : "Copy all contents", icon: "file", run: () => copy(state.text, zh ? "已复制文件内容" : "Copied file contents") }] as FileMenuEntry[] : []),
    { kind: "sep", id: "s1" },
    { kind: "item", id: "reveal", label: t("shell.fileRevealInExplorer", { fileManager: fileManagerName(t) }), icon: "folder-open", disabled: !!desktopReason, tip: desktopReason, run: () => shell({ type: "reveal" }) },
    { kind: "item", id: "open-system", label: zh ? "使用系统应用打开" : "Open with system app", icon: "external", disabled: !!desktopReason, tip: desktopReason, run: () => shell({ type: "openSystem" }) },
    ...(!desktopReason ? actions?.openers.map((opener): FileMenuEntry => ({ kind: "item", id: `open-${opener.id}`, label: zh ? `用 ${opener.name} 打开` : `Open with ${opener.name}`, icon: "code", run: () => shell({ type: "openWith", openerId: opener.id }) })) ?? [] : []),
    { kind: "item", id: "download", label: zh ? "下载副本…" : "Download copy…", icon: "download", disabled: preview, tip: preview ? (zh ? "预览演示中不可用" : "Unavailable in preview demo") : undefined, run: () => {
      if (globalThis.OMP_STUDIO_WEB_ENTRY) {
        const link = surface.createElement("a");
        link.href = `/api/web/file?${new URLSearchParams({ workspaceId: descriptor.workspaceId, path: descriptor.path, download: "1", ...(descriptor.source ? { source: descriptor.source } : {}) })}`;
        link.download = name; link.click(); return;
      }
      void globalThis.ompStudioChrome?.files?.export({ targetId: descriptor.targetId, workspaceId: descriptor.workspaceId, path: descriptor.path, ...(descriptor.source ? { source: descriptor.source } : {}) }).catch(error => setError(String(error)));
    } },
    { kind: "sep", id: "s2" },
    { kind: "item", id: "context", label: zh ? "添加到对话" : "Add to conversation", icon: "at", disabled: !actions, tip: actions ? (zh ? "在对话输入框插入文件引用" : "Insert file reference in composer") : (zh ? "此窗口没有关联的对话" : "No conversation linked to this window"), run: () => addContext() },
    ...(showsEditor && cursor?.selected ? [{ kind: "item", id: "context-selection", label: zh ? "添加选中行到对话" : "Add selected lines to conversation", icon: "at", kbd: `${MOD_KEY} Shift L`, disabled: !actions, run: () => { const selection = controller.current?.selection(); if (selection) addContext([selection.from, selection.to]); } }] as FileMenuEntry[] : []),
    ...(showsEditor ? [{ kind: "sep", id: "s3" }, { kind: "zoom", id: "zoom", value: prefs.fontSize, onChange: setFont }] as FileMenuEntry[] : []),
  ];

  const markdown = active && state.loaded && kind === "markdown" && (view === "preview" || view === "split")
    ? <MarkdownSource descriptor={descriptor} draft={state.draft} preview={preview} onEdit={() => changeMode("source")} /> : null;
  const editor = (onScrollRatio?: (ratio: number) => void) => state.loaded
    ? <TextEditor viewId={id} session={session} visible={active} syntax={language ?? null} retrySyntax={syntaxRetry} descriptor={descriptor} onViewState={onViewState} readOnly={!state.file.writable || state.blocked} wrap={prefs.wrap} fontSize={prefs.fontSize} gitMarks={state.external ? EMPTY_MARKS : gitMarks} commands={commands} onScrollRatio={onScrollRatio} />
    : <FileEmpty badge={badge} loading={state.loading} title={state.loading ? (zh ? "正在读取文本…" : "Loading text…") : (zh ? "无法读取此文件" : "Unable to read this file")} />;

  let body: ReactNode;
  if (!active && (view === "highlight" || view === "preview" || view === "diff")) body = null;
  else if (view === "highlight" && onlyHighlight) body = <HighlightedSource state={state} grammar={onlyHighlight} wrap={prefs.wrap} fontSize={prefs.fontSize} />;
  else if (view === "diff") body = <div className="file-diff">
    <div className="file-subbar">
      <span className="file-subbar-title"><Icon name="diff" extra="sm" />{zh ? "暂存区 → 磁盘" : "Index → Working tree"}</span>
      {diff?.truncated && <span className="chip gray xs">{t("common.truncated")}</span>}
      {git && <span className="file-delta"><b className="add">+{git.additions}</b><b className="del">−{git.deletions}</b></span>}
      <span className="file-subbar-spacer" />
      {parsed?.rows.length ? <DiffDisplayMode split={splitDiff} onSplit={setSplitDiff} /> : null}
    </div>
    <div className={`file-diff-body diff-scroll${splitDiff ? " diff-split" : ""}`}>
      {review.kind === "failed" ? <DiffFailure cause={review.cause} retry={() => setReload(value => value + 1)} />
        : diff ? <ProjectLanguages scope={decision.scope} insensitive={insensitive}><GitDiffBody diff={diff} split={splitDiff} /></ProjectLanguages> : <div className="empty">{review.kind === "unavailable"
          ? (zh ? "此位置没有可用的 Git 仓库。" : "No Git repository available for this location.") : t("git.readingDiff")}</div>}
    </div>
  </div>;
  else if (editable && (view === "source" || kind === "text" || kind === "markdown" && !state.loaded)) body = editor();
  else if (editable && kind === "markdown" && view === "split") body = <div className="file-split">{editor(followEditor)}<div ref={markdownRef} className="file-markdown" onScroll={previewScroll}>{visible ? markdown : null}</div></div>;
  else if (kind === "markdown") body = <div ref={markdownRef} className="file-markdown">{markdown}</div>;
  else if (kind === "office") body = <OfficePane resource={resource} preview={preview} onSettings={onSettings} initialPage={descriptor.page} onPage={page => onViewState({ page })} />;
  else if (kind === "pdf" && source) body = <PdfPane url={source} initialPage={descriptor.page} onPage={page => onViewState({ page })} onPages={pages => setInfo(zh ? `${pages} 页` : `${pages} pages`)} />;
  else if (kind === "image" && source) body = <ImagePane descriptor={descriptor} url={source} name={name} view={imageView} onView={setImageView} onInfo={setInfo} />;
  else if ((kind === "audio" || kind === "video") && source) body = <MediaPane kind={kind} url={source} visible={visible} time={descriptor.time} onTime={time => onViewState({ time })} onInfo={setInfo} />;
  else if (kind === "spreadsheet" && ((editable && state.loaded) || source)) body = <SpreadsheetPane {...(editable && state.loaded ? { text: state.text } : { url: source })} />;
  else body = <FileEmpty badge={badge} loading={!error} title={error ? (zh ? "无法在窗口中显示" : "Cannot display in window") : (zh ? "正在读取文件…" : "Loading file…")} detail={error ? (zh ? "可以刷新重试，或下载后用系统应用打开。" : "Try refreshing, or download and open with a system app.") : undefined} />;

  const compared = state.comparisons.get(id);
  const recovery = state.recovery[0];
  const fileError = state.frame && state.error ? state.frame === "write"
    ? (zh ? "草稿编码后超过传输上限，未写入磁盘。请先复制草稿。" : "Encoded draft exceeds the transfer limit. Nothing was written. Copy your draft first.")
    : (zh ? "文本编码后超过传输上限，请下载原件或使用外部编辑器。" : "Encoded text exceeds the transfer limit. Download the original or use an external editor.")
    : state.error;
  const size = formatBytes(resource?.file.size ?? state.file.size);
  return <section ref={pane} className={`file-pane${narrow ? " is-narrow" : ""}`} aria-label={descriptor.title}>
    <FileHeader outsideProject={descriptor.source === "system"} path={relativePath} badge={badge} dirty={state.dirty} readOnly={editable && state.loaded && (!state.file.writable || state.blocked)} demo={preview && marks} git={git}
      modes={modes} mode={view} onMode={changeMode} tools={tools} menu={menu} onCopyPath={() => copy(relativePath, descriptor.source === "system" ? (zh ? "已复制路径" : "Copied path") : (zh ? "已复制相对路径" : "Copied relative path"))}
      save={editable && (state.dirty || state.saving) ? { saving: state.saving, disabled: !state.dirty || !!recovery || !!state.write || state.blocked || !!state.external || !state.file.writable, run: () => { void session.save(); } } : null}
      extra={kind === "image" && source ? <ImageHeaderTools url={source} name={name} jpeg={jpeg} view={imageView} onView={setImageView} preview={preview} marks={marks} onNotice={setNotice} /> : null} />
    {showsEditor && syntaxStatus === "failed" && <div className="file-banner" role="status">
      <Icon name="alert" extra="sm" /><span>{zh ? "语法加载失败，仍可编辑原文。" : "Syntax failed to load. Plain text editing is still available."}</span>
      <button className="btn small outline" onClick={() => retrySyntax(value => value + 1)}>{zh ? "重试" : "Retry"}</button>
    </div>}
    {invalidPosition && <div className="file-banner" role="status"><Icon name="alert" extra="sm" />
      <span>{zh ? "引用范围超出当前文本或顺序有误，无法准确定位。" : "The referenced range is outside this text or reversed."}</span>
      <button className="icon-btn" aria-label={zh ? "关闭提示" : "Dismiss"} onClick={() => setInvalidPosition(false)}><Icon name="x" extra="sm" /></button>
    </div>}
    {recovery && <div className="file-banner" role="alert">
      <Icon name="alert" extra="sm" /><span>{zh ? "另一视图有未同步的输入。请先复制并核对副本。" : "Another view has unsynced input. Copy and check that version first."}</span>
      <span className="file-banner-actions">
        <button className="btn small outline" onClick={() => copy(recovery.toString(), zh ? "已复制未同步内容" : "Unsynced text copied")}>{zh ? "复制未同步内容" : "Copy unsynced text"}</button>
        <button className="btn small outline" onClick={() => session.acknowledgeInput(recovery)}>{zh ? "已核对，移除副本" : "Checked, remove copy"}</button>
      </span>
    </div>}
    <FileConflict session={session} state={state} view={id} showDraft={() => changeMode("source")} copy={() => copy(state.text, zh ? "已复制草稿" : "Draft copied")} />
    {(error || fileError) && !state.verifying ? <div className="file-banner is-error" role="alert"><Icon name="alert-c" extra="sm" /><span>{error || fileError}</span><span className="file-banner-actions">
      {state.dirty && <button className="btn small outline" onClick={() => copy(state.text, zh ? "已复制草稿" : "Draft copied")}>{zh ? "复制草稿" : "Copy draft"}</button>}
      <button className="btn small outline" onClick={refresh}>{zh ? "重试" : "Retry"}</button></span></div> : null}
    <div className="file-content"><Suspense fallback={<FileEmpty badge={badge} loading title={zh ? "正在加载查看器…" : "Loading viewer…"} />}>
      {view === "source" ? <section className="file-compare-draft">
        {compared && <header><span><Icon name="code" extra="sm" />{zh ? "我的草稿" : "My draft"}</span><code>r{state.revision}</code></header>}
        {body}
      </section> : body}
      {compared ? <section className="file-disk-comparison">
        <header><span><Icon name="lock" extra="sm" />{zh ? "磁盘快照（只读）" : "Disk snapshot (read-only)"}</span>
          <code title={compared.file.version}>{compared.file.version}</code>
          <button className="icon-btn" aria-label={zh ? "关闭比较" : "Close comparison"} data-tip={zh ? "关闭比较" : "Close comparison"} onClick={() => session.hideComparison(id)}><Icon name="x" extra="sm" /></button>
        </header>
        <TextEditor descriptor={descriptor} visible={active} syntax={language ?? null} value={compared.text} readOnly wrap={prefs.wrap} fontSize={prefs.fontSize} />
      </section> : null}
    </Suspense>{notice ? <div className="file-toast" role="status"><Icon name="check" extra="sm" />{notice}</div> : null}</div>
    <FileStatusBar cursor={showsEditor ? cursor : null} onGoto={() => controller.current?.gotoLine()} git={editable ? git : null} language={languageLabel} onLanguage={editable && state.loaded ? () => setLanguageOpen(true) : undefined}
      format={editable && state.loaded ? state.format : undefined} size={size} extra={info && !editable ? <span className="file-status-item">{info}</span> : null}
      fontSize={showsEditor ? prefs.fontSize : undefined} defaultFontSize={DEFAULT_EDITOR_PREFS.fontSize} onResetFont={() => setFont(null)}
      saved={editable && state.loaded ? state.verifying ? "verifying" : state.saving ? "saving" : state.dirty ? "dirty" : "saved" : undefined} />
    {active && languageOpen && <FileLanguageMenu key={decision.scope ?? "temporary"} path={relativePath} decision={decision}
      onClose={closeLanguages} onChoose={id => { session.setLanguage(id); closeLanguages(); }}
      onSaved={(persisted, removed) => {
        session.setLanguage(); closeLanguages();
        setNotice(!persisted && !preview ? (zh ? "无法持久保存，关联仅在本次会话生效。" : "Storage unavailable. Change applies to this session only.")
          : removed ? (zh ? "已移除项目关联" : "Project association removed") : (zh ? "已更新项目关联" : "Project association updated"));
      }} />}
  </section>;
}

function FileEmpty({ badge, title, detail, loading = false }: { badge: { badge: string; tone: string }; title: string; detail?: string | undefined; loading?: boolean }) {
  return <div className="file-empty"><span className={`file-badge is-large tone-${badge.tone}${loading ? " is-loading" : ""}`} aria-hidden="true">{badge.badge}</span><h3>{title}</h3>{detail ? <p>{detail}</p> : null}</div>;
}

function MediaPane({ kind, url, visible, time = 0, onTime, onInfo }: { kind: "audio" | "video"; url: string; visible: boolean; time?: number | undefined; onTime: (time: number) => void; onInfo: (info: string) => void }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const surface = useSurfaceDocument();
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null), [error, setError] = useState("");
  const latest = useRef(onTime); latest.current = onTime;
  useEffect(() => { if (!visible) ref.current?.pause(); }, [visible]);
  useEffect(() => { const change = () => { if (surface.visibilityState === "hidden") ref.current?.pause(); }; surface.addEventListener("visibilitychange", change); return () => surface.removeEventListener("visibilitychange", change); }, [surface]);
  useEffect(() => { const element = ref.current; return () => { if (element) { latest.current(element.currentTime); element.pause(); } }; }, []);
  const Tag = kind === "video" ? "video" : "audio";
  const duration = (seconds: number) => Number.isFinite(seconds) ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}` : "";
  return <div className={`file-media is-${kind}`}>{kind === "audio" ? <span className="file-badge is-large tone-accent" aria-hidden="true">AUD</span> : null}<Tag ref={ref} src={url} controls preload="metadata" onLoadedMetadata={() => { const element = ref.current; if (!element) return; element.currentTime = time; onInfo([duration(element.duration), kind === "video" && element.videoWidth ? `${element.videoWidth} × ${element.videoHeight}` : ""].filter(Boolean).join(" · ")); }} onPause={() => latest.current(ref.current?.currentTime ?? 0)} onSeeked={() => latest.current(ref.current?.currentTime ?? 0)} onError={() => setError(zh ? "当前播放器不能解码此媒体。请下载或使用系统应用打开。" : "The player cannot decode this media. Download it or open with a system app.")} />{error ? <p className="file-error" role="alert">{error}</p> : null}</div>;
}
