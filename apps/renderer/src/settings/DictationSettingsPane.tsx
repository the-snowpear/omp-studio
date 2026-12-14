import { useCallback, useEffect, useState, type CSSProperties } from "react";
import type { DictationConfiguration } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import type { FeatureSettingsProps } from "./useFeatureSettings";
import { FeatureSettingsPane, type ExternalFeatureRows } from "./FeatureSettingsPane";
import { SettingRow } from "./SettingRow";
import { useAppSettings } from "./appSettings";
import { MicrophoneSetup } from "../media/MicrophoneSetup";
import { dictationModeLabel } from "../composer/DictationDetails";
import { dictationCommand } from "../composer/dictationClient";
import { isValidDictationShortcut } from "../composer/dictationKeyboard";
import { getPreviewDictationConfiguration } from "../preview/dictationPreview";
import { DictationDemo } from "../preview/DictationDemo";
import { hostErrorMessage } from "../hostError";
import { Icon } from "../icons";
import { InlineApplyInput, RowNote } from "./registry/rowParts";
import "../composer/dictation.css";

export function DictationSettingsPane(props: FeatureSettingsProps & { onModels?(): void; external?: ExternalFeatureRows | undefined }) {
  const { resolvedLanguage } = useI18n(), zh = resolvedLanguage === "zh", { preview, marks } = usePreviewMode();
  const t = (cn: string, en: string) => zh ? cn : en;
  const { settings, update } = useAppSettings();
  const [revision, setRevision] = useState(0);
  const saved = useCallback(() => setRevision(value => value + 1), []);
  const supports = props.context?.capabilities?.capabilities.some(row => row.id === "dictation.inspect" && row.grade !== "unavailable") === true;
  const [configuration, setConfiguration] = useState<DictationConfiguration>();
  const savedShortcut = preview ? "" : settings.dictationToggleShortcut;
  const [shortcut, setShortcut] = useState(savedShortcut);
  const [error, setError] = useState("");
  useEffect(() => { setShortcut(preview ? "" : settings.dictationToggleShortcut); }, [settings.dictationToggleShortcut, preview]);
  useEffect(() => {
    let current = true;
    setError("");
    if (preview) setConfiguration(getPreviewDictationConfiguration(zh));
    else if (props.visible && props.client && props.context?.sessionId && supports) {
      void dictationCommand(props.client, "dictation.inspect", { sessionId: props.context.sessionId }).then(value => { if (current) setConfiguration(value); }).catch(cause => { if (current) setError(hostErrorMessage(cause, t("无法读取有效听写配置", "Could not inspect dictation settings"))); });
    } else setConfiguration(undefined);
    return () => { current = false; };
  }, [preview, props.visible, props.client, props.context?.sessionId, supports, revision, zh]);
  const validShortcut = isValidDictationShortcut(shortcut);
  return <section className="dictation-settings" aria-label={t("语音输入设置", "Voice input settings")}>
    <FeatureSettingsPane {...props} group="dictation" onSaved={saved} />
    <div className="dictation-settings-extras">
      {configuration ? <DictationModelCard configuration={configuration} zh={zh} onModels={props.onModels} />
        : props.onModels ? <div className="dictation-model-empty">
          <span className="dictation-tile" aria-hidden="true"><Icon name="transcribe" /></span>
          <div><strong>{t("转写模型", "Transcription model")}</strong><p>{t("连接支持听写检查的 Runtime 后显示当前生效的转写模型。", "The effective transcription model appears once a Runtime that can inspect dictation is connected.")}</p></div>
          <button type="button" className="btn small outline" onClick={props.onModels}>{t("配置 Dictation 模型角色", "Configure the Dictation model role")}</button>
        </div> : null}
      <div className="rs-list">
        <SettingRow className="rs-row" label={t("切换录音快捷键", "Toggle recording shortcut")} desc={t("按住说话与切换录音沿用原生按键配置，这里可添加 Alt+H 等快捷键。仅在主输入框与 BTW 聚焦时生效。", "Native hold and toggle bindings are respected. Add a shortcut such as Alt+H here; it applies only in the focused composer or BTW.")}
          notes={!validShortcut ? <RowNote tone="danger" icon="alert-c" role="alert">{t("请输入有效组合键，避免占用系统编辑快捷键；留空可取消绑定。", "Choose a valid combination without taking a standard editing shortcut. Leave empty to unassign.")}</RowNote> : null}>
          <div className="dictation-shortcut">
            <InlineApplyInput label={t("听写切换快捷键", "Dictation toggle shortcut")} value={shortcut} placeholder="Alt+H" onChange={setShortcut} invalid={!validShortcut}
              dirty={shortcut !== savedShortcut} canApply={validShortcut} onRevert={() => setShortcut(savedShortcut)}
              onApply={() => { if (!preview) update({ dictationToggleShortcut: shortcut.trim() }); }} applyLabel={t("应用", "Apply")} />
          </div>
        </SettingRow>
      </div>
      <div className="dictation-mic-card">
        <header>
          <span className="dictation-tile" data-tone="green" aria-hidden="true"><Icon name="mic" /></span>
          <div><strong>{t("麦克风", "Microphone")}</strong><p>{t("选择听写使用的输入设备，并用电平表确认声音能被听到。", "Pick the input device dictation uses and check the level meter hears you.")}</p></div>
        </header>
        <MicrophoneSetup visible={props.visible} demo={preview} />
      </div>
      {error ? <p className="dictation-warning" role="alert">{error}</p> : null}
      <p className="dictation-privacy"><Icon name="shield" /><span>{t("每次最长 10 分钟，仅保留一份内存恢复录音。切换会话或隐藏窗口立即停麦；退出应用、成功插入或主动丢弃后清除。不会自动重试或把本地录音切换到云端。", "Each recording is limited to 10 minutes, with one in-memory recovery slot. Switching conversations or hiding stops the microphone. App exit, successful insertion or discard clears it. Retries and cloud fallback are never automatic.")}</span></p>
      {preview && marks ? <DictationDemo /> : null}
    </div>
  </section>;
}

