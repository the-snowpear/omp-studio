import { useRef, useState, type CSSProperties, type DragEvent, type ReactNode } from "react";
import { Icon } from "../../icons";
import { useI18n } from "../../i18n";
import { ProviderIcon, providerSubject } from "./ProviderIcon";
import {
  MONOGRAM_TONES, cleanLetters, monogram, monogramTone, providerBrand, siteIconKey, siteIconUrl,
  type ProviderIconMode, type ProviderIconPref, type ProviderIconSubject,
} from "./providerIconModel";
import { useProviderIcons } from "./providerIconStore";

const UPLOAD_LIMIT = 2 * 1024 * 1024;
const SVG_LIMIT = 48 * 1024;
const RASTER_SIZE = 96;

function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

/** Vector files stay as they are; pictures are fitted into a 96px square PNG. */
export async function imageFileToIcon(file: File): Promise<string> {
  if (file.size > UPLOAD_LIMIT) throw new RangeError("too-large");
  if (file.type === "image/svg+xml" || /\.svg$/iu.test(file.name)) {
    if (file.size > SVG_LIMIT) throw new RangeError("too-large");
    return readDataUrl(new Blob([await file.arrayBuffer()], { type: "image/svg+xml" }));
  }
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, RASTER_SIZE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("no canvas");
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, width, height);
    return canvas.toDataURL("image/png");
  } finally {
    bitmap.close();
  }
}

/**
 * Icon settings for one provider. `value` / `onChange` let a new provider keep
 * its choice in the form until it is saved; existing providers write straight
 * to the local store.
 */
