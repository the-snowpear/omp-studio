import { useEffect, useImperativeHandle, useMemo, useRef, useState, forwardRef } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./icons";
import { useI18n } from "./i18n";
import { isPrimaryModifier } from "./keyboard/shortcuts";
import { usePreviewMode } from "./preview/PreviewContext";
import { RemoteHostPill } from "./workspaces/RemoteHostPill";
import {
  flattenPaletteItems,
  paletteItemLabel,
  type PaletteAction,
  type PaletteGroup,
  type PaletteItem,
} from "./commandPaletteCatalog";

export type CommandPaletteHandle = {
  focusInput: () => void;
};

function firstEnabledIndex(items: ReadonlyArray<PaletteItem>): number {
  const index = items.findIndex((item) => !item.disabled);
  return index >= 0 ? index : 0;
}

function lastEnabledIndex(items: ReadonlyArray<PaletteItem>): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (!items[i]?.disabled) return i;
  }
  return Math.max(0, items.length - 1);
}

function stepEnabledIndex(items: ReadonlyArray<PaletteItem>, current: number, delta: 1 | -1): number {
  const len = items.length;
  if (len === 0) return 0;
  for (let step = 1; step <= len; step++) {
    const next = (current + delta * step + len) % len;
    if (!items[next]?.disabled) return next;
  }
  return current;
}

