import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { GitBranchRecord, QueryResult } from "@omp-studio/client-contract";
import type { WorktreeBase } from "@omp-studio/studio-protocol";
import type { DraftSessionPreset } from "../conversationWorkspace/model";
import { surfaceWindow, useSurfaceDocument } from "../dock/SurfaceContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { MenuItem } from "../menus";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewWorktreeBranches } from "../preview/sessionWorktreesPreview";
import { DraftWorktreeOptions } from "./DraftWorktreeOptions";
import type { RepositoryHook } from "./useGitRepository";
import type { BranchMenuControls } from "./useWorkbenchBranches";

type Intent = NonNullable<DraftSessionPreset["worktree"]>;
type CreateIntent = Extract<Intent, { mode: "create" }>;

interface WorkbenchBranchMenuProps {
  branches: BranchMenuControls;
  git: RepositoryHook;
  contextHead?: QueryResult<"git.repository.head"> | undefined;
  previewBranch?: string | undefined;
  hasProject: boolean;
  intent: DraftSessionPreset["worktree"];
  onIntentChange: ((intent: Intent) => void) | undefined;
  offline: boolean;
  starting: boolean;
  onOpen(): void;
  onOpenGit(): void;
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const menu = event.currentTarget;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)')];
  const index = items.indexOf(menu.ownerDocument.activeElement as HTMLButtonElement);
  const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
    : event.key === "ArrowUp" ? (index <= 0 ? items.length - 1 : index - 1) : (index + 1) % items.length;
  event.preventDefault();
  event.stopPropagation();
  items[next]?.focus();
}

