import { useContext } from "react";
import { BrowserLink } from "../../browser/browserLinks";
import { SpillViewer } from "../../conversation/SpillLink";
import { LocalFileImage } from "../../files/fileLinks";
import { parseFileReference } from "../../files/fileTypes";
import { useI18n } from "../../i18n";
import { Icon } from "../../icons";
import "../content.css";

const issued = /^(?:omp-(?:file|artifact):|blob:|data:image\/(?:png|jpe?g|webp|gif|avif)(?:;base64)?,)/i;
const attachment = /^attachment:\/\/[^\s<>\\]+$/i;

export function externalImageUrl(value: string): URL | undefined {
  if (!/^(?:https?:)?\/\//i.test(value)) return;
  try {
    const url = new URL(value, "https://localhost");
    if (!url.username && !url.password) return url;
  } catch { /* Incomplete Markdown destinations remain inert. */ }
}

export function isImageSource(value: string): boolean {
  return issued.test(value) || attachment.test(value) || !!externalImageUrl(value) || !!parseFileReference(value, true);
}

function ExternalImageCard({ url, alt, interactive }: { url: URL; alt: string; interactive: boolean }) {
  const { t } = useI18n();
  const card = <span className="external-image-card">
    <Icon name="image" />
    <span><strong>{alt || t("content.externalImage")}</strong><small>{url.host}</small></span>
    {interactive && <><span className="external-image-action">{t("content.openImage")}</span><Icon name="external" extra="xs" /></>}
  </span>;
  return interactive ? <BrowserLink href={url.href}>{card}</BrowserLink> : card;
}

export interface ImageViewProps {
  src: string;
  alt: string;
  local?: boolean;
  interactive?: boolean;
  width?: number;
  height?: number;
}

export function ImageView({ src, alt, local = true, interactive = true, width, height }: ImageViewProps) {
  const open = useContext(SpillViewer);
  const value = src.trim();
  const external = externalImageUrl(value);
  if (external) return <ExternalImageCard url={external} alt={alt} interactive={interactive} />;
  if (issued.test(value)) return <img src={value} alt={alt} width={width} height={height} loading="lazy" decoding="async" />;
  if (attachment.test(value) && local && interactive && open) {
    return <button type="button" className="md-spill-link" onClick={() => open(value)}><Icon name="image" />{alt || value}</button>;
  }
  if (local && parseFileReference(value, true)) return <LocalFileImage src={value} alt={alt} />;
  return alt ? <span className="md-static-image">{alt}</span> : null;
}