export function ProviderIconEditor({ subject, value: draft, storedId, onChange, fallback }: {
  subject: ProviderIconSubject;
  storedId?: string | undefined;
  value: ProviderIconPref | undefined;
  onChange: (next: ProviderIconPref | null) => void;
  fallback?: ReactNode;
}) {
  const { t } = useI18n();
  const { store, state } = useProviderIcons();
  const value = storedId ? state.prefs[storedId] : draft;
  const fileRef = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);
  const [uploadError, setUploadError] = useState<"uploadTooLarge" | "uploadFailed" | null>(null);

  const full = providerSubject(state, subject);
  const url = siteIconUrl(full);
  const key = siteIconKey(url);
  const site = key ? state.sites[key] : undefined;
  const fetching = key ? state.fetching[key] === true : false;
  const brand = providerBrand(full);
  const mode: ProviderIconMode = value?.mode ?? "auto";
  const autoLetters = monogram(full.name, full.id);
  const color = value?.color ?? monogramTone(full.id);

  const update = (patch: Partial<ProviderIconPref>) => onChange({ ...value, mode, ...patch });
  const pickMode = (next: ProviderIconMode) => {
    setUploadError(null);
    update({ mode: next });
    if (next === "site" && url && !site && store.canFetch) void store.fetchSite(url);
    if (next === "upload" && !value?.upload) fileRef.current?.click();
  };

  const takeFile = async (file: File | undefined) => {
    if (!file) return;
    setUploadError(null);
    try {
      update({ mode: "upload", upload: await imageFileToIcon(file) });
    } catch (error) {
      setUploadError(error instanceof RangeError ? "uploadTooLarge" : "uploadFailed");
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDropping(false);
    void takeFile(Array.from(event.dataTransfer.files).find((file) => file.type.startsWith("image/") || /\.(svg|ico)$/iu.test(file.name)));
  };

  const modes: ProviderIconMode[] = ["auto", ...(brand ? ["brand" as const] : []), "site", "upload", "letters"];
  const origin = key ? new URL(key).host : "";
  const siteStatus = !url ? t("modelConfig.providerIcon.siteNoUrl")
    : fetching ? t("modelConfig.providerIcon.fetching")
    : site?.status === "found" ? t("modelConfig.providerIcon.siteFound", { origin })
    : site?.status === "skipped" ? t("modelConfig.providerIcon.siteSkipped")
    : site?.status === "none" ? t("modelConfig.providerIcon.siteNone", { origin })
    : store.canFetch ? t("modelConfig.providerIcon.sitePending") : t("modelConfig.providerIcon.siteUnavailable");

  return (
    <div
      className={`prov-icon-editor${dropping ? " is-drop" : ""}`}
      onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) { event.preventDefault(); setDropping(true); } }}
      onDragLeave={() => setDropping(false)}
      onDrop={onDrop}
    >
      <ProviderIcon {...full} pref={value ?? null} fallback={fallback} variant="hero" />
      <div className="prov-icon-body">
        <span className="seg" role="radiogroup" aria-label={t("modelConfig.providerIcon.sourceAria")}>
          {modes.map((item) => (
            <button key={item} type="button" role="radio" aria-checked={mode === item} className={mode === item ? "active" : undefined} onClick={() => pickMode(item)}>
              {t(`modelConfig.providerIcon.mode.${item}`)}
            </button>
          ))}
        </span>

        {mode === "auto" ? <span className="prov-icon-hint">{t("modelConfig.providerIcon.autoHint")}</span> : null}
        {mode === "brand" ? <span className="prov-icon-hint">{t("modelConfig.providerIcon.brandHint")}</span> : null}

        {mode === "auto" || mode === "site" ? (
          <div className="prov-icon-row">
            <button type="button" className="btn small outline" disabled={!url || !store.canFetch || fetching} onClick={() => { if (url) void store.fetchSite(url); }}>
              <Icon name="globe" extra="sm" />{site ? t("modelConfig.providerIcon.refetch") : t("modelConfig.providerIcon.fetch")}
            </button>
            <span className="prov-icon-hint">{siteStatus}</span>
          </div>
        ) : null}

        {mode === "upload" ? (
          <div className="prov-icon-row">
            <button type="button" className="btn small outline" onClick={() => fileRef.current?.click()}>
              <Icon name="image" extra="sm" />{value?.upload ? t("modelConfig.providerIcon.replace") : t("modelConfig.providerIcon.choose")}
            </button>
            <span className="prov-icon-hint">{t(`modelConfig.providerIcon.${uploadError ?? "uploadHint"}`)}</span>
          </div>
        ) : null}

        {mode === "letters" ? (
          <div className="prov-icon-row">
            <input
              className="input prov-icon-letters"
              aria-label={t("modelConfig.providerIcon.lettersLabel")}
              placeholder={autoLetters}
              value={value?.letters ?? ""}
              onChange={(event) => update({ letters: cleanLetters(event.target.value) || undefined })}
            />
            <span className="prov-icon-row" role="group" aria-label={t("modelConfig.providerIcon.colorLabel")}>
              {MONOGRAM_TONES.map((tone) => (
                <button key={tone} type="button" className="prov-swatch" style={{ "--sw": `var(--tint-${tone})` } as CSSProperties}
                  aria-pressed={color === tone} aria-label={t(`modelConfig.providerIcon.tone.${tone}`)} data-tip={t(`modelConfig.providerIcon.tone.${tone}`)}
                  onClick={() => update({ color: tone })} />
              ))}
              <label className="prov-swatch prov-swatch-custom" data-on={color.startsWith("#") ? "" : undefined} data-tip={t("modelConfig.providerIcon.customColor")}
                style={color.startsWith("#") ? { "--sw": color } as CSSProperties : undefined}>
                <input type="color" aria-label={t("modelConfig.providerIcon.customColor")} value={color.startsWith("#") ? color : "#6e56cf"} onChange={(event) => update({ color: event.target.value })} />
              </label>
            </span>
          </div>
        ) : null}

        {value ? (
          <div className="prov-icon-row">
            <button type="button" className="btn small ghost" onClick={() => { setUploadError(null); onChange(null); }}>
              <Icon name="undo" extra="sm" />{t("modelConfig.providerIcon.reset")}
            </button>
          </div>
        ) : null}
        <input ref={fileRef} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif,image/x-icon,image/vnd.microsoft.icon,image/svg+xml,.ico,.svg"
          onChange={(event) => { void takeFile(event.target.files?.[0]); event.target.value = ""; }} />
      </div>
    </div>
  );
}
