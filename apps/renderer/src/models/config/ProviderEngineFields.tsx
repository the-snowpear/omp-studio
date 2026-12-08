import { useEffect, useState } from "react";
import { PROVIDER_ENGINE_TYPES, type StudioClient } from "@omp-studio/client-contract";
import type { ProviderEngineDetection } from "@omp-studio/studio-protocol";
import { AppSelect } from "../../AppSelect";
import { Icon, isIconName } from "../../icons";
import { useI18n } from "../../i18n";
import { ProviderIcon, ProviderIconView, type ProviderIconVariant } from "../providerIcon/ProviderIcon";

const IMAGE_ICON = /\.(?:png|jpe?g|gif|webp)$/i;
const BRAND_ICON = /^provider:([a-z0-9][\w.-]*)$/i;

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
    if (preview || !IMAGE_ICON.test(value)) return;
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
  const brand = BRAND_ICON.exec(value)?.[1];
  if (isIconName(value)) {
    // A UI glyph follows the theme; only brand logos sit on the neutral logo plate.
    return <span className={`pv-glyph is-${variant}`} aria-hidden="true"><Icon name={value} extra="lg" /></span>;
  }
  return <ProviderIcon id={brand ?? id} variant={variant} pref={null} />;
}

export function ProviderEngineStatus({ engine }: { engine?: ProviderEngineDetection | undefined }) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  if (!engine) return <span className="pv-engine-chip" data-source="none"><Icon name="server" extra="xs" />{zh ? "引擎来源未识别" : "Engine source unavailable"}</span>;
  const sources: Record<ProviderEngineDetection["source"], string> = {
    explicit: zh ? "显式配置" : "Explicit configuration",
    discovery: zh ? "根据模型发现协议推断" : "Inferred from discovery protocol",
    name: zh ? "根据供应商名称推断" : "Inferred from provider name",
    "probe-cache": zh ? "GET 自动探测缓存" : "Cached GET auto-probe",
  };
  // The engine name and its source stay in one element: the source reads as a qualifier of the name.
  return <span className="pv-engine-chip" data-source={engine.source}><Icon name="server" extra="xs" /><code>{engine.type}</code>{sources[engine.source]}</span>;
}

type IconKind = "default" | "image" | "brand" | "glyph" | "unknown";

function iconKind(value: string): IconKind {
  const trimmed = value.trim();
  if (!trimmed) return "default";
  if (IMAGE_ICON.test(trimmed)) return "image";
  if (BRAND_ICON.test(trimmed)) return "brand";
  return isIconName(trimmed) ? "glyph" : "unknown";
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
  const kind = iconKind(icon);
  const kindLabels: Record<IconKind, string> = {
    default: zh ? "未设置 · 使用供应商默认图标" : "Not set · provider default",
    image: zh ? "配置目录内的图片" : "Image in the configuration directory",
    brand: zh ? "供应商品牌标" : "Provider brand mark",
    glyph: zh ? "内置图标" : "Built-in icon",
    unknown: zh ? "无法预览 · 显示默认图标" : "No preview · default icon shown",
  };
  return (
    <div className="pv-runtime-fields">
      <div className="field pv-engine-field">
        <label htmlFor="f-engine">{zh ? "服务引擎／网关" : "Serving engine / gateway"}</label>
        <AppSelect id="f-engine" className="select" value={type} onChange={event => onType(event.target.value)}>
          <option value="">{zh ? "自动识别" : "Detect automatically"}</option>
          {type && !types.includes(type) ? <option value={type}>{type}</option> : null}
          {types.map(value => <option key={value} value={value}>{value}</option>)}
        </AppSelect>
        <div className="pv-engine-meta"><ProviderEngineStatus engine={type ? { type, source: "explicit" } : engine} /></div>
        <p className="pv-field-note"><Icon name="info" extra="xs" /><span>{zh
          ? "引擎探测通过免费的只读 GET 请求获取端点元数据。Thinking 协议探测会发起小型推理请求，时限为 45 秒。"
          : "Engine auto-probing reads endpoint metadata with free GET requests. A thinking dialect probe makes a small inference request with a 45-second budget."}</span></p>
      </div>
      <div className="field pv-icon-field">
        <label htmlFor="f-provider-icon">{zh ? "Runtime 供应商图标" : "Runtime provider icon"}</label>
        <div className="pv-icon-input">
          <span className="pv-icon-preview"><RuntimeProviderIcon id={id} icon={icon} client={client} preview={preview} variant="hero" /></span>
          <div className="pv-icon-entry">
            <input id="f-provider-icon" className="input mono" value={icon} placeholder="cpu · provider:openai · provider-icons/acme.png"
              spellCheck={false} aria-describedby="f-provider-icon-kind" onChange={event => onIcon(event.target.value)} />
            <span key={kind} id="f-provider-icon-kind" className="pv-icon-kind" data-kind={kind}>
              <Icon name={kind === "unknown" ? "alert-c" : kind === "default" ? "info" : "check"} extra="xs" />{kindLabels[kind]}
            </span>
          </div>
        </div>
        <dl className="pv-icon-syntax">
          <div><dt><code>cpu</code></dt><dd>{zh ? "内置图标名称" : "Built-in icon name"}</dd></div>
          <div><dt><code>provider:openai</code></dt><dd>{zh ? "供应商品牌标" : "Provider brand mark"}</dd></div>
          <div><dt><code>provider-icons/acme.png</code></dt><dd>{zh ? "配置目录内的 PNG、JPEG、GIF 或 WebP" : "PNG, JPEG, GIF or WebP in the configuration directory"}</dd></div>
        </dl>
        <p className="pv-field-note"><Icon name="info" extra="xs" /><span>{zh
          ? "写入 providerIcons，本机自定义图标优先。"
          : "Saved under providerIcons. Local custom icons take priority."}</span></p>
      </div>
    </div>
  );
}
