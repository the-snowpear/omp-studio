import { useEffect, useMemo, useRef, useState } from "react";
import type { SettingsRegistryValue } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { AppSelect } from "../AppSelect";

type RuleValue = Record<string, SettingsRegistryValue>;
type Rule = { id: number; value: RuleValue };
type Entry =
  | { id: number; kind: "rule"; value: RuleValue }
  | { id: number; kind: "group"; value: RuleValue; rulesKey: "rules" | "values" | "items"; rules: Rule[] }
  | { id: number; kind: "preserved"; value: SettingsRegistryValue };

const PATH_KEYS = ["path", "paths", "pathPrefix", "pathPrefixes"] as const;
const RULE_KEYS = ["rules", "values", "items"] as const;
function isRecord(value: SettingsRegistryValue): value is RuleValue {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readEntries(value: SettingsRegistryValue, nextId: () => number): Entry[] {
  if (!Array.isArray(value)) return [];
  return value.map(item => {
    if (isRecord(item)) {
      const rulesKey = RULE_KEYS.find(key => Array.isArray(item[key]));
      if (rulesKey && PATH_KEYS.some(key => item[key] !== undefined)) {
        return {
          id: nextId(), kind: "group", value: item, rulesKey,
          rules: (item[rulesKey] as SettingsRegistryValue[]).map(rule =>
            isRecord(rule) && typeof rule.message === "string"
              ? { id: nextId(), value: rule }
              : { id: nextId(), value: { message: JSON.stringify(rule) } },
          ),
        };
      }
      if (typeof item.message === "string") return { id: nextId(), kind: "rule", value: item };
    }
    return { id: nextId(), kind: "preserved", value: item };
  });
}

function entriesValue(entries: Entry[]): SettingsRegistryValue[] {
  return entries.map(entry => entry.kind === "group"
    ? { ...entry.value, [entry.rulesKey]: entry.rules.map(rule => rule.value) }
    : entry.value);
}

function validate(entries: Entry[], t: ReturnType<typeof useI18n>["t"]): string | undefined {
  for (const [index, entry] of entries.entries()) {
    if (entry.kind === "preserved") continue;
    const rules = entry.kind === "group" ? entry.rules.map(rule => rule.value) : [entry.value];
    if (entry.kind === "group") {
      for (const key of PATH_KEYS) {
        const scope = entry.value[key];
        if (scope === undefined) continue;
        if (key === "path" || key === "pathPrefix") {
          if (typeof scope !== "string" || !scope.trim()) return t("toolInterceptor.validation.path");
        } else if (!Array.isArray(scope) || scope.some(item => typeof item !== "string" || !item.trim())) {
          return t("toolInterceptor.validation.paths");
        }
      }
      if (!PATH_KEYS.some(key => entry.value[key] !== undefined)) return t("toolInterceptor.validation.path");
    }
    for (const [ruleIndex, rule] of rules.entries()) {
      if (typeof rule.message !== "string" || !rule.message.trim()) return t("toolInterceptor.validation.message", { rule: index + 1, nested: ruleIndex + 1 });
      if (rule.tools !== undefined && typeof rule.tools !== "string" && (!Array.isArray(rule.tools) || rule.tools.some(item => typeof item !== "string"))) return t("toolInterceptor.validation.tools");
      if (rule.whenPolicy !== undefined && rule.whenPolicy !== "prompt" && rule.whenPolicy !== "allow") return t("toolInterceptor.validation.policy");
      if (rule.threshold !== undefined && (typeof rule.threshold !== "number" || !Number.isFinite(rule.threshold) || rule.threshold < 0 || rule.threshold > 1)) return t("toolInterceptor.validation.threshold");
      if (["suggestedTool", "pattern", "flags", "question"].some(key => rule[key] !== undefined && typeof rule[key] !== "string")) return t("toolInterceptor.validation.fields");
      if (rule.pattern !== undefined) {
        if (typeof rule.pattern !== "string" || (rule.flags !== undefined && typeof rule.flags !== "string")) return t("toolInterceptor.validation.pattern");
        try { new RegExp(rule.pattern, typeof rule.flags === "string" ? rule.flags : ""); }
        catch { return t("toolInterceptor.validation.pattern"); }
      }
      if (rule.flags !== undefined && typeof rule.flags !== "string") return t("toolInterceptor.validation.pattern");
    }
  }
  return undefined;
}

function text(value: SettingsRegistryValue | undefined): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === "string").join(", ");
  return "";
}

