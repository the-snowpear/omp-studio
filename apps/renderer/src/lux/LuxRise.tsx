import { createContext, memo, useContext } from "react";
import type { MentionScope } from "../composer/types";
import type { LightLevel } from "./lightLevel";

export type LuxRiseTone = MentionScope | "all" | "commands" | "suggestions";
export const LightLevelContext = createContext<LightLevel>("standard");

// Only the edge replays on a category change. Keep the running loops intact.
const poolAndWisps = <><b /><i /><i /><i /><i /><i /></>;

/**
 * Light rising inside a popover that grows out of the composer: it pools
 * along the bottom edge, wisps of it rise and fade, and the side edges catch
 * it. Place it as the first child of the popover. `tone` names the colours in
 * styles/light.css (a mention category or `all`, `commands`, `suggestions`);
 * an unknown tone gets the accent light. A new tone turns the light to its
 * colours in place and lights the edges again from the bottom.
 */
export const LuxRise = memo(function LuxRise({ tone }: { tone: LuxRiseTone }) {
  const level = useContext(LightLevelContext);
  if (level === "off" || level === "soft") return null;
  return (
    <span className="lux-rise" data-tone={tone} aria-hidden="true">
      {poolAndWisps}
      <span key={tone} className="lux-rise-edge" />
    </span>
  );
});
