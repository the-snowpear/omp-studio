import { useEffect, useId, useRef, useState } from "react";
import type { AvailableModelRecord } from "@omp-studio/client-contract";
import type { ModelDoseState, ModelInstructionFile, ModelInstructionList, ModelInstructionEntry, ModelInstructionKey, ModelInstructionSaved } from "@omp-studio/studio-protocol";
import { AppSelect } from "../AppSelect";
import { lazyPanel } from "../DeferredPanel";
import { usePreviewMode } from "../preview/PreviewContext";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { hostErrorMessage, waitReceipt } from "../hostError";
import { modelServiceAvailable, type ModelServiceContext } from "./useModelAuth";
import { modelDoseStatus, setModelDoses } from "./modelDoses";
import { useDiscardConfirm } from "./config/ProviderControls";
import { PREVIEW_DOSES, PREVIEW_INSTRUCTIONS, previewDoses, previewInstructionFiles } from "../preview/modelBehaviorPreview";
import "./modelServices.css";

const CapabilityEditor = lazyPanel(() => import("../capabilities/CapabilityEditor").then(module => ({ default: module.CapabilityEditor })));

type PaneProps = { context: ModelServiceContext; visible: boolean };
type BehaviorProps = PaneProps & { models: readonly AvailableModelRecord[]; onDirty: (dirty: boolean) => void };

export function ModelBehaviorPanes(props: BehaviorProps) {
  const { preview } = usePreviewMode();
  const owner = preview ? "preview" : `session:${props.context.sessionId}`;
  return <>
    <ModelDosesPane key={`dose:${owner}`} context={props.context} visible={props.visible} />
    <ModelInstructionsPane key={`markdown:${owner}`} {...props} />
  </>;
}

