import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { normalizeHighlightLanguage } from "./languages";
export { normalizeHighlightLanguage } from "./languages";
import { fileBase, stripFileSelector } from "../conversation/filePathMeta";
import { performanceOptions } from "../performanceOptions";
import type { HighlightResult } from "./pool";
import { HIGHLIGHT_MAX_UNITS, type HighlightToken } from "./protocol";
import { renderHighlightTokens, splitTokensByLine, splitTokensBySeparator } from "./renderTokens";
import { highlightPool } from "./service";
import { useHighlightVisibility } from "./visibility";

export { renderHighlightTokens, splitTokensByLine };

const EXACT_FILENAME_LANGUAGE: Readonly<Record<string, string>> = {
  dockerfile: "docker",
  containerfile: "docker",
  ".bashrc": "shellscript",
  ".bash_profile": "shellscript",
  ".zshrc": "shellscript",
  ".profile": "shellscript",
  makefile: "make",
  gnumakefile: "make",
  justfile: "make",
  "cmakelists.txt": "cmake",
  "package.json": "json",
  "tsconfig.json": "json",
  "jsconfig.json": "json",
  "composer.json": "json",
  "biome.json": "json",
  "turbo.json": "json",
  ".eslintrc": "json",
  ".prettierrc": "json",
  ".stylelintrc": "json",
  ".gitignore": "ini",
  ".gitattributes": "ini",
  ".npmignore": "ini",
  ".dockerignore": "ini",
  ".editorconfig": "ini",
};

