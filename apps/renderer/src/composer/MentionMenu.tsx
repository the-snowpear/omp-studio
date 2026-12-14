import { Fragment, useLayoutEffect, useRef } from "react";
import type { SessionKind } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon, type IconName } from "../icons";
import { useRuntime195 } from "../client/Runtime195Context";
import { isDeprecatedMentionQuery, composerMentionScopes, mentionCategory, mentionScope, mentionSearch, orderMentionCandidates, scopedMentionQuery } from "./mentionScopes";
import type { MentionCandidate, MentionScope } from "./types";
import "./mentionMenu.css";

const ICONS: Record<MentionScope, IconName> = {
  files: "file",
  models: "bot",
  agents: "network",
  chat: "message",
  vcs: "branch",
  int: "plug",
  mcp: "plug",
  ssh: "terminal",
  secrets: "lock",
  skills: "sparkles",
};

export function localizeMentionStatus(status: string, zh: boolean): string {
  switch (status) {
    case "running": return zh ? "运行中" : "Running";
    case "idle": return zh ? "空闲" : "Idle";
    case "starting": return zh ? "启动中" : "Starting";
    case "parked": return zh ? "已挂起" : "Parked";
    case "reviving": return zh ? "恢复中" : "Reviving";
    case "completed": return zh ? "已完成" : "Completed";
    case "failed": return zh ? "失败" : "Failed";
    case "aborted": return zh ? "已中止" : "Aborted";
    case "released": return zh ? "已释放" : "Released";
    case "dirty": return zh ? "已修改" : "Modified";
    case "recent": return zh ? "最近" : "Recent";
    default: return status;
  }
}