function ModelDosesPane({ context, visible }: PaneProps) {
  const { preview, marks } = usePreviewMode();
  const zh = useI18n().resolvedLanguage === "zh";
  const recipeId = useId();
  const [state, setState] = useState<ModelDoseState | undefined>(preview ? PREVIEW_DOSES : undefined);
  const [recipe, setRecipe] = useState("");
  const [manualOpen, setManualOpen] = useState<boolean | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const epoch = useRef(0);
  const prevSelector = useRef<string | undefined>(state?.selector);
  const available = preview || modelServiceAvailable(context, "models.doses.get");
  const writable = preview || modelServiceAvailable(context, "models.doses.set");
  useEffect(() => {
    if (!visible || preview || !available) return;
    const token = ++epoch.current;
    setError(undefined); setBusy(true);
    void context.client!.query("models.doses.get", { sessionId: context.sessionId! }).then(next => {
      if (token === epoch.current) {
        if (prevSelector.current !== undefined && prevSelector.current !== next.selector) setRecipe("");
        prevSelector.current = next.selector;
        setState(next);
      }
    }).catch(cause => { if (token === epoch.current) setError(cause); })
      .finally(() => { if (token === epoch.current) setBusy(false); });
    return () => { epoch.current++; };
  }, [available, context.client, context.sessionId, preview, visible, refresh]);

  async function save(value: string | null) {
    if (!state || !writable || busy) return;
    const token = ++epoch.current;
    setBusy(true); setError(undefined);
    try {
      const next = preview ? previewDoses(value) : await setModelDoses(context.client!, state, value);
      if (token === epoch.current) {
        prevSelector.current = next.selector;
        setState(next);
        setRecipe("");
      }
    } catch (cause) { if (token === epoch.current) setError(cause); }
    finally { if (token === epoch.current) setBusy(false); }
  }

  if (!visible) return null;
  const open = manualOpen ?? (!available || !state || state.supportsDoses || Boolean(state.saved));
  const presets = Object.entries(state?.presets ?? {});
  const example = presets[0] ? `${presets[0][0]}*0.5 L43N1087+0.2` : "L43N1087+0.2 L1N2-0.1";
  const recipeTokens = new Set(recipe.split(/[\s,]+/).map(part => part.split("*")[0]!).filter(Boolean));
  const doseTone = state?.saved?.active ? "active" : state?.saved ? "paused" : state && !state.supportsDoses ? "unsupported" : "off";
  const badgeText = !available ? null
    : doseTone === "active" ? (zh ? "生效中" : "Active")
      : doseTone === "paused" ? (zh ? "已暂停" : "Paused")
        : doseTone === "unsupported" ? (zh ? "当前模型不支持" : "Unsupported")
          : state ? (zh ? "未开启" : "Off") : null;
  const badgeClass = doseTone === "active" ? "green" : doseTone === "paused" ? "amber" : "gray";

  return <section className="model-native-access model-dose-pane mp-sec" aria-busy={busy} data-open={open || undefined}>
    <header className="model-behavior-head">
      <h3>
        <button
          type="button"
          className="model-behavior-toggle"
          aria-expanded={open}
          onClick={() => setManualOpen(!open)}
        >
          <Icon name="flask" extra="sm" />
          <span className="model-behavior-title">
            {zh ? "神经元剂量" : "Neuron doses"}
            <code className="model-behavior-cmd">/dose</code>
            {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
          </span>
          {badgeText && <span className={`chip xs ${badgeClass}`}>{badgeText}</span>}
          <Icon name="chevron-r" extra="sm" />
        </button>
      </h3>
      {!preview && (
        <button type="button" className="btn small outline" disabled={!available || busy} onClick={() => setRefresh(n => n + 1)}>
          <Icon name="refresh" extra="sm" />{zh ? "重读剂量" : "Reload doses"}
        </button>
      )}
    </header>
    {open && <div className="model-behavior-body">
      <p className="sec-desc">{zh ? "会话只保留一份配方。切换到其他模型会暂停剂量，切回或恢复会话时继续生效。" : "The session stores one recipe. Doses pause on other models and resume when you return or reopen the session."}</p>
      {!available ? (
        <div className="model-behavior-empty">
          <Icon name="plug" extra="sm" />
          <p className="small muted">{zh ? "请连接支持神经元剂量的 Runtime。" : "Connect a Runtime with neuron dose controls."}</p>
        </div>
      ) : state && <>
        <div className="model-dose-status" data-tone={doseTone} role="status">
          <i className="model-dose-dot" aria-hidden="true" />
          {state.selector && <code className="model-dose-selector">{state.selector}</code>}
          <span className="model-dose-text">{modelDoseStatus(state, zh)}</span>
          <button type="button" className="btn small outline" disabled={!writable || busy || !state.saved} onClick={() => void save(null)}>
            {zh ? "关闭剂量" : "Turn doses off"}
          </button>
        </div>
        {!writable && <p className="small muted">{zh ? "当前连接仅能查看剂量。" : "Doses are read-only on this connection."}</p>}
        {state.supportsDoses && <form className="model-dose-editor" onSubmit={event => { event.preventDefault(); if (recipe.trim()) void save(recipe.trim()); }}>
          {presets.length > 0 && <div className="model-dose-presets">
            <span className="model-dose-presets-label">{zh ? "点击预设加入配方" : "Add a preset to the recipe"}</span>
            {presets.map(([name, value]) => {
              const active = recipeTokens.has(name);
              return (
                <button
                  type="button"
                  className="btn small outline model-dose-preset-btn"
                  key={name}
                  disabled={busy || !writable}
                  data-tip={value}
                  data-active={active || undefined}
                  onClick={() => setRecipe(current => [current.trim(), name].filter(Boolean).join(" "))}
                >
                  <Icon name={active ? "check" : "plus"} extra="xs" />
                  <code>{name}</code>
                </button>
              );
            })}
          </div>}
          <div className="model-dose-field">
            <label htmlFor={recipeId}>{zh ? "剂量配方" : "Dose recipe"}</label>
            <div className="model-dose-input-row">
              <input
                id={recipeId}
                className="input mono"
                value={recipe}
                disabled={!writable || busy}
                placeholder={example}
                onChange={event => setRecipe(event.target.value)}
              />
              {recipe.length > 0 && (
                <button
                  type="button"
                  className="icon-btn small"
                  disabled={busy}
                  data-tip={zh ? "清空配方" : "Clear recipe"}
                  aria-label={zh ? "清空配方" : "Clear recipe"}
                  onClick={() => setRecipe("")}
                >
                  <Icon name="x" extra="xs" />
                </button>
              )}
            </div>
          </div>
          <div className="model-native-toolbar">
            <div className="small muted">{zh ? "用空格或逗号混合预设和显式剂量。*0.5 减半，*-1 反向。" : "Mix presets and explicit doses with spaces or commas. *0.5 halves a preset; *-1 reverses it."}</div>
            <button className="btn small primary" disabled={!writable || busy || !recipe.trim()}><Icon name="check" extra="sm" />{zh ? "应用剂量" : "Apply doses"}</button>
          </div>
        </form>}
      </>}
      {error !== undefined && <p className="model-native-key-error" role="alert">{hostErrorMessage(error, zh ? "无法更新剂量" : "Could not update doses")}</p>}
    </div>}
  </section>;
}

function stateLabel(state: ModelInstructionEntry["state"], zh: boolean): string {
  return {
    matched: zh ? "匹配" : "Matches", unmatched: zh ? "未匹配" : "No match", shadowed: zh ? "被项目覆盖" : "Shadowed",
    inactive: zh ? "未启用" : "Inactive", invalid: zh ? "格式错误" : "Invalid",
  }[state];
}

function stateChipClass(state: ModelInstructionEntry["state"]): string {
  if (state === "matched") return "green";
  if (state === "invalid") return "red";
  if (state === "shadowed") return "amber";
  return "gray";
}

function sameFile(a: ModelInstructionKey | undefined, b: ModelInstructionKey) {
  return a?.scope === b.scope && a.name === b.name;
}

type Draft = ModelInstructionKey & { content: string; version: string | null };

function ModelInstructionsPane({ context, visible, models, onDirty }: BehaviorProps) {
  const { preview, marks } = usePreviewMode();
  const zh = useI18n().resolvedLanguage === "zh";
  const ids = useId();
  const [list, setList] = useState<ModelInstructionList | undefined>(preview ? PREVIEW_INSTRUCTIONS : undefined);
  const [selector, setSelector] = useState("");
  const [draft, setDraft] = useState<Draft>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>();
  const [refresh, setRefresh] = useState(0);
  const localFiles = useRef<ModelInstructionFile[]>([]);
  const discard = useDiscardConfirm();
  const available = preview || (modelServiceAvailable(context, "models.instructions.list") && modelServiceAvailable(context, "models.instructions.read"));
  const writable = preview || modelServiceAvailable(context, "models.instructions.write");
  const dirty = !!draft && (draft.version === null || text !== draft.content);
  const epoch = useRef(0);
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  useEffect(() => {
    if (!visible || !available || preview) return;
    const token = ++epoch.current;
    setBusy(true); setError(undefined);
    void context.client!.query("models.instructions.list", { sessionId: context.sessionId!, ...(selector && { selector }) })
      .then(next => { if (token === epoch.current) setList(next); })
      .catch(cause => { if (token === epoch.current) setError(cause); })
      .finally(() => { if (token === epoch.current) setBusy(false); });
    return () => { epoch.current++; };
  }, [available, context.client, context.sessionId, preview, visible, selector, refresh]);

  function edit(file?: Draft) {
    setDraft(file); setText(file?.content ?? ""); setSaved(false); setError(undefined);
  }
  async function open({ scope, name }: ModelInstructionKey) {
    const token = ++epoch.current;
    setBusy(true); setError(undefined);
    try {
      const next = preview ? [...localFiles.current, ...previewInstructionFiles(zh)].find(row => sameFile(row, { scope, name }))
        : await context.client!.query("models.instructions.read", { sessionId: context.sessionId!, scope, name });
      if (token === epoch.current) edit(next);
    } catch (cause) { if (token === epoch.current) setError(cause); }
    finally { if (token === epoch.current) setBusy(false); }
  }
  async function save() {
    if (!draft || !dirty || !writable || busy || !list) return;
    const token = ++epoch.current;
    setBusy(true); setError(undefined);
    const { scope, name, version } = draft;
    try {
      let next: ModelInstructionFile;
      if (preview) {
        next = { scope, name, content: text, version: "preview-edit" };
        localFiles.current = [next, ...localFiles.current.filter(row => !sameFile(row, next))];
        if (!list.files.some(row => sameFile(row, next))) setList({ ...list, files: [...list.files, { scope, name, state: "inactive" }] });
      } else {
        const handle = await context.client!.command("models.instructions.write", { sessionId: context.sessionId!, scope, name, version, content: text });
        const result = await waitReceipt<ModelInstructionSaved>(context.client!, handle.requestId);
        next = { scope, name, content: text, version: result.version };
      }
      if (token === epoch.current) { edit(next); setSaved(true); setRefresh(n => n + 1); }
    } catch (cause) { if (token === epoch.current) setError(cause); }
    finally { if (token === epoch.current) setBusy(false); }
  }
  if (!visible) return null;
  const scopeLabel = (scope: string) => scope === "user" ? zh ? "用户" : "User" : zh ? "项目" : "Project";
  const diagnostic = draft && list?.files.find(row => sameFile(row, draft))?.diagnostic;
  const matchedCount = list ? list.files.filter(row => row.state === "matched").length : 0;

  return <section className="model-system-templates model-instructions-pane mp-sec" aria-busy={busy}>
    <header className="model-native-toolbar">
      <div>
        <h3 className="model-behavior-heading">
          <Icon name="file-code" extra="sm" />
          <span>{zh ? "模型指令" : "Model instructions"}</span>
          {preview && marks ? <span className="chip gray xs">{zh ? "演示" : "Demo"}</span> : null}
          {list && <span className={`chip xs ${matchedCount > 0 ? "green" : "gray"}`}>{zh ? `${matchedCount}/${list.files.length} 匹配` : `${matchedCount}/${list.files.length} matched`}</span>}
        </h3>
        <p className="sec-desc">{zh ? "匹配的 Markdown 正文会插入系统提示，不替换模板。" : "Matching Markdown is inserted into the prompt without replacing the base template."}</p>
        <details className="model-template-rules">
          <summary>{zh ? "加载顺序与 Frontmatter 规则" : "Precedence & frontmatter rules"}</summary>
          <p>{zh ? "项目同名文件覆盖用户同名文件；其余先用户后项目、按文件名顺序加载。文件头支持 models（匹配规则）、exclude（排除模型）和 at（插入位置，默认 append）。" : "Project files override same-named user files; otherwise user files load first, then project files alphabetically. Frontmatter supports models (globs), exclude, and at (default: append)."}</p>
        </details>
      </div>
      <div className="model-behavior-actions">
        {!preview && <button type="button" className="btn small outline" disabled={!available || busy || dirty} onClick={() => { edit(); setRefresh(n => n + 1); }}><Icon name="refresh" extra="sm" />{zh ? "重读指令" : "Reload instructions"}</button>}
        <button type="button" className="btn small outline" disabled={!available || !list || !writable || busy} onClick={() => discard.guard(dirty, () => edit({
          scope: "project", name: "", version: null, content: `---\nmodels: ${JSON.stringify(list?.selector ?? "**")}\nat: append\n---\n`,
        }))}><Icon name="plus" extra="sm" />{zh ? "新建指令" : "New instruction"}</button>
      </div>
    </header>
    {!available ? (
      <div className="model-behavior-empty">
        <Icon name="plug" extra="sm" />
        <p className="small muted">{zh ? "请连接支持模型指令的 Runtime。" : "Connect a Runtime with model instruction support."}</p>
      </div>
    ) : list && <>
      {!writable && <p className="small muted">{zh ? "当前连接仅能查看指令。" : "Instructions are read-only on this connection."}</p>}
      <div className="model-template-preview-choice"><label htmlFor={`${ids}-check`}>{zh ? "检查匹配" : "Check matches"}
        <AppSelect id={`${ids}-check`} className="select" value={selector} disabled={busy || !models.length} onChange={event => setSelector(event.target.value)}>
          <option value="">{zh ? "会话模型" : "Session model"}{!selector && list.selector ? ` · ${list.selector}` : ""}</option>
          {models.filter(row => !row.kind || row.kind === "chat").map(row => <option key={row.selector} value={row.selector}>{row.selector}</option>)}
        </AppSelect>
      </label></div>
      <div className={`model-template-layout${draft ? " is-editing" : ""}`}>
        <div className="model-template-list" aria-label={zh ? "模型指令文件" : "Model instruction files"} role="group">
          {(["user", "project"] as const).map(scope => {
            const scopedFiles = list.files.filter(row => row.scope === scope);
            return (
              <div key={scope} className="model-instruction-group">
                <div className="model-instruction-group-head">
                  <Icon name="folder" extra="xs" />
                  <strong>{scopeLabel(scope)}</strong>
                  <span className="model-instruction-group-count">{scopedFiles.length}</span>
                  <code data-tip={list.directories[scope]}>{list.directories[scope]}</code>
                </div>
                {scopedFiles.map(row => (
                  <button
                    type="button"
                    key={row.name}
                    aria-pressed={sameFile(draft, row)}
                    className={`model-template-binding${sameFile(draft, row) ? " active" : ""}`}
                    disabled={busy}
                    onClick={() => discard.guard(dirty, () => void open(row))}
                  >
                    <b className="mono">{row.name}</b>
                    <small className={`chip xs ${stateChipClass(row.state)}`}>{stateLabel(row.state, zh)}</small>
                    {row.at && <span className="mono model-instruction-at">at: {row.at}</span>}
                  </button>
                ))}
                {!scopedFiles.length && (
                  <p className="model-instruction-empty">{zh ? "此目录还没有 Markdown 指令文件。" : "No Markdown instruction files in this directory yet."}</p>
                )}
              </div>
            );
          })}
        </div>
        {draft && <div className="model-template-edit">
          {draft.version === null ? (
            <div className="model-instruction-new-fields">
              <label htmlFor={`${ids}-scope`}>
                {zh ? "保存位置" : "Save to"}
                <AppSelect id={`${ids}-scope`} className="select" value={draft.scope} disabled={busy} onChange={e => setDraft({ ...draft, scope: e.target.value as Draft["scope"] })}>
                  <option value="project">{scopeLabel("project")}</option>
                  <option value="user">{scopeLabel("user")}</option>
                </AppSelect>
              </label>
              <label htmlFor={`${ids}-filename`}>
                {zh ? "文件名" : "Filename"}
                <input id={`${ids}-filename`} className="input mono" placeholder="style.md" value={draft.name} disabled={busy} onChange={e => setDraft({ ...draft, name: e.target.value })} />
              </label>
            </div>
          ) : (
            <div className="model-instruction-edit-head">
              <span className="chip gray xs">{scopeLabel(draft.scope)}</span>
              <strong className="mono">{draft.name}</strong>
              {dirty && <span className="chip amber xs">{zh ? "未保存" : "Unsaved"}</span>}
            </div>
          )}
          <p className="small muted">{zh ? "文件头用 models 指定匹配规则，exclude 排除模型，at 指定插入位置（默认 append）。" : "Frontmatter: models selects globs, exclude skips models, and at sets the insertion point (default: append)."}</p>
          {diagnostic && <p role="alert" className="model-native-key-error">{diagnostic}</p>}
          <CapabilityEditor key={`${draft.scope}:${draft.version === null ? "new" : draft.name}`} label={zh ? "模型指令文件内容" : "Model instruction file content"} language="markdown" value={text}
            onChange={value => { setText(value); setSaved(false); }} readOnly={busy || !writable} onSubmit={() => void save()} />
          <div className="model-native-toolbar">
            <button type="button" className="btn small primary" disabled={!dirty || busy || !writable || !draft.name || !text} onClick={() => void save()}><Icon name="check" extra="sm" />{zh ? "保存指令" : "Save instruction"}</button>
            <button type="button" className="btn small outline" disabled={busy} onClick={() => discard.guard(dirty, () => edit())}>{zh ? "关闭编辑" : "Close editor"}</button>
            {saved && <span className="model-native-key-saved" role="status">{zh ? "已保存" : "Saved"}</span>}
          </div>
        </div>}
      </div>
    </>}
    {error !== undefined && <p className="model-native-key-error" role="alert">{hostErrorMessage(error, zh ? "模型指令操作失败" : "Could not update model instructions")}</p>}
    {discard.dialog}
  </section>;
}
