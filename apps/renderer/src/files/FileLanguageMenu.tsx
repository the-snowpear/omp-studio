import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { updateAssociation } from "../languages/associations";
import { findLanguages, languageById, languageName, plain } from "../languages/catalog";
import { basename, fileSuffixes, type Association } from "../languages/resolve";
import type { FileLanguage } from "./fileLanguage";

type Match = Pick<Association, "kind" | "match">;
const pattern = (rule: Match) => rule.kind === "suffix" ? "*." + rule.match : rule.match;
const reasons = {
  filename: ["内置文件名", "Built-in filename"], suffix: ["内置后缀", "Built-in extension"],
  manual: ["当前文件", "This file"], ambiguous: ["多个候选", "Multiple matches"],
  projectName: ["项目文件名关联", "Project filename"], projectSuffix: ["项目后缀关联", "Project extension"],
  firstLine: ["首行解释器", "Interpreter"], unknown: ["无内置匹配", "No built-in match"],
} as const;

export function FileLanguageMenu({ decision, path, onChoose, onClose, onSaved }: {
  decision: FileLanguage; path: string; onChoose: (id?: string) => void; onClose: () => void;
  onSaved: (persisted: boolean, removed: boolean) => void;
}) {
  const zh = useI18n().resolvedLanguage === "zh";
  const id = useId(), search = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(""), [index, setIndex] = useState(() =>
    Math.max(0, decision.candidates.findIndex(item => item === decision.language)));
  const [pending, setPending] = useState<{ rule: Match; language?: string }>();
  const { language, candidates, rules, manual, scope, match } = decision;
  const available = findLanguages(query);
  const results = [...candidates.filter(item => available.includes(item)), ...available.filter(item => !candidates.includes(item))];
  const name = basename(path), suffixes = fileSuffixes(path);
  const choices: Match[] = [
    { kind: "name", match: name },
    ...[...new Set([suffixes.at(-1), suffixes[0]])].flatMap(suffix => suffix ? [{ kind: "suffix" as const, match: suffix }] : []),
  ];
  const prior = (rule: Match) => rules.find(item => item.kind === rule.kind && (item.match === rule.match ||
    rule.kind === "name" && decision.insensitive && item.match.toLowerCase() === rule.match.toLowerCase()));
  useEffect(() => { if (!pending) search.current?.focus(); }, [pending]);
  useEffect(() => { search.current?.ownerDocument.getElementById(id + index)?.scrollIntoView?.({ block: "nearest" }); }, [id, index, query]);
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || !results.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setIndex(value => (value + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    }
    if (event.key === "Enter") { event.preventDefault(); onChoose(results[index]?.id); }
  };
  const title = zh ? "选择文件语言" : "Select file language";
  const mode = reasons[decision.reason][zh ? 0 : 1];
  return <div className="file-language-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section className="file-language-menu" role="dialog" aria-label={title} onKeyDown={event => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault(); event.stopPropagation();
        if (pending) setPending(undefined); else onClose();
      }
    }}>
      <header>
        <div><strong>{language ? languageName(language, zh) : title}</strong><span>{mode}</span></div>
        <button className="icon-btn" onClick={onClose} aria-label={zh ? "关闭语言菜单" : "Close language menu"}><Icon name="x" extra="sm" /></button>
      </header>
      {pending && scope ? <div className="file-association-confirm">
        <strong>{pending.language ? (zh ? "确认项目关联" : "Confirm project association") : (zh ? "移除项目关联？" : "Remove project association?")}</strong>
        <code>{pattern(pending.rule)} → {pending.language ? languageName(languageById(pending.language), zh) : (zh ? "自动识别" : "Automatic")}</code>
        <p>{prior(pending.rule) && pending.language ? (zh ? "将替换现有关联。" : "This will replace the existing rule. ") : null}
          {zh ? "只影响本项目中匹配的文件，源文件不会改变。" : "Applies only to matching files in this project. Source files stay unchanged."}</p>
        <footer><button autoFocus className="btn small outline" onClick={() => setPending(undefined)}>{zh ? "取消" : "Cancel"}</button>
          <button className="btn small primary" onClick={() => {
            const existing = prior(pending.rule);
            const saved = updateAssociation(scope, existing ?? pending.rule, pending.language);
            onSaved(saved, !pending.language);
          }}>{pending.language ? (zh ? "确认关联" : "Apply rule") : (zh ? "确认移除" : "Remove rule")}</button>
        </footer>
      </div> : <>
        <label className="file-language-filter"><Icon name="search" extra="sm" />
          <input ref={search} role="combobox" aria-expanded="true" aria-controls={id} aria-autocomplete="list"
            aria-activedescendant={results.length ? id + index : undefined} aria-label={title} autoComplete="off" spellCheck={false}
            placeholder={zh ? "搜索语言、别名或后缀" : "Search languages, aliases or extensions"} value={query}
            onChange={event => { setQuery(event.target.value); setIndex(0); }} onKeyDown={keys} />
        </label>
        <div className="file-language-actions">
          <button aria-pressed={!manual} onClick={() => onChoose()}>{zh ? "自动识别" : "Automatic"}</button>
          <button aria-pressed={language === plain} onClick={() => onChoose("plaintext")}>{languageName(plain, zh)}</button>
        </div>
        <div role="listbox" aria-label={zh ? "内置语言" : "Built-in languages"} id={id} className="file-language-options">
          {results.map((item, position) => <button key={item.id} type="button" id={id + position} role="option" tabIndex={-1}
            aria-selected={item === language} className={index === position ? "is-focused" : undefined}
            onMouseDown={event => event.preventDefault()} onClick={() => onChoose(item.id)}>
            <span>{item.name}</span>
            {candidates.includes(item) && <small>{zh ? "匹配" : "Match"}</small>}
            <span>{item.codeMirror ? (zh ? "编辑语法" : "Editor") : (zh ? "只读着色" : "Read-only color")}</span>
            {item === language && <Icon name="check" extra="sm" />}
          </button>)}
          {!results.length && <p className="file-language-empty">{zh ? "未找到匹配的内置语言" : "No matching built-in language"}</p>}
        </div>
        <footer className="file-associations">
          {scope && (language || match) ? <>
            <span>{zh ? "本项目" : "This project"}</span>
            {language && choices.map(rule => <button key={rule.kind + rule.match} title={pattern(rule)} disabled={prior(rule)?.language === language.id}
              onClick={() => setPending({ rule, language: language.id })}>
              {zh ? "关联 " : "Associate "}{pattern(rule)}
            </button>)}
            {match && <button onClick={() => setPending({ rule: match })}>{zh ? "移除关联 " : "Remove "}{pattern(match)}</button>}
          </> : <span>{scope ? (zh ? "选择语言后可建立项目关联" : "Choose a language to associate with this project")
            : (zh ? "当前来源仅支持临时选择" : "Only temporary choices are available for this source")}</span>}
        </footer>
      </>}
    </section>
  </div>;
}