export function MentionMenu({ trigger, query, items, sessionKind = "agent", activeIndex, keyboardActive, emptyHint, onSelect, onHover, onScope, onConvert, addedSkills, onRemoveSkill }: {
  trigger: "@" | "/" | "^";
  sessionKind?: SessionKind;
  query: string;
  items: readonly MentionCandidate[];
  activeIndex: number;
  keyboardActive: boolean;
  emptyHint?: string;
  onSelect: (item: MentionCandidate) => void;
  addedSkills?: ReadonlySet<string>;
  onRemoveSkill?: (item: MentionCandidate) => void;
  onHover: (item: MentionCandidate) => void;
  onScope?: (scope: MentionScope | undefined) => void;
  /** Rewrites a deprecated `@mcp:` query to `@int:` in place. */
  onConvert?: () => void;
}) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const resultsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (resultsRef.current) resultsRef.current.scrollTop = 0;
  }, [trigger, query]);
  useLayoutEffect(() => {
    if (!keyboardActive) return;
    const list = resultsRef.current;
    const active = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !active) return;
    const bounds = list.getBoundingClientRect(), item = active.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop -= bounds.top - item.top;
    else if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [activeIndex, keyboardActive]);
  const labels: Record<MentionScope, string> = {
    files: zh ? "文件" : "Files",
    models: zh ? "模型" : "Models",
    agents: zh ? "子代理" : "Subagents",
    chat: zh ? "会话" : "Chat",
    vcs: "Git",
    int: t("r195.mention.int"),
    mcp: "MCP",
    ssh: "SSH",
    secrets: zh ? "秘密" : "Secrets",
    skills: zh ? "技能" : "Skills",
  };
  const modern = useRuntime195().runtime195;
  const picker = trigger === "/";
  const rawScope = picker ? "skills" : trigger === "^" ? "models" : mentionScope(query);
  const scope = rawScope === "int" && !modern ? "mcp" : rawScope;
  const search = picker ? query : mentionSearch(query);
  const selectedScope = scope ?? (sessionKind === "chat" ? "files" : undefined);
  const prefixFor = (category?: MentionScope) => category && !(sessionKind === "chat" && category === "files")
    ? "@" + scopedMentionQuery(category, "") : "@";
  const scopes = composerMentionScopes(sessionKind);
  const tabs = sessionKind === "chat" ? scopes : [undefined, ...scopes];
  const ordered = picker ? items : orderMentionCandidates(items);
  const active = ordered[activeIndex];
  const added = active?.kind === "skill" && addedSkills?.has(active.name ?? active.label);
  function skillRow(item: MentionCandidate, index: number) {
    const name = item.name ?? item.label;
    const selected = addedSkills?.has(name);
    return <div className={"cm-skill-row" + (index === activeIndex ? " active" : "")} key={item.id} onMouseMove={() => { if (index !== activeIndex) onHover(item); }}>
      <button type="button" role="option" aria-selected={index === activeIndex} className="cm-mention-item category-skills"
        onMouseDown={event => { event.preventDefault(); onSelect(item); }}>
        <Icon name="sparkles" extra="sm" />
        <span className="cm-mention-label">{item.label}</span>
        {item.detail && <span className="cm-mention-detail">{item.detail}</span>}
        {selected && <span className="cm-skill-added"><Icon name="check" extra="xs" />{t("composer.skillAdded")}</span>}
      </button>
      {selected && <button type="button" className="cm-skill-remove" aria-label={t("skills.removeAria", { name })}
        onMouseDown={event => event.preventDefault()} onClick={() => onRemoveSkill?.(item)}>
        <Icon name="x" extra="xs" />{t("skills.remove")}
      </button>}
    </div>;
  }
  const grouped: Array<{ category: MentionScope; entries: Array<{ item: MentionCandidate; index: number }> }> = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index]!;
    const category = mentionCategory(item);
    const current = grouped[grouped.length - 1];
    if (current && current.category === category) current.entries.push({ item, index });
    else grouped.push({ category, entries: [{ item, index }] });
  }
  return <div className={"cm-mention cm-mention-palette" + (picker ? " cm-skill-picker" : "")}>
    {trigger === "@" ? <div className="cm-mention-scopes" role="tablist" aria-label={zh ? "引用分类" : "Mention categories"}>
      {tabs.map(item => {
        const category = !modern && item === "int" ? "mcp" : item;
        const label = category ? labels[category] : zh ? "全部" : "All";
        return <button type="button" key={category ?? "all"} role="tab" aria-selected={selectedScope === category}
          data-tip={`${label}  ${prefixFor(category)}`} className="cm-mention-scope"
          onMouseDown={event => { event.preventDefault(); onScope?.(category); }}>
          {category ? <Icon name={ICONS[category]} /> : <span className="cm-mention-all" aria-hidden="true">ALL</span>}
          <span className="sr-only">{label}</span>
        </button>;
      })}
    </div> : null}
    {trigger === "@" && sessionKind !== "chat" && modern && isDeprecatedMentionQuery(query) ? <div className="cm-mention-renamed" role="status">
      <Icon name="info" extra="xs" /><span>{t("r195.mention.renamed")}</span>
      <button type="button" className="btn tiny outline" onMouseDown={event => { event.preventDefault(); onConvert?.(); }}>{t("r195.mention.convert")}</button>
    </div> : null}
    <div className="cm-mention-head">
      <span>{trigger === "@" ? prefixFor(scope) : picker ? "/skill:" : "^"}</span>
      <span className="muted tiny">{search || (scope === "int" ? (zh ? "浏览器、电脑操作和 MCP 资源" : "Browser, computer use and MCP resources")
        : scope === "vcs" ? (zh ? "分支、提交、标签、差异、PR 和议题" : "Branches, commits, tags, diffs, PRs and issues")
        : scope ? labels[scope] : sessionKind === "chat" ? t("chatComposer.mentionSearch") : zh ? "搜索所有引用" : "Search all references")}</span>
    </div>
    <div ref={resultsRef} className="cm-mention-results" role="listbox" aria-label={picker ? labels.skills : zh ? "引用搜索结果" : "Mention search results"}>
      {ordered.length === 0 ? <div className="cm-mention-empty muted small">{emptyHint ?? (picker ? t("composer.skillEmpty") : zh ? "没有匹配项，继续输入或切换分类" : "No matches. Keep typing or switch categories.")}</div>
        : grouped.map(({ category, entries }) => <Fragment key={category}>
          {grouped.length > 1 ? <div className={"cm-mention-group category-" + category}><Icon name={ICONS[category]} extra="xs" />{labels[category]}<span>{entries.length}</span></div> : null}
          {entries.map(({ item, index }) => item.kind === "skill" ? skillRow(item, index) : <button key={item.id} type="button" role="option" aria-selected={index === activeIndex}
            className={"cm-mention-item category-" + category + (index === activeIndex ? " active" : "")} onMouseMove={() => { if (index !== activeIndex) onHover(item); }}
            onMouseDown={event => { event.preventDefault(); onSelect(item); }}>
            <Icon name={ICONS[category]} extra="sm" /><span className="cm-mention-label">{item.label}</span>
            {item.namespaceShortcut ? <kbd>Tab</kbd> : null}
            {item.status ? <span className={"cm-mention-status status-" + item.status}>{localizeMentionStatus(item.status, zh)}</span> : null}
            {item.detail ? <span className="cm-mention-detail">{item.detail}</span> : null}
          </button>)}
        </Fragment>)}
    </div>
    <div className="cm-mention-help muted tiny">{picker || added ? t("composer.skillKeys") : search ? (zh ? "↑↓ 选择 · Tab 插入 · Esc 关闭" : "↑↓ select · Tab insert · Esc close") : (zh ? "Tab / Shift+Tab 切换分类 · Backspace 返回" : "Tab / Shift+Tab switch categories · Backspace back")}{added && t("composer.skillRemoveKey")}</div>
  </div>;
}
