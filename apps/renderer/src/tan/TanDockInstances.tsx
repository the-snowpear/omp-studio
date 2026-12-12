import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { TanSessionView } from "@omp-studio/studio-protocol";
import { DockPanel, useDockEngine } from "../dock/DockContext";
import type { PanelDefinition, TanPanelDescriptor, TanPanelId } from "../dock/types";
import { useI18n } from "../i18n";
import type { TanActions } from "./TanCard";
import { useNow } from "../client/useNow";
import { TanPanel } from "./TanPanel";

/** `tan-view:` Dock windows, one per popped-out /tan. Modeled on DiagramDockInstances. */
export function TanDockInstances({ tans, owner, actions, demo, marks, disabledReason }: {
  tans: Readonly<Record<string, TanSessionView>>;
  owner: string | undefined;
  actions: TanActions;
  demo?: boolean;
  marks?: boolean;
  disabledReason?: string | undefined;
}) {
  const { store, setTanViewDefinitions } = useDockEngine(), { t } = useI18n();
  const cache = useRef<Record<string, TanPanelDescriptor>>({});
  const views = useSyncExternalStore(store.subscribe, useCallback(() => {
    const next = store.getSnapshot().layout.tanViews;
    const keys = Object.keys(next), previous = cache.current;
    if (keys.length !== Object.keys(previous).length || keys.some(id => previous[id]?.tanId !== next[id]?.tanId || previous[id]?.name !== next[id]?.name)) cache.current = next;
    return cache.current;
  }, [store]));
  const entries = Object.entries(views) as [TanPanelId, TanPanelDescriptor][];
  const now = useNow(entries.some(([, descriptor]) => {
    const tan = descriptor.sessionId === owner ? tans[descriptor.tanId] : undefined;
    return tan?.status === "running" || !!tan?.followUps.some(f => f.status === "running");
  }));
  const definitions = useMemo(() => entries.map(([id, descriptor]): PanelDefinition => ({
    id, title: `/tan · ${(descriptor.sessionId === owner ? tans[descriptor.tanId]?.name : undefined) ?? descriptor.name ?? descriptor.tanId}`, icon: "sparkles", initialHeight: 520, minHeight: 240,
    close: { label: t("r195.tan.closeWindow"), tip: t("r195.tan.closeWindow"), run: () => store.dispatch({ type: "tan-close", panels: [id] }) },
  })), [views, tans, store, t, owner]);
  useLayoutEffect(() => { setTanViewDefinitions(definitions); }, [setTanViewDefinitions, definitions]);
  useLayoutEffect(() => () => setTanViewDefinitions([]), [setTanViewDefinitions]);
  return <>{entries.map(([id, descriptor]) => <DockPanel key={id} id={id}>{() =>
    <TanPanel live={descriptor.sessionId === owner ? tans[descriptor.tanId] : undefined} now={now} actions={actions}
      demo={demo ?? false} marks={marks ?? true} disabledReason={disabledReason} />
  }</DockPanel>)}</>;
}