function Field({ label, value, disabled, onChange, multiline = false, mono = false, type = "text" }: {
  label: string; value: string; disabled: boolean; onChange(value: string): void; multiline?: boolean; mono?: boolean; type?: "text" | "number";
}) {
  const className = `input${mono ? " mono" : ""}`;
  return <label className="ti-field"><span>{label}</span>{multiline
    ? <textarea className={className} rows={2} value={value} disabled={disabled} onChange={event => onChange(event.target.value)} />
    : <input className={className} type={type} min={type === "number" ? 0 : undefined} max={type === "number" ? 1 : undefined} step={type === "number" ? "any" : undefined} value={value} disabled={disabled} spellCheck={false} onChange={event => onChange(event.target.value)} />}</label>;
}

export function ToolInterceptorRulesEditor({ value, disabled, label, save }: {
  value: SettingsRegistryValue; disabled: boolean; label: string; save(value: SettingsRegistryValue): void;
}) {
  const { t } = useI18n();
  const sequence = useRef(0);
  const nextId = () => ++sequence.current;
  const baseline = useMemo(() => JSON.stringify(value), [value]);
  const [entries, setEntries] = useState<Entry[]>(() => readEntries(value, nextId));
  const [error, setError] = useState<string>();
  useEffect(() => { setEntries(readEntries(value, nextId)); setError(undefined); }, [baseline]); // eslint-disable-line react-hooks/exhaustive-deps

  const serialized = JSON.stringify(entriesValue(entries));
  const dirty = serialized !== baseline;
  const updateEntry = (id: number, patch: (value: RuleValue) => RuleValue) => setEntries(items => items.map(item => item.id === id && item.kind !== "preserved" ? { ...item, value: patch(item.value) } : item));
  const updateRule = (entryId: number, ruleId: number, patch: (value: RuleValue) => RuleValue) => setEntries(items => items.map(item => {
    if (item.id !== entryId) return item;
    if (item.kind === "rule") return { ...item, value: patch(item.value) };
    if (item.kind !== "group") return item;
    return { ...item, rules: item.rules.map(rule => rule.id === ruleId ? { ...rule, value: patch(rule.value) } : rule) };
  }));
  const updateField = (entryId: number, ruleId: number | undefined, key: string, raw: string) => {
    const patch = (previous: RuleValue): RuleValue => {
      const next = { ...previous };
      if (key === "tools") {
        const parsed = raw.split(/[\s,]+/u).filter(Boolean);
        if (!parsed.length) delete next.tools;
        else next.tools = typeof previous.tools === "string" ? parsed.join(", ") : parsed;
      } else if (key === "threshold") {
        if (!raw.trim()) delete next.threshold;
        else next.threshold = Number(raw);
      } else if (!raw) delete next[key];
      else next[key] = raw;
      return next;
    };
    if (ruleId === undefined) updateEntry(entryId, patch);
    else updateRule(entryId, ruleId, patch);
    setError(undefined);
  };
  const removeRule = (entryId: number, ruleId: number) => setEntries(items => items.map(item => item.id === entryId && item.kind === "group" ? { ...item, rules: item.rules.filter(rule => rule.id !== ruleId) } : item));
  const ruleEditor = (entryId: number, ruleId: number | undefined, rule: RuleValue, index: number, count: number) => <div className="ti-rule" key={ruleId ?? entryId}>
    <div className="ti-rule-heading"><span>{t("toolInterceptor.rule", { index: index + 1 })}</span>
      {ruleId !== undefined ? <span className="bash-rule-tools">
        <button type="button" className="icon-btn" aria-label={t("toolInterceptor.moveRuleUp")} disabled={disabled || index === 0} onClick={() => setEntries(items => items.map(item => {
          if (item.id !== entryId || item.kind !== "group") return item;
          const rules = item.rules.slice(), [current] = rules.splice(index, 1); rules.splice(index - 1, 0, current!); return { ...item, rules };
        }))}><Icon name="chevron-u" extra="sm" /></button>
        <button type="button" className="icon-btn" aria-label={t("toolInterceptor.moveRuleDown")} disabled={disabled || index === count - 1} onClick={() => setEntries(items => items.map(item => {
          if (item.id !== entryId || item.kind !== "group") return item;
          const rules = item.rules.slice(), [current] = rules.splice(index, 1); rules.splice(index + 1, 0, current!); return { ...item, rules };
        }))}><Icon name="chevron-d" extra="sm" /></button>
        <button type="button" className="icon-btn" aria-label={t("toolInterceptor.removeRule")} disabled={disabled} onClick={() => removeRule(entryId, ruleId)}><Icon name="x" extra="sm" /></button>
      </span> : null}
    </div>
    <div className="ti-fields">
      <Field label={t("toolInterceptor.tools")} value={text(rule.tools)} disabled={disabled} mono onChange={value => updateField(entryId, ruleId, "tools", value)} />
      <Field label={t("toolInterceptor.suggestedTool")} value={text(rule.suggestedTool)} disabled={disabled} mono onChange={value => updateField(entryId, ruleId, "suggestedTool", value)} />
      <label className="ti-field"><span>{t("toolInterceptor.whenPolicy")}</span><AppSelect className="select" value={text(rule.whenPolicy)} disabled={disabled} onChange={event => updateField(entryId, ruleId, "whenPolicy", event.target.value)}><option value="">{t("toolInterceptor.anyPolicy")}</option><option value="prompt">prompt</option><option value="allow">allow</option></AppSelect></label>
      <Field label={t("toolInterceptor.pattern")} value={text(rule.pattern)} disabled={disabled} mono onChange={value => updateField(entryId, ruleId, "pattern", value)} />
      <Field label={t("toolInterceptor.flags")} value={text(rule.flags)} disabled={disabled} mono onChange={value => updateField(entryId, ruleId, "flags", value)} />
      <Field label={t("toolInterceptor.threshold")} type="number" value={rule.threshold === undefined ? "" : String(rule.threshold)} disabled={disabled} mono onChange={value => updateField(entryId, ruleId, "threshold", value)} />
      <Field label={t("toolInterceptor.question")} value={text(rule.question)} disabled={disabled} multiline onChange={value => updateField(entryId, ruleId, "question", value)} />
      <Field label={t("toolInterceptor.message")} value={text(rule.message)} disabled={disabled} multiline onChange={value => updateField(entryId, ruleId, "message", value)} />
    </div>
  </div>;

  return <section className="ti-editor" role="group" aria-label={label}>
    <div className="ti-guidance">
      <p>{t("toolInterceptor.judgeNote")}</p>
      <p>{t("toolInterceptor.failOpenNote")}</p>
    </div>
    {entries.map((entry, index) => entry.kind === "preserved" ? <details className="ti-preserved" key={entry.id}><summary>{t("toolInterceptor.preserved", { index: index + 1 })}</summary><pre>{JSON.stringify(entry.value, null, 2)}</pre><button className="btn small ghost" type="button" disabled={disabled} onClick={() => setEntries(items => items.filter(item => item.id !== entry.id))}>{t("toolInterceptor.removeEntry")}</button></details>
      : <article className={`ti-entry${entry.kind === "group" ? " is-group" : ""}`} key={entry.id}>
        <header className="ti-entry-head"><strong>{entry.kind === "group" ? t("toolInterceptor.pathGroup", { index: index + 1 }) : t("toolInterceptor.rule", { index: index + 1 })}</strong><span className="bash-rule-tools">
          <button className="icon-btn" type="button" aria-label={t("toolInterceptor.moveEntryUp")} disabled={disabled || index === 0} onClick={() => setEntries(items => { const next = items.slice(), [current] = next.splice(index, 1); next.splice(index - 1, 0, current!); return next; })}><Icon name="chevron-u" extra="sm" /></button>
          <button className="icon-btn" type="button" aria-label={t("toolInterceptor.moveEntryDown")} disabled={disabled || index === entries.length - 1} onClick={() => setEntries(items => { const next = items.slice(), [current] = next.splice(index, 1); next.splice(index + 1, 0, current!); return next; })}><Icon name="chevron-d" extra="sm" /></button>
          <button className="icon-btn" type="button" aria-label={t("toolInterceptor.removeEntry")} disabled={disabled} onClick={() => setEntries(items => items.filter(item => item.id !== entry.id))}><Icon name="x" extra="sm" /></button>
        </span></header>
        {entry.kind === "group" ? <div className="ti-paths">{PATH_KEYS.map(key => entry.value[key] === undefined ? null : <Field key={key} label={key} value={text(entry.value[key])} disabled={disabled} mono onChange={raw => {
          const nextValue: SettingsRegistryValue = key === "path" || key === "pathPrefix" ? raw : raw.split(/[\n,]+/u).map(item => item.trim()).filter(Boolean);
          updateEntry(entry.id, current => {
            const next = { ...current };
            if (!raw.trim()) delete next[key]; else next[key] = nextValue;
            return next;
          });
          setError(undefined);
        }} />)}
          <label className="ti-field"><span>{t("toolInterceptor.addPathKey")}</span><AppSelect className="select" aria-label={t("toolInterceptor.addPathKey")} value="" disabled={disabled} onChange={event => {
            const key = event.target.value as typeof PATH_KEYS[number];
            if (!key) return;
            updateEntry(entry.id, current => ({ ...current, [key]: key === "path" || key === "pathPrefix" ? "" : [] }));
          }}><option value="">{t("toolInterceptor.choosePathKey")}</option>{PATH_KEYS.filter(key => entry.value[key] === undefined).map(key => <option key={key} value={key}>{key}</option>)}</AppSelect></label>
        </div> : null}
        {entry.kind === "rule" ? ruleEditor(entry.id, undefined, entry.value, index, entries.length) : entry.rules.map((rule, ruleIndex) => ruleEditor(entry.id, rule.id, rule.value, ruleIndex, entry.rules.length))}
        {entry.kind === "group" ? <button type="button" className="btn small ghost ti-add-rule" disabled={disabled} onClick={() => setEntries(items => items.map(item => item.id === entry.id && item.kind === "group" ? { ...item, rules: [...item.rules, { id: nextId(), value: { message: "" } }] } : item))}><Icon name="plus" extra="sm" />{t("toolInterceptor.addRule")}</button> : null}
      </article>)}
    {error ? <p className="feature-error" role="alert">{error}</p> : null}
    <footer className="ti-actions">
      <button type="button" className="btn small ghost" disabled={disabled} onClick={() => setEntries(items => [...items, { id: nextId(), kind: "rule", value: { message: "" } }])}><Icon name="plus" extra="sm" />{t("toolInterceptor.addRule")}</button>
      <button type="button" className="btn small ghost" disabled={disabled} onClick={() => setEntries(items => [...items, { id: nextId(), kind: "group", value: { pathPrefix: "", rules: [] }, rulesKey: "rules", rules: [] }])}><Icon name="plus" extra="sm" />{t("toolInterceptor.addPathGroup")}</button>
      <button type="button" className="btn small outline" disabled={disabled || !dirty} onClick={() => {
        const validation = validate(entries, t);
        if (validation) { setError(validation); return; }
        save(entriesValue(entries)); setError(undefined);
      }}>{t("toolInterceptor.save")}</button>
    </footer>
  </section>;
}
