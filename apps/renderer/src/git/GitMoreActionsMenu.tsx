import { useSurfaceDocument, surfaceWindow } from "../dock/SurfaceContext";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";

import { Icon } from "../icons";
import { useI18n } from "../i18n";

const groups = [
  {
    id: "branch", label: "git.moreGroupBranch",
    icon: "branch",
    items: [
      { value: "branch.create", label: "git.actionBranchCreate" },
      { value: "branch.switch", label: "git.actionBranchSwitch" },
      { value: "branch.rename", label: "git.actionBranchRename" },
      { value: "branch.delete", label: "git.actionBranchDelete" },
    ],
  },
  {
    id: "worktree", label: "git.moreGroupWorktree",
    icon: "worktree",
    items: [
      { value: "worktree.root", label: "git.actionWorktreeRoot" },
      { value: "worktree.create", label: "git.actionWorktreeCreate" },
      { value: "worktree.lock", label: "git.actionWorktreeLock" },
      { value: "worktree.unlock", label: "git.actionWorktreeUnlock" },
      { value: "worktree.remove", label: "git.actionWorktreeRemove" },
      { value: "worktree.prune", label: "git.actionWorktreePrune" },
    ],
  },
  {
    id: "history", label: "git.moreGroupHistory",
    icon: "history",
    items: [
      { value: "stash", label: "git.actionStash" },
      { value: "stash.pop", label: "git.actionStashPop" },
      { value: "merge", label: "git.actionMerge" },
      { value: "rebase", label: "git.actionRebase" },
      { value: "cherry-pick", label: "git.actionCherryPick" },
      { value: "revert", label: "git.actionRevert" },
      { value: "reset", label: "git.actionReset" },
      { value: "tag.create", label: "git.actionTagCreate" },
      { value: "tag.delete", label: "git.actionTagDelete" },
    ],
  },
  {
    id: "remote", label: "git.moreGroupRemote",
    icon: "globe",
    items: [
      { value: "pull.rebase", label: "git.actionPullRebase" },
      { value: "pull.merge", label: "git.actionPullMerge" },
      { value: "push.force", label: "git.actionPushForce" },
      { value: "remote.add", label: "git.actionRemoteAdd" },
      { value: "remote.set", label: "git.actionRemoteSet" },
      { value: "remote.remove", label: "git.actionRemoteRemove" },
    ],
  },
  {
    id: "github", label: "git.moreGroupGithub",
    icon: "link",
    items: [
      { value: "auth", label: "git.actionAuthLogin" },
      { value: "auth.logout", label: "git.actionAuthLogout" },
      { value: "pr.create", label: "git.actionPrCreate" },
      { value: "pr.edit", label: "git.actionPrEdit" },
      { value: "pr.comment", label: "git.actionPrComment" },
      { value: "pr.review", label: "git.actionPrReview" },
      { value: "pr.update", label: "git.actionPrUpdate" },
      { value: "pr.merge", label: "git.actionPrMerge" },
      { value: "pr.close", label: "git.actionPrClose" },
      { value: "pr.reopen", label: "git.actionPrReopen" },
    ],
  },
] as const;

export function GitMoreActionsMenu({
  disabled,
  githubDisabled,
  onPick,
}: {
  readonly disabled?: boolean;
  readonly githubDisabled?: boolean;
  readonly onPick?: (value: string) => void;
}) {
  const document = useSurfaceDocument(), window = surfaceWindow(document);
  const { t } = useI18n();
  const uid = useId();
  const listId = `${uid}-list`;
  const btnRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [anchor, setAnchor] = useState({ top: 0, left: 0, width: 240 });
  const [active, setActive] = useState<string>();
  const enabled = useMemo(() => groups.flatMap(group =>
    group.id === "github" && githubDisabled ? [] : group.items.map(item => item.value)
  ), [githubDisabled]);
  const selected = enabled.find(value => value === active) ?? enabled[0];

  const dismiss = () => {
    setOpen(false);
    setActive(undefined);
  };
  const pick = (value: string) => {
    dismiss();
    btnRef.current?.focus();
    onPick?.(value);
  };
  const navigate = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") { dismiss(); btnRef.current?.focus(); return; }
    if (!selected) return;
    const index = enabled.indexOf(selected);
    switch (event.key) {
      case "ArrowUp": setActive(enabled[(index + enabled.length - 1) % enabled.length]); break;
      case "ArrowDown": setActive(enabled[(index + 1) % enabled.length]); break;
      case "Home": setActive(enabled[0]); break;
      case "End": setActive(enabled.at(-1)); break;
      case "Enter":
      case " ": pick(selected); break;
      case "Escape": dismiss(); btnRef.current?.focus(); break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
  };

  useLayoutEffect(() => {
    if (!open) return;
    const pop = popRef.current!;
    const place = () => {
      const rect = btnRef.current!.getBoundingClientRect();
      const width = Math.min(Math.max(rect.width, 240), window.innerWidth - 16);
      const height = pop.offsetHeight;
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
      const below = rect.bottom + 6;
      const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, rect.top - height - 6);
      setAnchor({ top, left, width });
    };
    place();
    pop.focus({ preventScroll: true });
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, window, t]);

  useLayoutEffect(() => {
    if (open) popRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [open, selected, t]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (btnRef.current?.contains(target)) return;
      if (popRef.current?.contains(target)) return;
      dismiss();
    };
    window.addEventListener("mousedown", onDoc);
    return () => window.removeEventListener("mousedown", onDoc);
  }, [open, window]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`git-more-trigger${open ? " is-open" : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={t("git.moreActions")}
        onClick={() => open ? dismiss() : setOpen(true)}
      >
        <span>{t("git.moreActions")}</span>
        <Icon name={open ? "chevron-u" : "chevron-d"} extra="sm" />
      </button>
      {open
        ? createPortal(
            <div
              ref={popRef}
              id={listId}
              className="menu rms-pop git-more-pop"
              role="listbox"
              tabIndex={-1}
              aria-label={t("git.moreActions")}
              aria-activedescendant={`${listId}-${selected}`}
              onKeyDown={navigate}
              style={anchor}
            >
              {groups.map(group => {
                const blocked = group.id === "github" && githubDisabled;
                return <div key={group.id} role="group" aria-label={t(group.label)}>
                  <div className="rms-group-label" aria-hidden="true">
                    <Icon name={group.icon} extra="sm" />
                    <span>{t(group.label)}</span>
                    <span className="spacer" />
                    <span className="rms-group-count">{group.items.length}</span>
                  </div>
                  {group.items.map(item => (
                    <button
                      type="button"
                      key={item.value}
                      id={`${listId}-${item.value}`}
                      role="option"
                      tabIndex={-1}
                      aria-selected={selected === item.value}
                      className="menu-item"
                      disabled={blocked}
                      onMouseDown={event => event.preventDefault()}
                      onPointerMove={() => { if (!blocked) setActive(item.value); }}
                      onClick={() => pick(item.value)}
                    >
                      {t(item.label)}
                    </button>
                  ))}
                </div>;
              })}
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
