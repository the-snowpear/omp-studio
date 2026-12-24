import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { CanvasNodeKind } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { KIND } from "./kinds";
import { KindTile } from "./nodes/CanvasNodeView";
import { usePreviewMode } from "../preview/PreviewContext";

export type QuickPick = CanvasNodeKind | "library" | "import" | "record";
type Entry = { id: QuickPick; group: "make" | "bring"; label: string; hint: string; icon?: IconName; hue: string };

/**
 * The add palette: a small searchable menu that opens where the user is
 * looking (a double-click, Tab or `/` at the pointer, a wire dropped on empty
 * canvas) and drops the node right there. Arrow keys move, Enter picks, typing
 * filters by name and description.
 */
export function QuickAdd({
  anchor,
  only,
  title,
  disabled = [],
  pick,
  close,
}: {
  anchor: { x: number; y: number };
  /** Limit the menu (a wire knows what it can connect to). */
  only?: readonly QuickPick[];
  title?: string;
  disabled?: readonly QuickPick[];
  pick(id: QuickPick): void;
  close(): void;
}) {
  const { t } = useI18n();
  const { marks } = usePreviewMode();
  const [query, setQuery] = useState(""),
    [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const entries = useMemo<Entry[]>(() => {
    const node = (id: CanvasNodeKind, group: Entry["group"]): Entry => ({
      id,
      group,
      label: t(`canvas.${KIND[id].label}`),
      hint: t(`canvas.${KIND[id].hint}`),
      hue: KIND[id].hue,
    });
    const all: Entry[] = [
      node("gen.image", "make"),
      node("gen.video", "make"),
      node("gen.speech", "make"),
      node("gen.transcribe", "make"),
      node("text", "bring"),
      node("compare", "bring"),
      { id: "library", group: "bring", label: t("canvas.library"), hint: t("canvas.hintLibrary"), icon: "layers", hue: "var(--tint-indigo)" },
      { id: "import", group: "bring", label: t("canvas.import"), hint: t("canvas.hintImport"), icon: "folder-open", hue: "var(--tint-cyan)" },
      { id: "record", group: "bring", label: t("canvas.record"), hint: t("canvas.hintRecord"), icon: "mic", hue: "var(--tint-teal)" },
    ];
    return only ? all.filter((e) => only.includes(e.id)) : all;
  }, [t, only]);
  const q = query.trim().toLowerCase();
  const shown = q ? entries.filter((e) => `${e.label} ${e.hint} ${e.id}`.toLowerCase().includes(q)) : entries;
  const usable = shown.filter((e) => !disabled.includes(e.id));
  useEffect(() => setCursor(0), [q]);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  const active = usable[Math.min(cursor, usable.length - 1)];
  const groups = (["make", "bring"] as const).filter((g) => shown.some((e) => e.group === g));
  return (
    <div
      className="cnv-palette"
      role="dialog"
      aria-label={title ?? t("canvas.add")}
      style={{ left: anchor.x, top: anchor.y } as CSSProperties}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <label className="cnv-palette-search">
        <Icon name="search" extra="sm" />
        <input
          ref={input}
          value={query}
          placeholder={title ?? t("canvas.addSearch")}
          aria-label={t("canvas.addSearch")}
          role="combobox"
          aria-expanded="true"
          aria-controls="cnv-palette-list"
          aria-activedescendant={active ? `cnv-pick-${active.id}` : undefined}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              const step = e.key === "ArrowDown" ? 1 : -1;
              setCursor((c) => (usable.length ? (c + step + usable.length) % usable.length : 0));
            } else if (e.key === "Enter") {
              if (active) pick(active.id);
            } else if (e.key === "Escape") close();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        <kbd>Esc</kbd>
      </label>
      <div className="cnv-palette-list" id="cnv-palette-list" role="listbox">
        {groups.map((g) => (
          <section key={g}>
            <h3>{t(g === "make" ? "canvas.groupMake" : "canvas.groupBring")}</h3>
            {shown
              .filter((e) => e.group === g)
              .map((e) => {
                const off = disabled.includes(e.id);
                return (
                  <button
                    key={e.id}
                    id={`cnv-pick-${e.id}`}
                    type="button"
                    role="option"
                    aria-selected={active?.id === e.id}
                    aria-disabled={off || undefined}
                    disabled={off}
                    className="cnv-pick"
                    style={{ "--k": e.hue } as CSSProperties}
                    onPointerMove={() => {
                      const at = usable.indexOf(e);
                      if (at >= 0 && at !== cursor) setCursor(at);
                    }}
                    onClick={() => pick(e.id)}
                  >
                    {e.icon ? (
                      <span className="cnv-tile cnv-tile-md" aria-hidden="true">
                        <Icon name={e.icon} extra="sm" />
                      </span>
                    ) : (
                      <KindTile kind={e.id as CanvasNodeKind} />
                    )}
                    <span>
                      <b>{e.label}</b>
                      <small>{off ? t(marks ? "canvas.demoDisabled" : "common.unavailable") : e.hint}</small>
                    </span>
                    {active?.id === e.id && <Icon name="arrow-r" extra="sm" />}
                  </button>
                );
              })}
          </section>
        ))}
        {!shown.length && <p className="cnv-palette-empty">{t("canvas.noMatches")}</p>}
      </div>
    </div>
  );
}