export function WorkbenchBranchMenu({ branches, git, contextHead, previewBranch, hasProject, intent, onIntentChange, offline, starting, onOpen, onOpenGit }: WorkbenchBranchMenuProps) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const { preview, marks } = usePreviewMode();
  const doc = useSurfaceDocument();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  const { contextBranchMenuOpen: open, setContextBranchMenuOpen: setOpen, branchSwitchName, pendingBranchAction,
    branchListState, branchActionDeferred, createBranchOpen, openCreateBranch } = branches;
  const [previewCheckout, setPreviewCheckout] = useState<string>();
  const demo = useMemo(() => preview && previewBranch ? previewWorktreeBranches(previewCheckout ?? previewBranch) : undefined,
    [preview, previewBranch, previewCheckout]);
  const local = useMemo(() => demo ? demo.filter(branch => !branch.remote) : branches.localBranches, [demo, branches.localBranches]);
  const remote = useMemo(() => demo ? demo.filter(branch => branch.remote) : branches.remoteBranches, [demo, branches.remoteBranches]);
  const repo = git.repository ?? contextHead;
  const isGit = preview ? !!demo : !!repo?.isRepository;
  const oid = preview ? demo?.[0]?.headOid : git.repository?.headOid;
  const head = preview ? demo?.[0]?.name : repo?.detached && oid ? `HEAD · ${oid.slice(0, 8)}` : repo?.branch;
  const enabled = !!onIntentChange && (intent ? intent.mode === "create" : branches.inheritedCreate);
  const create: CreateIntent | undefined = !enabled ? undefined : intent?.mode === "create" ? intent : oid
    ? { mode: "create", base: { kind: "head", expectedOid: oid }, keepChanges: false } : undefined;
  const base = create?.base;
  const baseLabel = useMemo(() => {
    if (!base || base.kind === "head") return;
    const rows = base.kind === "remote" ? remote : local;
    return rows.find(row => (row.refName ?? row.name) === base.name)?.name ?? base.name;
  }, [base, local, remote]);
  const disabledReason = offline ? (zh ? "执行目标已离线" : "Execution target is offline")
    : starting ? (zh ? "正在启动对话" : "Conversation is starting")
    : branchSwitchName !== undefined ? t("git.switching") : pendingBranchAction ? t("git.queued")
    : !isGit ? (git.loading ? t("git.readingGitStatus") : git.error ? t("git.gitUnavailable") : t("git.notGitRepo"))
    : !oid && git.loading ? t("git.readingGitStatus")
    : !oid ? (zh ? "当前仓库没有 HEAD 提交" : "The repository has no HEAD commit") : undefined;
  const title = enabled ? (zh ? "选择基准分支" : "Select base branch") : t("git.switchBranch");
  const keyboardOpen = useRef<"first" | "last" | undefined>(undefined);
  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  useLayoutEffect(() => {
    const panel = menu.current, button = trigger.current;
    if (!open || !panel || !button) return;
    const win = surfaceWindow(doc);
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      button.focus({ preventScroll: true });
    };
    const place = () => {
      const pad = 8, gap = 7;
      const rect = button.getBoundingClientRect();
      const bottom = Math.min(win.innerHeight - pad, Math.max(rect.top - gap, pad + 2 * button.offsetHeight));
      const height = Math.max(0, bottom - pad);
      panel.style.left = `${Math.max(pad, Math.min(rect.left, win.innerWidth - panel.offsetWidth - pad))}px`;
      panel.style.bottom = `${win.innerHeight - bottom}px`;
      panel.style.maxHeight = `${height}px`;
      // Reserve one reachable item per list, including the menu's actual spacing
      // and scaled text. Fall back to scrolling the entire menu on short surfaces.
      const style = win.getComputedStyle(panel);
      let minimum = parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + panel.offsetHeight - panel.clientHeight;
      const line = panel.querySelector<HTMLElement>(":scope > .menu-item")!.offsetHeight;
      let lists = 0;
      for (const child of panel.children) {
        const css = win.getComputedStyle(child);
        minimum += parseFloat(css.marginTop) + parseFloat(css.marginBottom);
        if (child.classList.contains("ctx-project-list")) {
          lists++;
          minimum += line + parseFloat(css.paddingTop) + parseFloat(css.paddingBottom);
        } else minimum += (child as HTMLElement).offsetHeight;
      }
      // A very long list must not shrink its shorter sibling below one row.
      panel.style.setProperty("--branch-list-space", `${line + Math.max(0, height - minimum) / lists}px`);
      panel.toggleAttribute("data-short", height < minimum);
    };
    place();
    const observer = win.ResizeObserver && new win.ResizeObserver(place);
    observer?.observe(button);
    observer?.observe(panel);
    const strip = button.closest(".ctx-strip");
    if (strip) observer?.observe(strip);
    const onScroll = (event: Event) => {
      if (event.target === doc || (event.target instanceof win.Node && !panel.contains(event.target))) place();
    };
    doc.addEventListener("keydown", onEscape);
    win.addEventListener("resize", place);
    win.addEventListener("scroll", onScroll, true);
    return () => {
      observer?.disconnect();
      doc.removeEventListener("keydown", onEscape);
      win.removeEventListener("resize", place);
      win.removeEventListener("scroll", onScroll, true);
    };
  }, [open, doc, setOpen, remote.length > 0, !!onIntentChange]);
  useLayoutEffect(() => {
    const panel = menu.current;
    if (!open || !panel) return;
    const edge = keyboardOpen.current;
    keyboardOpen.current = undefined;
    if (edge) {
      const items = panel.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not(:disabled)');
      const item = items[edge === "first" ? 0 : items.length - 1];
      if (item) { item.focus(); return; }
    }
    panel.focus({ preventScroll: true });
  }, [open, doc]);

  const selectBase = (selected: WorktreeBase) => {
    if (!create || disabledReason) return;
    onIntentChange?.({ ...create, base: selected, keepChanges: selected.kind === "head" && base?.kind === "head"
      && selected.expectedOid === base.expectedOid && create.keepChanges });
    close();
  };
  const branchItem = (branch: GitBranchRecord) => {
    if (enabled) {
      const kind = branch.remote ? "remote" : "local";
      const name = branch.refName ?? branch.name;
      const selected = base?.kind === "head" ? branch.current : base?.kind === kind && base.name === name;
      const stale = selected && base?.expectedOid !== branch.headOid;
      return <MenuItem key={branch.name} icon={selected && !stale ? "check" : "branch"} current={!!selected && !stale}
        disabled={!!disabledReason} title={disabledReason ?? (stale ? (zh ? "基准分支已变化，请重新选择" : "Base branch changed. Select it again.") : branch.name)}
        {...(branch.current ? { hint: t("common.current") } : {})} onClick={() => selectBase(branch.current
          ? { kind: "head", expectedOid: branch.headOid } : { kind, name, expectedOid: branch.headOid })}>{branch.name}</MenuItem>;
    }
    if (branch.remote) return <MenuItem key={branch.name} icon="branch" disabled title={t("git.needLocalBranch")}>{branch.name}</MenuItem>;
    const queued = pendingBranchAction?.kind === "switch" && pendingBranchAction.name === branch.name;
    const hint = queued ? t("git.waitingTurnEnd") : branchSwitchName === branch.name ? t("git.switching")
      : branch.current ? t("common.current") : branch.ahead || branch.behind ? `↑${branch.ahead} ↓${branch.behind}` : undefined;
    return <MenuItem key={branch.name} icon="branch" current={branch.current}
      disabled={branch.current || branchSwitchName !== undefined || branch.checkedOutWorktreeId !== undefined}
      title={branch.current ? t("common.current") : branch.checkedOutWorktreeId !== undefined ? t("git.otherWorktree")
        : queued ? t("git.queued") : branchActionDeferred ? t("git.switchAfterTurn") : undefined}
      {...(hint && { hint })} onClick={() => {
        if (preview) { setPreviewCheckout(branch.name); close(); }
        else branches.requestBranchSwitch(branch.name);
      }}>{branch.name}</MenuItem>;
  };
  const display = baseLabel ?? (base && base.expectedOid !== oid ? `HEAD · ${base.expectedOid.slice(0, 8)}`
    : head ?? (repo?.detached ? "detached HEAD" : git.loading || !repo && !git.error ? "…" : git.error ? t("git.gitUnavailable") : !isGit ? t("git.notGitRepo") : "—"));
  const detached = !preview && enabled && repo?.detached && oid;
  const visibleRemote = !enabled && remote.length > 15 ? remote.slice(0, 15) : remote;
  const naming = createBranchOpen === "worktree";
  return <span className="ctx-branch-wrap">
    {!hasProject ? <span className="ctx-item muted" data-tip={t("contextBar.branch")}><Icon name="branch" extra="sm" /><span>—</span></span>
      : <button type="button" className="ctx-item ctx-git-switch" ref={trigger} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? id : undefined} disabled={branchSwitchName !== undefined}
        data-tip={branchSwitchName !== undefined ? t("git.switching") : pendingBranchAction ? t("git.queued") : isGit ? t("contextBar.branch") : t("contextBar.nonGit")}
        onKeyDown={event => {
          if (open || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
          event.preventDefault();
          event.stopPropagation();
          keyboardOpen.current = event.key === "ArrowDown" ? "first" : "last";
          onOpen();
          setOpen(true);
        }}
        onClick={() => { onOpen(); setOpen(!open); }}>
        <Icon name="branch" extra="sm" />
        <span className="ellipsis">{display}</span>
        {enabled && <span className="ctx-worktree-badge">{zh ? "· 新工作树" : "· New worktree"}</span>}
        <Icon name="chevron-d" extra="sm" />
      </button>}
    {open && createPortal(<>
      <button type="button" tabIndex={-1} className="ctx-project-backdrop ctx-branch-backdrop" aria-label={t("contextBar.closeBranchMenu")}
        onMouseDown={event => event.preventDefault()} onClick={close} />
      <div className="menu ctx-project-menu ctx-branch-menu" ref={menu} id={id} role="menu" tabIndex={-1} aria-label={title}
        onMouseDown={event => {
          if (!(event.target as Element).closest("button:not(:disabled), label")) event.preventDefault();
        }}
        onBlur={event => {
          const next = event.relatedTarget;
          if (next instanceof surfaceWindow(doc).Node && !event.currentTarget.contains(next)) setOpen(false);
        }}
        onKeyDown={event => {
          if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
          else if (!(event.target as Element).closest('[role="dialog"]')) navigate(event);
        }}>
        <div className="menu-label">{title}{preview && marks && ` · ${t("common.demo")}`}</div>
        <div className="ctx-project-list">
          {detached && <MenuItem icon={base?.kind === "head" && base.expectedOid === detached ? "check" : "branch"}
            current={base?.kind === "head" && base.expectedOid === detached} hint={t("common.current")}
            disabled={!!disabledReason} onClick={() => selectBase({ kind: "head", expectedOid: detached })}>{head}</MenuItem>}
          {!isGit ? <div className="ctx-project-empty">{git.loading ? t("git.readingGitStatus") : repo?.unavailableReason ?? git.error ?? t("git.notGitRepo")}</div>
            : !preview && branchListState.status === "error" ? <div className="ctx-project-empty">
              <p>{branchListState.error}</p>
              <button className="btn small outline" onClick={() => void branches.loadBranches()}>{t("common.retry")}</button>
            </div> : !preview && branchListState.status !== "ready" ? <div className="ctx-project-empty">{t("git.readingBranches")}</div>
              : !local.length && !detached ? <div className="ctx-project-empty">{t("git.noLocalBranches")}</div> : local.map(branchItem)}
        </div>
        {remote.length > 0 && <>
          <div className="menu-sep" />
          <div className="menu-label">{t("git.remoteBranches")}</div>
          <div className="ctx-project-list">
            {visibleRemote.map(branchItem)}
            {visibleRemote.length < remote.length && <div className="ctx-project-empty">{t("git.moreRemoteBranches", { count: remote.length - visibleRemote.length })}</div>}
          </div>
        </>}
        <div className="menu-sep" />
        {onIntentChange && <DraftWorktreeOptions checked={enabled} inherited={!intent} keepChanges={create?.keepChanges ?? false} disabledReason={disabledReason}
          copyDisabledReason={base && base.kind !== "head" ? (zh ? "仅从当前 HEAD 创建时可用" : "Only available when starting from the current HEAD")
            : base && oid && base.expectedOid !== oid ? (zh ? "HEAD 已变化，请重新选择" : "HEAD changed. Select it again.") : undefined}
          onCheckedChange={checked => {
            if (!checked) onIntentChange({ mode: "current" });
            else if (oid) onIntentChange({ mode: "create", base: { kind: "head", expectedOid: oid }, keepChanges: false });
          }}
          onKeepChangesChange={keepChanges => { if (create) onIntentChange({ ...create, keepChanges }); }} />}
        <MenuItem icon="plus" disabled={branchSwitchName !== undefined || (enabled && !!disabledReason)}
          onClick={() => {
            trigger.current?.focus({ preventScroll: true });
            openCreateBranch(enabled ? "worktree" : "checkout", create?.branch);
          }}>{t("git.newBranchEllipsis")}</MenuItem>
        <MenuItem icon="columns" onClick={() => { setOpen(false); onOpenGit(); }}>{t("git.branchManagement")}</MenuItem>
      </div>
    </>, doc.body)}
    {createBranchOpen && <BranchNameDialog controls={branches} worktree={naming} blocked={naming && (!create || !!disabledReason)}
      onClose={() => branches.setCreateBranchOpen(false)}
      onSubmit={name => {
        if (naming) {
          if (!create || disabledReason) return;
          const { base, keepChanges } = create;
          onIntentChange?.({ mode: "create", base, keepChanges, ...(name && { branch: name }) });
        } else if (preview) setPreviewCheckout(name);
        else { void branches.createBranch(); return; }
        branches.setCreateBranchOpen(false);
      }} />}
  </span>;
}

