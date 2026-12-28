import type { CSSProperties } from "react";
import { useI18n } from "../i18n";
import { MODEL_THINKING } from "../models/config/modelOptions";
import { RollingText } from "../RollingText";
import { heatOf, toneVar } from "./ThinkingSlider";

/**
 * The thinking level a model is working at, read-only, in the slider's colours
 * and the Composer pill's words. `auto` says who picked the level: the Runtime,
 * per turn. Auto without a level yet reads "Auto · —".
 */
export function ThinkingTag({ level, auto }: { level: string | undefined; auto: boolean }) {
  const { t } = useI18n();
  const label = level === undefined ? "—" : MODEL_THINKING.find(item => item.id === level)?.label ?? level;
  const heat = level === undefined ? 0 : heatOf(level);
  const description = !auto ? t("composer.thinkingNow", { level: label })
    : level === undefined ? t("composer.thinkingAutoPending") : t("composer.thinkingAutoNow", { level: label });
  return (
    <span
      className="think-tag"
      data-tip={description}
      style={{ "--think-heat": toneVar(level ?? "off"), "--think-k": heat.toFixed(3) } as CSSProperties}
    >
      <span className="sr-only">{description}</span>
      <i className="think-tag-bar" aria-hidden="true" />
      <span className="think-tag-text" aria-hidden="true">
        {auto ? <span className="think-tag-mode">Auto</span> : null}
        <RollingText text={label} order={level === undefined ? undefined : heat} />
      </span>
    </span>
  );
}
