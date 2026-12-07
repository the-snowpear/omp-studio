import { useEffect, useState } from "react";
import { PROVIDER_ENGINE_TYPES, type StudioClient } from "@omp-studio/client-contract";
import type { ProviderEngineDetection } from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { Icon, isIconName } from "../../icons";
import { useI18n } from "../../i18n";
import { ProviderIcon, ProviderIconView, type ProviderIconVariant } from "../providerIcon/ProviderIcon";

export function RuntimeProviderIcon({ id, icon, client, preview, variant = "tile" }: {
  id: string;
  icon?: string | undefined;
  variant?: ProviderIconVariant;
  client: StudioClient;
  preview: boolean;
}) {
  const value = icon?.trim() ?? "";
  const [image, setImage] = useState<{ value: string; src: string }>();
  useEffect(() => {
    if (preview || !/\.(?:png|jpe?g|gif|webp)$/i.test(value)) return;
    let active = true;
    // Typing a path should only read a settled draft, never block the editor.
    const timer = window.setTimeout(() => {
      void client.query("models.provider.iconPreview", { value }).then(({ image: src }) => {
        if (active) setImage(src ? { value, src } : undefined);
      }).catch(() => { if (active) setImage(undefined); });
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [client, preview, value]);
  if (!preview && image?.value === value) {
    return <ProviderIconView icon={{ kind: "image", src: image.src }} variant={variant} />;
  }
  const brand = /^provider:([a-z0-9][\w.-]*)$/i.exec(value)?.[1];
  if (isIconName(value)) {
    return <span className="pv-brand"><Icon name={value} extra="lg" /></span>;
  }
  return <ProviderIcon id={brand ?? id} variant={variant} pref={null} />;
}

export function ProviderEngineStatus({ engine }: { engine?: ProviderEngineDetection | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (!engine) return <>{zh ? "引擎来源未识别" : "Engine source unavailable"}</>;
  const sources: Record<ProviderEngineDetection["source"], string> = {
    explicit: zh ? "显式配置" : "Explicit configuration",
    discovery: zh ? "根据模型发现协议推断" : "Inferred from discovery protocol",
    name: zh ? "根据供应商名称推断" : "Inferred from provider name",
    "probe-cache": zh ? "GET 自动探测缓存" : "Cached GET auto-probe",
  };
  return <><code>{engine.type}</code> · {sources[engine.source]}</>;
}

export function ProviderEngineFields({ client, preview, id, type, icon, engine, onType, onIcon }: {
  client: StudioClient;
  preview: boolean;
  id: string;
  type: string;
  icon: string;
  engine?: ProviderEngineDetection | undefined;
  onType: (value: string) => void;
  onIcon: (value: string) => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const types: readonly string[] = PROVIDER_ENGINE_TYPES;
  return (
    <>
      <div className="field mp-proto-field">
        <label htmlFor="f-engine">{zh ? "服务引擎／网关" : "Serving engine / gateway"}</label>
        <AppSelect id="f-engine" className="select" value={type} onChange={event => onType(event.target.value)}>
          <option value="">{zh ? "自动识别" : "Detect automatically"}</option>
          {type && !types.includes(type) ? <option value={type}>{type}</option> : null}
          {types.map(value => <option key={value} value={value}>{value}</option>)}
        </AppSelect>
        <span className="desc"><ProviderEngineStatus engine={type ? { type, source: "explicit" } : engine} /></span>
        <span className="desc">{zh
          ? "引擎探测通过免费的只读 GET 请求获取端点元数据。Thinking 协议探测会发起小型推理请求，时限为 45 秒。"
          : "Engine auto-probing reads endpoint metadata with free GET requests. A thinking dialect probe makes a small inference request with a 45-second budget."}</span>
      </div>
      <div className="field mp-proto-field">
        <label htmlFor="f-provider-icon">{zh ? "Runtime 供应商图标" : "Runtime provider icon"}</label>
        <div className="pv-icon-input">
          <RuntimeProviderIcon id={id} icon={icon} client={client} preview={preview} />
          <input id="f-provider-icon" className="input mono" value={icon} placeholder="cpu · provider:openai · provider-icons/acme.png"
            onChange={event => onIcon(event.target.value)} />
        </div>
        <span className="desc">{zh
          ? "写入 providerIcons，本机自定义图标优先。可预览图标名称和配置目录内的 PNG、JPEG、GIF 或 WebP 文件。"
          : "Saved under providerIcons. Local custom icons take priority. Preview icon names and PNG, JPEG, GIF or WebP files in the configuration directory."}</span>
      </div>
    </>
  );
}