function Keys({ keys, zh }: { keys: readonly string[] | undefined; zh: boolean }) {
  if (!keys?.length) return <span className="dictation-fact-none">{zh ? "未绑定" : "Unassigned"}</span>;
  return <span className="dictation-keys">{keys.map((key, index) => <span key={`${key}-${index}`}>{index ? <i>/</i> : null}<kbd>{key}</kbd></span>)}</span>;
}

/**
 * The effective transcription model as a card: what runs, in which language,
 * how it transcribes and how it is triggered, then anything that blocks it.
 * Copy follows composer/DictationDetails, which the composer popover keeps.
 */
function DictationModelCard({ configuration: c, zh, onModels }: { configuration: DictationConfiguration; zh: boolean; onModels?: (() => void) | undefined }) {
  const t = (cn: string, en: string) => zh ? cn : en;
  const [open, setOpen] = useState(false);
  const models = c.localModels ?? [];
  const blocked = c.blockedReason === "provider-restricted" || c.credentials === "missing" || c.languageSupport === "unsupported";
  const support = { supported: [t("支持当前语言", "Supports selected language"), "green"], unsupported: [t("不支持当前语言", "Selected language unsupported"), "red"], unknown: [t("语言支持待确认", "Language support unverified"), "amber"] } as const;
  return <div className="dictation-model-card" data-blocked={blocked || undefined}>
    <header className="dictation-model-head">
      <span className="dictation-tile" data-tone={c.cloud ? "blue" : "accent"} aria-hidden="true"><Icon name="transcribe" /></span>
      <div className="dictation-model-title">
        <span className="dictation-eyebrow">{t("当前转写模型", "Transcription model")}</span>
        <span className="dictation-model-name"><code className="dictation-model">{c.model || t("未选择模型", "No model selected")}</code>
          <span className={`chip xs ${c.cloud ? "blue" : "purple"}`}>{c.cloud ? t("云端", "Cloud") : t("本机", "Local")}</span></span>
      </div>
      {onModels ? <button type="button" className="btn small outline" onClick={onModels}><Icon name="sliders" />{t("配置 Dictation 模型角色", "Configure the Dictation model role")}</button> : null}
    </header>
    <dl className="dictation-facts">
      <div><dt>{t("语言", "Language")}</dt><dd>{c.language || t("自动检测语言", "Detect language")}</dd></div>
      <div><dt>{t("转写方式", "Transcription")}</dt><dd>{dictationModeLabel(c.mode, zh)}</dd></div>
      <div><dt>{t("按住说话", "Hold to talk")}</dt><dd><Keys keys={c.hotkeys?.pushToTalk ?? ["space"]} zh={zh} /></dd></div>
      <div><dt>{t("切换录音", "Toggle recording")}</dt><dd><Keys keys={c.hotkeys?.toggle} zh={zh} /></dd></div>
    </dl>
    <div className="dictation-model-notes">
      {c.transcriptionApi === "xai-stt" ? <RowNote tone="info" icon="info"><code>xAI /stt</code> · {t("返回逐词时间戳。服务不支持提示词、温度或分段时间戳。", "Returns word timestamps. The API does not accept prompts, temperature, or segment timestamps.")}</RowNote> : null}
      {c.languageSupport === "unsupported" ? <RowNote tone="danger" icon="alert-c">{t("当前模型不支持所选语言，请更换模型或语言。", "This model does not support the selected language. Choose another model or language.")}</RowNote>
        : c.languageSupport === "unknown" ? <RowNote tone="warn" icon="info">{t("该模型的语言覆盖尚未确认，请用短句测试后再长段听写。", "Language coverage is unverified. Test a short phrase before a longer recording.")}</RowNote> : null}
      {c.providerPolicy?.mode === "active-provider" ? <RowNote tone={c.blockedReason === "provider-restricted" ? "danger" : "neutral"} icon="shield">{c.providerPolicy.activeProvider
        ? <>{t("辅助请求只走当前会话的 Provider", "Auxiliary requests stay on this session's provider")} <code>{c.providerPolicy.activeProvider}</code></>
        : t("辅助请求只走当前会话的 Provider，但当前会话还没有确定 Provider。", "Auxiliary requests stay on this session's provider, which is not known yet.")}</RowNote> : null}
      {c.blockedReason === "provider-restricted" ? <RowNote tone="danger" icon="alert-c">{c.providerPolicy?.activeProvider
        ? t(`转写模型 ${c.model || "—"} 不属于 ${c.providerPolicy.activeProvider}，录音不会上传。请换用该 Provider 的 dictation 模型，或在「设置 › 模型 › 辅助模型请求」中放宽限制。`, `${c.model || "The dictation model"} is not on ${c.providerPolicy.activeProvider}, so no audio is uploaded. Pick a dictation model from that provider, or relax Settings › Models › Auxiliary model requests.`)
        : t("当前 Provider 政策不允许此转写模型，录音不会上传。", "The provider policy does not allow this dictation model; no audio is uploaded.")}</RowNote> : null}
      {c.credentials === "missing" ? <RowNote tone="danger" icon="key">{t("请先在模型配置中添加转写服务的凭证。", "Add transcription credentials in model settings first.")}</RowNote> : null}
      {c.downloadRequired ? <RowNote tone="info" icon="download">{t("首次使用需要下载本地模型", "First use downloads the local model")} {c.downloadSize ?? ""}</RowNote> : null}
      <RowNote icon={c.cloud ? "globe" : "lock"}>{c.cloud ? t("录音会发送到此转写服务，可能计费。已有凭证不代表网络与额度已验证。", "Audio is sent to this transcription service and may be billed. Stored credentials do not verify connectivity or quota.") : t("识别在本机进行；模型文件下载后可复用。", "Recognition runs locally; downloaded model files are reused.")}</RowNote>
    </div>
    {models.length ? <div className="dictation-catalog">
      <button type="button" className="dictation-catalog-toggle" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <Icon name="package" /><span>{t("本地转写模型", "Local transcription models")}</span><span className="rs-group-count">{models.length}</span>
        <Icon name="chevron-d" extra="rs-fold-chevron" />
      </button>
      <div className="rs-fold" data-open={open || undefined} inert={open ? undefined : true}>
        <div className="rs-fold-inner">
          <ul className="dictation-catalog-list">
            {models.map((model, index) => {
              const [label, tone] = support[model.languageSupport];
              const current = c.model === `local/${model.id}` || c.model === model.id;
              return <li key={model.id} data-current={current || undefined} style={{ "--i": Math.min(index, 8) } as CSSProperties}>
                <span className="dictation-catalog-name"><strong>{model.label}</strong> <code>{model.id}</code>{current ? <span className="chip xs purple">{t("使用中", "In use")}</span> : null}</span>
                <span className="dictation-catalog-meta">
                  <span>{dictationModeLabel(model.mode, zh)}</span>
                  <span className="dictation-catalog-size">{model.downloadSize}</span>
                  <span className="dictation-support" data-tone={tone}><i aria-hidden="true" />{label}</span>
                </span>
              </li>;
            })}
          </ul>
        </div>
      </div>
    </div> : null}
  </div>;
}
