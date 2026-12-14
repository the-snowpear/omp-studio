import { useEffect, useLayoutEffect, useMemo, useState, type RefObject } from "react";
import { allowsSkillTokens, skillNamesInDoc } from "../skills/skillUsage";
import { convertDraftSkills } from "./skillEditor";
import type { ComposerDoc, ComposerSnapshot, MentionCandidate } from "./types";

type SkillLoader = () => Promise<readonly MentionCandidate[]>;

export function useDraftSkills(
  editor: RefObject<HTMLElement | null>, composing: RefObject<boolean>, emit: RefObject<(notify: boolean, typing: boolean) => ComposerSnapshot>,
  load: SkillLoader | undefined, query: string | undefined, zh: boolean,
  onChange?: (names: ReadonlySet<string>) => void,
) {
  const [draft, setDraft] = useState<{ doc: ComposerDoc; typing: boolean }>();
  const doc = draft?.doc;
  const [catalog, setCatalog] = useState<{ load: SkillLoader; rows: readonly MentionCandidate[] }>();
  const rows = catalog?.load === load ? catalog?.rows : undefined;
  const active = query !== undefined || doc?.nodes.some(node => node.type === "text" && node.value.includes("/skill:"));
  useEffect(() => {
    if (!load || !active) { setCatalog(undefined); return; }
    let cancelled = false;
    void load().catch(() => []).then(items => {
      if (!cancelled) setCatalog({ load, rows: [...new Map(items.map(item => [item.id, item])).values()] });
    });
    return () => { cancelled = true; };
  }, [active, load]);

  const names = useMemo(() => doc ? skillNamesInDoc(doc, query) : new Set<string>(), [doc, query]);
  const key = [...names].sort().join("\u0000");
  // Keep ordinary keystrokes out of the sidebar's render path.
  useEffect(() => { onChange?.(names); }, [key, onChange]);

  const known = useMemo(() => new Set(rows?.map(row => row.label)), [rows]);
  useLayoutEffect(() => {
    if (!editor.current || !draft || !known.size || !active || composing.current) return;
    if (convertDraftSkills(editor.current, known, zh, draft.typing)) emit.current(true, draft.typing);
  }, [draft, known, active, zh]);

  function sync(snapshot: ComposerSnapshot, typing: boolean) {
    const hasSkills = load && snapshot.doc.nodes.some(node => node.type === "chip" ? node.chip.kind === "skill"
      : node.value.includes("/skill:") && allowsSkillTokens(snapshot.text));
    setDraft(hasSkills ? { doc: snapshot.doc, typing } : undefined);
  }

  const items = useMemo(() => {
    if (query === undefined || !rows) return [];
    const needle = query.toLowerCase();
    const rank = (row: MentionCandidate) => {
      const name = row.label.toLowerCase();
      if (row.label === query) return 0;
      if (name.startsWith(needle)) return 1;
      if (name.includes(needle)) return 2;
      return row.detail?.toLowerCase().includes(needle) ? 3 : 4;
    };
    return rows.filter(row => rank(row) < 4).sort((a, b) => rank(a) - rank(b) ||
      Number(names.has(b.label)) - Number(names.has(a.label)));
  }, [rows, query, names]);
  return { names, items, sync, loading: rows === undefined };
}
