import { memo, useEffect, useState } from "react";
import { useI18n } from "../../i18n";

/** The one-second clock belongs to this leaf, never the transcript or card. */
export const LiveElapsed = memo(function LiveElapsed({ startedAt, previousMs = 0 }: { startedAt: string; previousMs?: number }) {
  const { t } = useI18n();
  const start = Date.parse(startedAt);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!Number.isFinite(start)) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [start]);
  if (!Number.isFinite(start)) return null;
  const time = Math.max(0, Math.floor((now - start + previousMs) / 1000)) + "s";
  return <time className="tl-elapsed" dateTime={startedAt} aria-label={t("toolCard.elapsed", { time })}>{time}</time>;
});