export function languageFromFilePath(rawPath: string | undefined): string | undefined {
  if (!rawPath) return undefined;
  const rightSide = rawPath.includes(" → ") ? rawPath.split(" → ").at(-1)!.trim() : rawPath.trim();
  const withoutCount = rightSide.replace(/\s+\(\+\d+\)$/, "").replace(/^(?:file|local|skill):\/\//i, "");
  const sshStripped = /^ssh:\/\/[^/]+(\/.+)$/i.exec(withoutCount)?.[1] ?? withoutCount;
  const cleaned = stripFileSelector(sshStripped);
  const name = fileBase(cleaned).toLowerCase();
  if (!name) return undefined;
  const exact = EXACT_FILENAME_LANGUAGE[name];
  if (exact !== undefined) return exact;
  if (name.endsWith(".gradle.kts")) return "kotlin";
  if (name.startsWith(".env")) return "ini";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return normalizeHighlightLanguage(name.slice(dot + 1));
}

export function useCodeHighlight(
  language: string | undefined,
  code: string,
  options?: { readonly disabled?: boolean; readonly rootRef?: RefObject<HTMLElement | null> },
): readonly HighlightToken[] | undefined {
  const lang = normalizeHighlightLanguage(language);
  const disabled = options?.disabled === true || !lang || !code || code.length > HIGHLIGHT_MAX_UNITS;
  const workerMode = performanceOptions.highlightWorker;
  const [workerResult, setWorkerResult] = useState<{ key: string; value: HighlightResult }>();
  const requestKey = lang && !disabled ? `${lang}\u0000${code}` : "";
  const currentWorker = workerResult?.key === requestKey ? workerResult.value : undefined;
  const { active, visibleRef } = useHighlightVisibility(
    workerMode && !disabled ? options?.rootRef : undefined,
    workerMode && !disabled && currentWorker === undefined,
  );

  useEffect(() => {
    if (disabled || !workerMode || !lang || !active || currentWorker !== undefined) return;
    let alive = true;
    let cancel: (() => void) | undefined;
    const submit = () => {
      if (cancel !== undefined || !alive) return;
      const response = highlightPool.request(lang, code, {
        priority: () => (!alive ? "none" : visibleRef.current ? "visible" : "overscan"),
        result: (value) => {
          if (alive) setWorkerResult({ key: requestKey, value });
        },
      });
      if (response.status === "accepted") cancel = response.cancel;
      if (response.status === "rejected") setWorkerResult({ key: requestKey, value: { ok: false, reason: "unavailable" } });
    };
    const unsubscribe = highlightPool.onSlot(submit);
    submit();
    return () => {
      alive = false;
      cancel?.();
      unsubscribe();
    };
  }, [disabled, workerMode, lang, code, active, currentWorker, requestKey, visibleRef]);

  if (disabled) return undefined;
  if (!workerMode) return undefined;
  return currentWorker?.ok ? currentWorker.tokens : undefined;
}

export function useHighlightedLines(
  language: string | undefined,
  lines: readonly string[],
  options?: { readonly disabled?: boolean; readonly rootRef?: RefObject<HTMLElement | null> },
): readonly (readonly HighlightToken[])[] | undefined {
  const code = useMemo(() => (lines.length === 0 ? "" : lines.join("\n")), [lines]);
  const tokens = useCodeHighlight(language, code, options);
  return useMemo(() => (tokens === undefined ? undefined : splitTokensByLine(tokens)), [tokens]);
}

type BatchGroup = {
  readonly key: string;
  readonly lang: string;
  readonly code: string;
  readonly entryIndices: readonly number[];
};

export function useHighlightedBatch(
  entries: ReadonlyArray<{ readonly language: string | undefined; readonly text: string }>,
  options?: { readonly disabled?: boolean; readonly rootRef?: RefObject<HTMLElement | null> },
): ReadonlyArray<readonly HighlightToken[] | undefined> {
  const disabled = options?.disabled === true || entries.length === 0;
  const workerMode = performanceOptions.highlightWorker;
  const { active, visibleRef } = useHighlightVisibility(
    workerMode && !disabled ? options?.rootRef : undefined,
    workerMode && !disabled,
  );

  const groups = useMemo<readonly BatchGroup[]>(() => {
    if (disabled) return [];
    const byLang = new Map<string, { texts: string[]; entryIndices: number[]; chars: number }>();
    entries.forEach((entry, entryIndex) => {
      if (!entry.text || entry.text.includes("\u0000")) return;
      const lang = normalizeHighlightLanguage(entry.language);
      if (!lang) return;
      let bucket = byLang.get(lang);
      if (!bucket) {
        bucket = { texts: [], entryIndices: [], chars: 0 };
        byLang.set(lang, bucket);
      }
      const nextChars = bucket.chars + (bucket.texts.length > 0 ? 1 : 0) + entry.text.length;
      if (nextChars > HIGHLIGHT_MAX_UNITS) return;
      bucket.texts.push(entry.text);
      bucket.entryIndices.push(entryIndex);
      bucket.chars = nextChars;
    });
    const built: BatchGroup[] = [];
    for (const [lang, bucket] of byLang) {
      if (bucket.texts.length === 0) continue;
      const code = bucket.texts.join("\u0000");
      built.push({ key: `batch:${lang}\u0000${code}`, lang, code, entryIndices: bucket.entryIndices });
    }
    return built;
  }, [disabled, entries]);

  const [workerMap, setWorkerMap] = useState<Readonly<Record<string, HighlightResult>>>({});
  const workerMapRef = useRef(workerMap);
  workerMapRef.current = workerMap;

  // Prune stale group keys when entries/groups change so streaming updates do not retain old token maps.
  useEffect(() => {
    const validKeys = new Set(groups.map((group) => group.key));
    setWorkerMap((prev) => {
      const prevKeys = Object.keys(prev);
      if (prevKeys.length === 0 || prevKeys.every((key) => validKeys.has(key))) return prev;
      const next: Record<string, HighlightResult> = {};
      for (const key of prevKeys) {
        if (validKeys.has(key)) next[key] = prev[key]!;
      }
      workerMapRef.current = next;
      return next;
    });
  }, [groups]);

  useEffect(() => {
    if (disabled || !workerMode || groups.length === 0 || !active) return;
    let alive = true;
    const cancels = new Map<string, () => void>();
    const submitAll = () => {
      if (!alive) return;
      for (const group of groups) {
        if (cancels.has(group.key) || workerMapRef.current[group.key] !== undefined) continue;
        const response = highlightPool.request(
          group.lang,
          group.code,
          {
            priority: () => (!alive ? "none" : visibleRef.current ? "visible" : "overscan"),
            result: (value) => {
              if (!alive) return;
              setWorkerMap((prev) => {
                if (prev[group.key] === value) return prev;
                const next = { ...prev, [group.key]: value };
                workerMapRef.current = next;
                return next;
              });
            },
          },
          true,
        );
        if (response.status === "accepted") cancels.set(group.key, response.cancel);
        if (response.status === "rejected") {
          setWorkerMap((prev) => {
            if (prev[group.key] !== undefined) return prev;
            const next: Record<string, HighlightResult> = { ...prev, [group.key]: { ok: false, reason: "unavailable" } };
            workerMapRef.current = next;
            return next;
          });
        }
      }
    };
    const unsubscribe = highlightPool.onSlot(submitAll);
    submitAll();
    return () => {
      alive = false;
      for (const cancel of cancels.values()) cancel();
      unsubscribe();
    };
  }, [disabled, workerMode, groups, active, visibleRef]);

  return useMemo(() => {
    const out: Array<readonly HighlightToken[] | undefined> = Array.from({ length: entries.length }, () => undefined);
    if (disabled || groups.length === 0 || !workerMode) return out;
    for (const group of groups) {
      const result = workerMap[group.key];
      const tokens = result?.ok ? result.tokens : undefined;
      if (!tokens) continue;
      const segments = splitTokensBySeparator(tokens, "\u0000");
      for (let index = 0; index < group.entryIndices.length; index += 1) {
        const entryIndex = group.entryIndices[index]!;
        out[entryIndex] = segments[index];
      }
    }
    return out;
  }, [disabled, entries.length, groups, workerMode, workerMap]);
}
