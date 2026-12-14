import { GLYPHS, GLYPH_VARIANTS, type IconName, type IconVariant } from "./iconGlyphs";

export type { IconName, IconVariant };

/** App / project mark served from `apps/renderer/public/icon.png`. */
export const APP_ICON_SRC = `${import.meta.env.BASE_URL}icon.png`;

export function AppIcon({ className, size }: { className?: string; size?: number }) {
  return (
    <img
      className={className}
      src={APP_ICON_SRC}
      width={size}
      height={size}
      alt=""
      draggable={false}
    />
  );
}

/** Type guard for sources that only have a runtime string (tables, tool payloads). */
export function isIconName(name: string): name is IconName {
  return Object.prototype.hasOwnProperty.call(GLYPHS, name);
}

function resolveGlyph(name: IconName, variant?: IconVariant): string {
  const key = GLYPHS[name] !== undefined ? name : "box";
  if (variant !== undefined && variant !== "regular") {
    const override = GLYPH_VARIANTS[variant][key];
    if (override !== undefined) return override;
  }
  return GLYPHS[key];
}

export function iconSvg(name: IconName, extra?: string, variant?: IconVariant): string {
  const className = extra ? `icon ${extra}` : "icon";
  return `<svg class="${className}" viewBox="0 0 256 256" aria-hidden="true">${resolveGlyph(name, variant)}</svg>`;
}

/**
 * `dangerouslySetInnerHTML` 的值对象必须按内容缓存。
 *
 * React 19 的 `setProp` 对该属性按**对象引用**比较：每次渲染内联新建
 * `{{ __html }}` 会让所有 `Icon` 在每次提交时整段重写 innerHTML（实测整棵应用
 * ~550 个图标 × 每次提交 = 每秒上万次 SVG 子树重建，且喂给 composer 碰撞测量
 * 的 MutationObserver 形成自持循环）。按 name + variant 缓存后引用稳定，
 * React 直接跳过。
 */
const INNER_HTML = new Map<string, { __html: string }>();
function iconInnerHtml(name: IconName, variant?: IconVariant): { __html: string } {
  const key = GLYPHS[name] !== undefined ? name : "box";
  const resolvedVariant =
    variant !== undefined && variant !== "regular" && GLYPH_VARIANTS[variant][key] !== undefined
      ? variant
      : "regular";
  const cacheKey = resolvedVariant === "regular" ? key : `${key}:${resolvedVariant}`;
  let cached = INNER_HTML.get(cacheKey);
  if (cached === undefined) {
    cached = { __html: resolveGlyph(key, resolvedVariant) };
    INNER_HTML.set(cacheKey, cached);
  }
  return cached;
}

export function Icon({ name, extra, variant }: { name: IconName; extra?: string; variant?: IconVariant }) {
  return (
    <svg
      className={extra ? `icon ${extra}` : "icon"}
      viewBox="0 0 256 256"
      aria-hidden="true"
      dangerouslySetInnerHTML={iconInnerHtml(name, variant)}
    />
  );
}
