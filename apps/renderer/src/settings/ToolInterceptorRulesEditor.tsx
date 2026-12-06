import { useEffect, useMemo, useRef, useState } from "react";
import type { SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { AppSelect } from "../AppSelect";

type RuleValue = Record<string, SettingsRegistryValue>;
type EditableRule = { id: number; kind: "rule"; value: RuleValue; tools: string; threshold: string };
type Rule = EditableRule | { id: number; kind: "preserved"; value: SettingsRegistryValue };
type PathKey = typeof PATH_KEYS[number];
type PathGroup = {
  id: number;
  kind: "group";
  value: RuleValue;
  rulesKey: typeof RULE_KEYS[number];
  rules: Rule[];
  pathDrafts: Partial<Record<PathKey, string>>;
};
type Entry = Rule | PathGroup;

const PATH_KEYS = ["path", "paths", "pathPrefix", "pathPrefixes"] as const;
const RULE_KEYS = ["rules", "values", "items"] as const;

function text(value: SettingsRegistryValue | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(", ");
  return "";
}

function readRule(value: SettingsRegistryValue, nextId: () => number): Rule {
  if (value === null || typeof value !== "object" || Array.isArray(value) || typeof value.message !== "string") {
    return { id: nextId(), kind: "preserved", value };
  }
  return {
    id: nextId(),
    kind: "rule",
    value,
    tools: text(value.tools),
    threshold: value.threshold === undefined ? "" : String(value.threshold),
  };
}

function readEntries(value: SettingsRegistryValue, nextId: () => number): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (item !== null && typeof item === "object" && !Array.isArray(item)) {
      const rulesKey = RULE_KEYS.find(key => Array.isArray(item[key]));
      if (rulesKey && PATH_KEYS.some(key => item[key] !== undefined)) {
        const pathDrafts: PathGroup["pathDrafts"] = {};
        for (const key of PATH_KEYS) {
          if (item[key] !== undefined) pathDrafts[key] = text(item[key]);
        }
        return {
          id: nextId(),
          kind: "group",
          value: item,
          rulesKey,
          rules: (item[rulesKey] as SettingsRegistryValue[]).map(rule => readRule(rule, nextId)),
          pathDrafts,
        };
      }
    }
    return readRule(item, nextId);
  });
}

function ruleValue(rule: Rule): SettingsRegistryValue {
  if (rule.kind === "preserved") return rule.value;
  const next = { ...rule.value };
  if (rule.tools !== text(rule.value.tools)) {
    const tools = rule.tools.split(/[\s,]+/u).filter(Boolean);
    if (!tools.length) delete next.tools;
    else next.tools = typeof rule.value.tools === "string" && tools.length === 1 ? tools[0]! : tools;
  }
  if (rule.threshold !== (rule.value.threshold === undefined ? "" : String(rule.value.threshold))) {
    if (!rule.threshold.trim()) delete next.threshold;
    else {
      const threshold = Number(rule.threshold);
      // Keep invalid literals intact for Runtime validation, never serialize NaN as null.
      next.threshold = Number.isFinite(threshold) ? threshold : rule.threshold;
    }
  }
  return next;
}

function entriesValue(entries: Entry[]): SettingsRegistryValue[] {
  return entries.map(entry => {
    if (entry.kind !== "group") return ruleValue(entry);
    const next = { ...entry.value, [entry.rulesKey]: entry.rules.map(ruleValue) };
    for (const key of PATH_KEYS) {
      const raw = entry.pathDrafts[key];
      if (raw === undefined || raw === text(entry.value[key])) continue;
      if (!raw.trim()) delete next[key];
      else next[key] = key === "path" || key === "pathPrefix"
        ? raw
        : raw.split(/[\n,]+/u).map(item => item.trim()).filter(Boolean);
    }
    return next;
  });
}

function moveItem<T>(items: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = items.slice();
  next.splice(index + delta, 0, next.splice(index, 1)[0]!);
  return next;
}

function Field({ label, value, disabled, onChange, multiline = false, mono = false, inputMode }: {
  label: string;
  value: string;
  disabled: boolean;
  onChange(value: string): void;
  multiline?: boolean;
  mono?: boolean;
  inputMode?: "decimal";
}) {
  const className = `input${mono ? " mono" : ""}`;
  return (
    <label className="ti-field">
      <span>{label}</span>
      {multiline ? (
        <textarea
          className={className} rows={2} value={value} disabled={disabled}
          onChange={event => onChange(event.target.value)}
        />
      ) : (
        <input
          className={className} type="text" inputMode={inputMode} value={value}
          disabled={disabled} spellCheck={false}
          onChange={event => onChange(event.target.value)}
        />
      )}
    </label>
  );
}

