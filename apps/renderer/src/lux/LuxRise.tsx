/**
 * Light rising inside a popover that grows out of the composer: it pools
 * along the bottom edge, wisps of it rise and fade, and the side edges catch
 * it. Place it as the first child of the popover. `tone` names the colours in
 * styles/light.css (a mention category or `all`, `commands`, `suggestions`);
 * an unknown tone gets the accent light. A new tone turns the light to its
 * colours in place and lights the edges again from the bottom.
 */
export function LuxRise({ tone }: { tone: string }) {
  return (
    <span className="lux-rise" data-tone={tone} aria-hidden="true">
      <b />
      <i />
      <i />
      <i />
      <i />
      <i />
      <span key={tone} className="lux-rise-edge" />
    </span>
  );
}