function BranchNameDialog({ controls, worktree, blocked, onClose, onSubmit }: {
  controls: BranchMenuControls; worktree: boolean; blocked: boolean; onClose(): void; onSubmit(name: string): void;
}) {
  const doc = useSurfaceDocument();
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const { createBranchName, setCreateBranchName, createBranchBusy: busy, createBranchError: error } = controls;
  const disabled = busy || blocked || (!worktree && !createBranchName.trim());
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal?.();
    node.querySelector("input")?.focus();
    return () => node.close?.();
  }, [doc]);
  return createPortal(<dialog className="modal create-project-modal create-branch-modal" ref={dialog} aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
    onClick={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); if (!disabled) onSubmit(createBranchName.trim()); }}>
      <div className="create-project-head">
        <div>
          <span className="create-project-kicker">{zh ? "新建分支" : "NEW BRANCH"}</span>
          <h2 id={`${id}-title`}>{worktree ? (zh ? "工作树分支名" : "Worktree branch name") : t("shell.createBranchTitle")}</h2>
          <p className="create-branch-sub" id={`${id}-description`}>{worktree ? (zh ? "发送时创建，留空自动命名" : "Created when you send. Leave blank for an automatic name.") : t("shell.createBranchSub")}</p>
        </div>
        <button type="button" className="icon-btn" aria-label={t("common.close")} disabled={busy} onClick={onClose}><Icon name="x" /></button>
      </div>
      <div className="create-project-body">
        <label className="create-project-name">
          <span className="sr-only">{t("shell.branch")}</span>
          <Icon name="branch" />
          <input value={createBranchName} placeholder={t("shell.branchNamePlaceholder")} maxLength={120}
            aria-describedby={`${id}-${worktree ? "description" : "hint"}`} onChange={event => setCreateBranchName(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && (event.shiftKey || event.nativeEvent.isComposing)) event.preventDefault(); }} />
        </label>
        {!worktree && <p className="create-branch-hint" id={`${id}-hint`}>{t("shell.createBranchHint")}</p>}
        {error && <div className="create-project-error" role="alert"><Icon name="alert" extra="sm" />{error}</div>}
      </div>
      <div className="create-project-foot">
        <button type="button" className="btn outline" disabled={busy} onClick={onClose}>{t("common.cancel")}</button>
        <button type="submit" className="btn primary" disabled={disabled}>{worktree ? t("common.confirm") : busy
          ? <><span className="spinner" aria-hidden="true" />{t("shell.creating")}</> : t("shell.createAndSwitch")}</button>
      </div>
    </form>
  </dialog>, doc.body);
}