export const CommandPalette = forwardRef<CommandPaletteHandle, {
  open: boolean;
  groups: ReadonlyArray<PaletteGroup>;
  onQueryChange: (query: string) => void;
  query: string;
  onClose: () => void;
  onRun: (action: PaletteAction) => void;
}>(function CommandPalette({ open, groups, query, onQueryChange, onClose, onRun }, ref) {
  const { t } = useI18n();
  const { marks } = usePreviewMode();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [selectedItemId, setSelectedItemId] = useState<string>();
  const flat = useMemo(() => flattenPaletteItems(groups), [groups]);
  const previousIndex = flat.findIndex((item) => item.id === selectedItemId && !item.disabled);
  const selected = previousIndex === -1 ? firstEnabledIndex(flat) : previousIndex;
  const selectedId = flat[selected]?.id;

  useImperativeHandle(ref, () => ({
    focusInput: () => inputRef.current?.focus(),
  }));

  useEffect(() => {
    if (!open) return;
    setSelectedItemId(undefined);
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  useEffect(() => {
    setSelectedItemId(undefined);
  }, [query]);

  useEffect(() => {
    if (!open || !selectedId || !listRef.current) return;
    const esc = typeof CSS !== "undefined" && typeof CSS.escape === "function"
      ? CSS.escape(selectedId)
      : selectedId.replace(/["\\]/g, "\\$&");
    const el = listRef.current.querySelector(`[data-cmdk-id="${esc}"]`);
    if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest" });
  }, [open, selectedId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key === "Tab") {
        const dialog = dialogRef.current;
        if (dialog) {
          const focusables = Array.from(
            dialog.querySelectorAll<HTMLElement>('input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
          );
          if (focusables.length > 0) {
            const active = document.activeElement as HTMLElement | null;
            const currentIndex = active ? focusables.indexOf(active) : -1;
            if (event.shiftKey) {
              if (currentIndex <= 0) {
                event.preventDefault();
                focusables[focusables.length - 1]?.focus();
              }
            } else if (currentIndex === -1 || currentIndex >= focusables.length - 1) {
              event.preventDefault();
              focusables[0]?.focus();
            }
          } else {
            event.preventDefault();
          }
        }
        return;
      }
      if (event.isComposing) return;
      const withMod = isPrimaryModifier(event);
      if (withMod && /^[1-9]$/.test(event.key) && !event.shiftKey && !event.altKey) {
        const index = Number(event.key);
        const recent = flat.find((item) => item.recentIndex === index);
        if (recent && !recent.disabled) {
          event.preventDefault();
          onRun(recent.action);
        }
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (!flat.length) return;
        setSelectedItemId(flat[stepEnabledIndex(flat, selected, 1)]?.id);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        if (!flat.length) return;
        setSelectedItemId(flat[stepEnabledIndex(flat, selected, -1)]?.id);
      } else if (event.key === "Home") {
        event.preventDefault();
        setSelectedItemId(undefined);
      } else if (event.key === "End") {
        event.preventDefault();
        if (flat.length) setSelectedItemId(flat[lastEnabledIndex(flat)]?.id);
      } else if (event.key === "Enter") {
        event.preventDefault();
        const item = flat[selected];
        if (item && !item.disabled) onRun(item.action);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, flat, selected, onClose, onRun]);

  if (!open) return null;

  const activeDescendant = selectedId ? `cmdkItem-${selectedId}` : undefined;

  return createPortal(
    <div
      className="cmdk-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="cmdk-shell">
        <div className="cmdk-glow" aria-hidden="true" />
        <div
          ref={dialogRef}
          className="cmdk"
          role="dialog"
          aria-modal="true"
          aria-label={t("menu.commandPalette")}
          onMouseDown={(event) => event.stopPropagation()}
        >
        <div className="cmdk-input">
          <Icon name="search" extra="sm" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="cmdkList"
            aria-autocomplete="list"
            aria-label={t("palette.searchAria")}
            {...(activeDescendant ? { "aria-activedescendant": activeDescendant } : {})}
            placeholder={t("palette.searchPlaceholder")}
            value={query}
            onChange={(event) => onQueryChange(event.target.value)}
          />
          <span className="kbd" aria-hidden="true">Esc</span>
        </div>
        <div className="cmdk-list" id="cmdkList" ref={listRef} role="listbox" aria-label={t("palette.resultsAria")}>
          {flat.length === 0 ? (
            <div className="cmdk-empty">
              <Icon name="search" />
              {t("palette.noResults")}
            </div>
          ) : groups.map((group) => (
            <div className="cmdk-group" key={group.id} role="group" aria-label={t(group.label)}>
              <div className="cmdk-group-label">
                {t(group.label)}
                {group.demo && marks ? <span className="chip gray xs">{t("common.demo")}</span> : null}
              </div>
              {group.items.map((item) => (
                <PaletteRow
                  key={item.id}
                  item={item}
                  selected={item.id === selectedId}
                  onHover={() => { if (!item.disabled) setSelectedItemId(item.id); }}
                  onRun={() => onRun(item.action)}
                />
              ))}
            </div>
          ))}
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {flat.length ? t("palette.resultsCount", { count: flat.length }) : t("palette.noResults")}
        </div>
      </div>
      </div>
    </div>,
    document.body,
  );
});

function PaletteRow({
  item,
  selected,
  onHover,
  onRun,
}: {
  item: PaletteItem;
  selected: boolean;
  onHover: () => void;
  onRun: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={`cmdk-item${selected ? " sel" : ""}`}
      id={`cmdkItem-${item.id}`}
      data-cmdk-id={item.id}
      role="option"
      aria-selected={selected}
      aria-disabled={item.disabled === true}
      disabled={item.disabled === true}
      data-tip={item.disabledReason ?? item.hostBadge?.tooltip}
      aria-description={item.hostBadge?.tooltip}
      onPointerEnter={onHover}
      onClick={() => {
        if (!item.disabled) onRun();
      }}
    >
      <Icon name={item.icon} extra="sm" />
      <span className="cmdk-item-label">{paletteItemLabel(item, t)}</span>
      {item.meta ? <span className="cmdk-item-meta">{item.meta}</span> : null}
      {item.hostBadge ? <RemoteHostPill size="compact" className="cmdk-item-host" badge={item.hostBadge} /> : null}
      {item.hint ? <span className="kbd">{item.hint}</span> : null}
    </button>
  );
}