export function ToolInterceptorRulesEditor({ value, disabled, label, save }: {
  value: SettingsRegistryValue;
  disabled: boolean;
  label: string;
  save(value: SettingsRegistryValue): void;
}) {
  const { t } = useI18n();
  const sequence = useRef(0);
  const nextId = () => ++sequence.current;
  const baseline = useMemo(() => JSON.stringify(value), [value]);
  const [entries, setEntries] = useState<Entry[]>(() => readEntries(value, nextId));
  useEffect(() => {
    setEntries(readEntries(value, nextId));
  }, [baseline]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(entriesValue(entries)) !== baseline;
  const updateGroup = (id: number, patch: (group: PathGroup) => PathGroup) => {
    setEntries(items => items.map(item => item.id === id && item.kind === "group" ? patch(item) : item));
  };
  const updateRule = (entryId: number, ruleId: number | undefined, patch: (rule: EditableRule) => EditableRule) => {
    setEntries(items => items.map(item => {
      if (item.id !== entryId) return item;
      if (item.kind === "rule") return patch(item);
      if (item.kind !== "group") return item;
      return {
        ...item,
        rules: item.rules.map(rule => rule.id === ruleId && rule.kind === "rule" ? patch(rule) : rule),
      };
    }));
  };
  const updateField = (entryId: number, ruleId: number | undefined, key: string, raw: string) => {
    updateRule(entryId, ruleId, rule => {
      if (key === "tools" || key === "threshold") return { ...rule, [key]: raw };
      const next = { ...rule.value };
      if (!raw) delete next[key];
      else next[key] = raw;
      return { ...rule, value: next };
    });
  };
  const removeRule = (entryId: number, ruleId: number) => {
    updateGroup(entryId, group => ({ ...group, rules: group.rules.filter(rule => rule.id !== ruleId) }));
  };
  const preservedEditor = (rule: Extract<Rule, { kind: "preserved" }>, index: number, remove: () => void, removeLabel: string) => (
    <details className="ti-preserved" key={rule.id}>
      <summary>{t("toolInterceptor.preserved", { index: index + 1 })}</summary>
      <pre>{JSON.stringify(rule.value, null, 2)}</pre>
      <button className="btn small ghost" type="button" disabled={disabled} onClick={remove}>
        {removeLabel}
      </button>
    </details>
  );
  const ruleEditor = (entryId: number, ruleId: number | undefined, rule: EditableRule, index: number, count: number) => (
    <div className="ti-rule" key={ruleId ?? entryId}>
      <div className="ti-rule-heading">
        <span>{t("toolInterceptor.rule", { index: index + 1 })}</span>
        {ruleId !== undefined ? (
          <span className="bash-rule-tools">
            <button
              type="button" className="icon-btn" aria-label={t("toolInterceptor.moveRuleUp")}
              disabled={disabled || index === 0}
              onClick={() => updateGroup(entryId, group => ({ ...group, rules: moveItem(group.rules, index, -1) }))}
            >
              <Icon name="chevron-u" extra="sm" />
            </button>
            <button
              type="button" className="icon-btn" aria-label={t("toolInterceptor.moveRuleDown")}
              disabled={disabled || index === count - 1}
              onClick={() => updateGroup(entryId, group => ({ ...group, rules: moveItem(group.rules, index, 1) }))}
            >
              <Icon name="chevron-d" extra="sm" />
            </button>
            <button
              type="button" className="icon-btn" aria-label={t("toolInterceptor.removeRule")}
              disabled={disabled} onClick={() => removeRule(entryId, ruleId)}
            >
              <Icon name="x" extra="sm" />
            </button>
          </span>
        ) : null}
      </div>
      <div className="ti-fields">
        <Field
          label={t("toolInterceptor.tools")} value={rule.tools} disabled={disabled} mono
          onChange={value => updateField(entryId, ruleId, "tools", value)}
        />
        <Field
          label={t("toolInterceptor.suggestedTool")} value={text(rule.value.suggestedTool)} disabled={disabled} mono
          onChange={value => updateField(entryId, ruleId, "suggestedTool", value)}
        />
        <label className="ti-field">
          <span>{t("toolInterceptor.whenPolicy")}</span>
          <AppSelect
            className="select" value={text(rule.value.whenPolicy)} disabled={disabled}
            onChange={event => updateField(entryId, ruleId, "whenPolicy", event.target.value)}
          >
            <option value="">{t("toolInterceptor.anyPolicy")}</option>
            <option value="prompt">prompt</option>
            <option value="allow">allow</option>
          </AppSelect>
        </label>
        <Field
          label={t("toolInterceptor.pattern")} value={text(rule.value.pattern)} disabled={disabled} mono
          onChange={value => updateField(entryId, ruleId, "pattern", value)}
        />
        <Field
          label={t("toolInterceptor.flags")} value={text(rule.value.flags)} disabled={disabled} mono
          onChange={value => updateField(entryId, ruleId, "flags", value)}
        />
        <Field
          label={t("toolInterceptor.threshold")} inputMode="decimal" value={rule.threshold} disabled={disabled} mono
          onChange={value => updateField(entryId, ruleId, "threshold", value)}
        />
        <Field
          label={t("toolInterceptor.question")} value={text(rule.value.question)} disabled={disabled} multiline
          onChange={value => updateField(entryId, ruleId, "question", value)}
        />
        <Field
          label={t("toolInterceptor.message")} value={text(rule.value.message)} disabled={disabled} multiline
          onChange={value => updateField(entryId, ruleId, "message", value)}
        />
      </div>
    </div>
  );

  return (
    <section className="ti-editor" role="group" aria-label={label}>
      <div className="ti-guidance">
        <p>{t("toolInterceptor.judgeNote")}</p>
        <p>{t("toolInterceptor.failOpenNote")}</p>
      </div>
      {entries.map((entry, index) => {
        if (entry.kind === "preserved") {
          return preservedEditor(entry, index,
            () => setEntries(items => items.filter(item => item.id !== entry.id)),
            t("toolInterceptor.removeEntry"));
        }
        const remainingPathKeys = entry.kind === "group"
          ? PATH_KEYS.filter(key => entry.pathDrafts[key] === undefined)
          : [];
        return (
          <article className={`ti-entry${entry.kind === "group" ? " is-group" : ""}`} key={entry.id}>
            <header className="ti-entry-head">
              <strong>
                {entry.kind === "group"
                  ? t("toolInterceptor.pathGroup", { index: index + 1 })
                  : t("toolInterceptor.rule", { index: index + 1 })}
              </strong>
              <span className="bash-rule-tools">
                <button
                  className="icon-btn" type="button" aria-label={t("toolInterceptor.moveEntryUp")}
                  disabled={disabled || index === 0} onClick={() => setEntries(items => moveItem(items, index, -1))}
                >
                  <Icon name="chevron-u" extra="sm" />
                </button>
                <button
                  className="icon-btn" type="button" aria-label={t("toolInterceptor.moveEntryDown")}
                  disabled={disabled || index === entries.length - 1} onClick={() => setEntries(items => moveItem(items, index, 1))}
                >
                  <Icon name="chevron-d" extra="sm" />
                </button>
                <button
                  className="icon-btn" type="button" aria-label={t("toolInterceptor.removeEntry")}
                  disabled={disabled} onClick={() => setEntries(items => items.filter(item => item.id !== entry.id))}
                >
                  <Icon name="x" extra="sm" />
                </button>
              </span>
            </header>
            {entry.kind === "group" ? (
              <div className="ti-paths">
                {PATH_KEYS.map(key => entry.pathDrafts[key] === undefined ? null : (
                  <Field
                    key={key} label={key} value={entry.pathDrafts[key]} disabled={disabled} mono
                    onChange={raw => updateGroup(entry.id, group => ({
                      ...group, pathDrafts: { ...group.pathDrafts, [key]: raw },
                    }))}
                  />
                ))}
                {remainingPathKeys.length ? (
                  <label className="ti-field">
                    <span>{t("toolInterceptor.addPathKey")}</span>
                    <AppSelect
                      className="select" aria-label={t("toolInterceptor.addPathKey")} value="" disabled={disabled}
                      onChange={event => {
                        const key = event.target.value as PathKey;
                        if (!key) return;
                        updateGroup(entry.id, group => ({ ...group, pathDrafts: { ...group.pathDrafts, [key]: "" } }));
                      }}
                    >
                      <option value="">{t("toolInterceptor.choosePathKey")}</option>
                      {remainingPathKeys.map(key => <option key={key} value={key}>{key}</option>)}
                    </AppSelect>
                  </label>
                ) : null}
              </div>
            ) : null}
            {entry.kind === "rule"
              ? ruleEditor(entry.id, undefined, entry, index, entries.length)
              : entry.rules.map((rule, ruleIndex) => rule.kind === "preserved"
                ? preservedEditor(rule, ruleIndex, () => removeRule(entry.id, rule.id), t("toolInterceptor.removeRule"))
                : ruleEditor(entry.id, rule.id, rule, ruleIndex, entry.rules.length))}
            {entry.kind === "group" ? (
              <button
                type="button" className="btn small ghost ti-add-rule" disabled={disabled}
                onClick={() => updateGroup(entry.id, group => ({
                  ...group, rules: [...group.rules, readRule({ message: "" }, nextId)],
                }))}
              >
                <Icon name="plus" extra="sm" />{t("toolInterceptor.addRule")}
              </button>
            ) : null}
          </article>
        );
      })}
      <footer className="ti-actions">
        <button
          type="button" className="btn small ghost" disabled={disabled}
          onClick={() => setEntries(items => [...items, readRule({ message: "" }, nextId)])}
        >
          <Icon name="plus" extra="sm" />{t("toolInterceptor.addRule")}
        </button>
        <button
          type="button" className="btn small ghost" disabled={disabled}
          onClick={() => setEntries(items => [...items, {
            id: nextId(), kind: "group", value: { pathPrefix: "", rules: [] },
            rulesKey: "rules", rules: [], pathDrafts: { pathPrefix: "" },
          }])}
        >
          <Icon name="plus" extra="sm" />{t("toolInterceptor.addPathGroup")}
        </button>
        <button
          type="button" className="btn small outline" disabled={disabled || !dirty}
          onClick={() => save(entriesValue(entries))}
        >
          {t("toolInterceptor.save")}
        </button>
      </footer>
    </section>
  );
}
