import { MODEL_SPEECH_FORMATS, MODEL_THINKING_FORMATS } from "@omp-studio/client-contract";
import { AppSelect } from "../../AppSelect";
import { useI18n } from "../../i18n";
import { ModelCompatControl } from "./ProviderControls";
import { parseExtraBody } from "./drafts";
import type { SharedModelForm } from "./types";
import "./modelRequestFields.css";

export function ModelRequestFields({ draft, onChange, extraBodySupported }: {
  extraBodySupported?: boolean;
  draft: SharedModelForm;
  onChange: (patch: Partial<SharedModelForm>) => void;
}) {
  const { resolvedLanguage, t } = useI18n();
  const zh = resolvedLanguage === "zh";
  const invalidBody = parseExtraBody(draft.extraBodyText) === null;
  const formats = [...new Set([...MODEL_THINKING_FORMATS, draft.thinkingFormat])].filter(Boolean);
  return <>
    <ModelCompatControl label={zh ? "支持禁用工具选择" : "Supports tool choice none"} value={draft.supportsNoneToolChoice} onChange={supportsNoneToolChoice => onChange({ supportsNoneToolChoice })} />
    <ModelCompatControl label={zh ? "用 developer 消息发送系统指令" : "Send instructions as developer messages"}
      value={draft.uncachedInstructions} onChange={uncachedInstructions => onChange({ uncachedInstructions })} />
    <ModelCompatControl label={zh ? "支持提示缓存断点" : "Supports prompt cache breakpoints"} value={draft.supportsPromptCacheBreakpoints} onChange={supportsPromptCacheBreakpoints => onChange({ supportsPromptCacheBreakpoints })} />
    <ModelCompatControl label={zh ? "转义 DeepSeek 特殊标记" : "Neutralize DeepSeek special tokens"} value={draft.neutralizeDeepseekSpecialTokens} onChange={neutralizeDeepseekSpecialTokens => onChange({ neutralizeDeepseekSpecialTokens })} />
    <label className="field">{zh ? "思考请求格式" : "Thinking request format"}
      <AppSelect value={draft.thinkingFormat} onChange={event => onChange({ thinkingFormat: event.target.value })}
        aria-label={zh ? "思考请求格式" : "Thinking request format"}>
        <option value="">{t("common.inherit")}</option>
        {formats.map(value => <option key={value} value={value}>{value}</option>)}
      </AppSelect>
    </label>
    <label className="field">{zh ? "提示缓存会话请求头" : "Prompt cache session header"}
      <input className="input mono" placeholder={t("common.inherit")} value={draft.promptCacheSessionHeader} onChange={event => onChange({ promptCacheSessionHeader: event.target.value })} />
    </label>
    <label className="field">{zh ? "会话请求头" : "Session header"}
      <input className="input mono" placeholder={t("common.inherit")} value={draft.sessionHeader} onChange={event => onChange({ sessionHeader: event.target.value })} />
    </label>
    <label className="field">{zh ? "语音模型默认音色" : "Default speech voice"}
      <input className="input mono" placeholder={t("common.inherit")} value={draft.voice} onChange={event => onChange({ voice: event.target.value })} />
    </label>
    <label className="field model-extra-body">
      <span>{zh ? "附加请求字段" : "Extra request fields"} · <code>compat.extraBody</code></span>
      <textarea className="input mono" rows={4} spellCheck={false} aria-label="compat.extraBody" aria-invalid={invalidBody}
        placeholder={'{ "quality": "high" }'} value={draft.extraBodyText} onChange={event => onChange({ extraBodyText: event.target.value })} />
      {invalidBody ? <span role="alert">{zh ? "请输入有效的 JSON 对象，不能是数组、标量或 null。" : "Enter a valid JSON object. Arrays, scalars and null are invalid."}</span>
        : <span className="muted tiny">{extraBodySupported ? (zh ? "此模型支持附加请求字段。" : "This model supports extra request fields. ") : ""}
          {zh ? "留空移除覆盖，沿用默认请求。" : "Leave blank to remove the override and inherit defaults."}</span>}
    </label>
    <fieldset className="field model-speech-formats">
      <legend>{zh ? "支持的语音格式" : "Supported speech formats"}</legend>
      <div className="model-speech-format-options">
        {[...new Set([...MODEL_SPEECH_FORMATS, ...draft.speechFormats])].map(format => <button key={format} type="button"
          className={`btn small${draft.speechFormats.includes(format) ? " primary" : " outline"}`}
          aria-pressed={draft.speechFormats.includes(format)} onClick={() => onChange({ speechFormats: draft.speechFormats.includes(format)
            ? draft.speechFormats.filter(value => value !== format) : [...draft.speechFormats, format] })}>{format}</button>)}
      </div>
      <span className="muted tiny">{zh ? "留空沿用模型默认值" : "Leave empty to inherit model defaults"}</span>
    </fieldset>
  </>;
}
