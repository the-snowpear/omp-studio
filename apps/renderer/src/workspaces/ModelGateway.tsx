import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { StudioClientImpl } from "@omp-studio/client";
import type {
  GatewayReview,
  GatewayStatus,
  RemoteApi,
  RemoteConnectionProfile,
  RemoteConnectionStatus,
} from "../../../desktop/src/remote/shared";
import { useI18n } from "../i18n";
import { usePreviewMode } from "../preview/PreviewContext";
import { previewGatewayReview, previewGatewayRoute } from "../preview/modelGatewayPreview";
import { ModelGatewayDialog } from "./ModelGatewayDialog";

interface GatewayMenu {
  preview: boolean;
  open(profile: RemoteConnectionProfile, first?: boolean): void;
  demos: ReadonlyMap<string, GatewayReview>;
}

const inactive: GatewayMenu = { preview: false, open() {}, demos: new Map() };
const Context = createContext<GatewayMenu>(inactive);

interface GatewayProviderProps {
  api: RemoteApi | undefined;
  statuses: RemoteConnectionStatus[];
  prompt: RemoteConnectionProfile | undefined;
  client(id: string): StudioClientImpl | undefined;
  children: ReactNode;
}

/** Shared across the sidebar, the work-location menu and the current conversation. */
export function ModelGatewayProvider({ api, statuses, prompt, client, children }: GatewayProviderProps) {
  const { preview } = usePreviewMode();
  const [sheet, setSheet] = useState<{ profile: RemoteConnectionProfile; preview: boolean; first: boolean }>();
  const [demos, setDemos] = useState<ReadonlyMap<string, GatewayReview>>(new Map());
  useEffect(() => {
    setSheet(undefined);
  }, [preview]);
  const open = useCallback(
    (profile: RemoteConnectionProfile, first = false) => {
      if (preview && first && demos.has(profile.id)) return;
      setSheet({ profile, preview, first });
    },
    [preview, demos],
  );
  const value = useMemo(() => ({ open, demos, preview }), [open, demos, preview]);
  const requested =
    !preview && prompt ? { profile: prompt, first: true } : sheet?.preview === preview ? sheet : undefined;
  const id = requested?.profile.id;
  const status = !preview && id ? statuses.find(item => item.id === id) : undefined;
  return (
    <Context.Provider value={value}>
      {children}
      {requested && (
        <ModelGatewayDialog
          key={String(preview) + "-" + requested.profile.id}
          profile={requested.profile}
          first={requested.first}
          status={status}
          api={preview ? undefined : api}
          client={preview || !id || status?.state !== "connected" ? undefined : client(id)}
          demo={preview && id ? demos.get(id) : undefined}
          saveDemo={review => setDemos(current => new Map(current).set(requested.profile.id, review))}
          dismiss={() => setSheet(undefined)}
        />
      )}
    </Context.Provider>
  );
}

export function useGatewayMenu() {
  const menu = useContext(Context);
  const { preview } = usePreviewMode();
  // A nested example surface must never open its parent's real authorization UI.
  return menu.preview === preview ? menu : inactive;
}

export function useGatewaySummary(id: string, status: RemoteConnectionStatus | undefined) {
  const { preview } = usePreviewMode();
  const { demos } = useGatewayMenu();
  const { t } = useI18n();
  const rows: GatewayStatus[] = preview
    ? (demos.get(id) ?? previewGatewayReview(id)).candidates
    : (status?.gateway ?? []);
  if (!preview && !status?.gateway) return t("modelGateway.unknown");
  const count = (predicate: (row: GatewayStatus) => boolean, key: string) => {
    const number = rows.filter(predicate).length;
    return number ? t("modelGateway." + key, { count: number }) : undefined;
  };
  return (
    [
      count(row => row.choice === "on-host" && row.state === "ready", "activeCount"),
      count(row => row.choice === "on-target" && row.state === "ready", "targetCount"),
      count(row => row.state === "pending", "pendingCount"),
      count(row => row.state === "unreachable", "failedCount"),
    ]
      .filter(Boolean)
      .join(" · ") || t(rows.length ? "modelGateway.disabledAll" : "modelGateway.empty")
  );
}

export function GatewayNetworkFacts({
  profile,
  status,
}: {
  profile: RemoteConnectionProfile;
  status: RemoteConnectionStatus | undefined;
}) {
  const { preview } = usePreviewMode();
  const { t } = useI18n();
  const summary = useGatewaySummary(profile.id, status);
  return (
    <>
      <dt>{t("modelGateway.policy")}</dt>
      <dd>{t("modelGateway." + (profile.networkMode ?? "remote-first"))}</dd>
      <dt>{t("modelGateway.recent")}</dt>
      <dd>{t("modelGateway." + (preview ? previewGatewayRoute : (status?.networkRoute ?? "unknown")))}</dd>
      <dt>{t("modelGateway.short")}</dt>
      <dd>{summary}</dd>
    </>
  );
}
