import { useEffect, useState } from "react";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { useI18n } from "../i18n";
import { TanCard, type TanActions } from "./TanCard";

/** A popped-out /tan in its own Dock window. Reads the live entity first, then asks the Runtime once. */
export function TanPanel({ live, load, now, actions, demo, marks, disabledReason }: {
  live: TanSessionView | undefined;
  load?: (() => Promise<TanSessionView>) | undefined;
  now: number;
  actions: TanActions;
  demo?: boolean;
  marks?: boolean;
  disabledReason?: string | undefined;
}) {
  const { t } = useI18n();
  const [fetched, setFetched] = useState<TanSessionView | undefined>();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (live || !load) return;
    let alive = true;
    load().then(tan => { if (alive) setFetched(tan); }, cause => { if (alive) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { alive = false; };
  }, [live, load]);
  const tan = live ?? fetched;
  if (!tan) return <div className="tan-panel">{error ? <div className="r195-error">{t("r195.common.loadFailed", { reason: error })}</div> : <div className="r195-empty">{load ? t("r195.common.loading") : t("r195.tan.gone")}</div>}</div>;
  return <div className="tan-panel"><TanCard tan={tan} now={now} actions={actions} variant="panel" demo={demo ?? false} marks={marks ?? true} disabledReason={disabledReason} /></div>;
}
