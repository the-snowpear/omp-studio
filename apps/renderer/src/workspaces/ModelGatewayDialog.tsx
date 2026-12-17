import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { StudioClientImpl } from "@omp-studio/client";
import type { ModelProviderRoster } from "@omp-studio/studio-protocol";
import type {
  GatewayChoice,
  GatewayReview,
  RemoteApi,
  RemoteConnectionProfile,
  RemoteConnectionStatus,
} from "../../../desktop/src/remote/shared";
import { AppSelect } from "../AppSelect";
import { useSurfaceDocument } from "../dock/SurfaceContext";
import { waitReceipt } from "../hostError";
import { useI18n } from "../i18n";
import { Icon } from "../icons";
import { previewGatewayReview, previewGatewayRoute } from "../preview/modelGatewayPreview";
import { usePreviewMode } from "../preview/PreviewContext";
import { SshDialogHead } from "./sshParts";
import "./ssh.css";
import "./modelGateway.css";

interface Props {
  profile: RemoteConnectionProfile;
  first: boolean;
  api: RemoteApi | undefined;
  client: StudioClientImpl | undefined;
  status: RemoteConnectionStatus | undefined;
  demo: GatewayReview | undefined;
  saveDemo(review: GatewayReview): void;
  dismiss(): void;
}

const choices: GatewayChoice[] = ["disabled", "on-host", "on-target"];

export function ModelGatewayDialog({ profile, first, status, api, client, demo, saveDemo, dismiss }: Props) {
  const { t } = useI18n();
  const { preview, marks } = usePreviewMode();
  const document = useSurfaceDocument();
  const dialog = useRef<HTMLDialogElement>(null);
  const directWarning = useRef<HTMLDivElement>(null);
  const title = useId();
  const [review, setReview] = useState<GatewayReview>();
  const [error, setError] = useState<"loadFailed" | "saveFailed">();
  const [draft, setDraft] = useState<ReadonlyMap<string, GatewayChoice>>(new Map());
  const [lastChanged, setLastChanged] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [checking, setChecking] = useState<string>();
  const [result, setResult] = useState<{ id: string; ok: boolean }>();
  const sessionId = client?.getState().entities.snapshot?.sessionId;
  const connected = preview || status?.state === "connected";
  const wsl = profile.kind === "wsl";
  const route = preview ? previewGatewayRoute : (status?.networkRoute ?? "unknown");
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      previous?.focus();
    };
  }, [document]);

  useEffect(() => {
    let current = true;
    setError(undefined);
    setReview(undefined);
    setDraft(new Map());
    setLastChanged(undefined);
    setResult(undefined);
    if (preview) setReview(demo ?? previewGatewayReview(profile.id, first));
    else if (api?.gatewayCandidates) {
      void api.gatewayCandidates(profile.id).then(
        next => {
          if (current) setReview(next);
        },
        () => {
          if (current) setError("loadFailed");
        },
      );
    } else setError("loadFailed");
    return () => {
      current = false;
    };
  }, [api, profile.id, first, demo, preview, reload]);

  const rows = (review?.candidates ?? []).map(item => ({
    ...item,
    selected: draft.get(item.providerId) ?? item.choice,
    outcome: !preview ? (status?.gateway?.find(state => state.providerId === item.providerId) ?? item) : item,
  }));
  const dirty = rows.some(item => item.selected !== item.choice || item.state === "pending");
  const direct =
    rows.find(item => item.providerId === lastChanged && item.selected === "on-target") ??
    rows.find(item => item.selected === "on-target");
  useLayoutEffect(() => {
    if (lastChanged && lastChanged === direct?.providerId)
      directWarning.current?.scrollIntoView?.({ block: "nearest" });
  }, [lastChanged, direct?.providerId]);
  const revoke = rows.some(item => item.choice === "on-host" && item.selected !== "on-host");

  async function save(skip = false) {
    if (saving) return;
    if (skip && (!first || preview)) {
      dismiss();
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      if (preview && review) {
        saveDemo({
          ...review,
          candidates: rows.map(({ selected, outcome, ...item }) => ({
            ...item,
            choice: selected,
            state: selected === "disabled" ? "disabled" : "ready",
          })),
        });
      } else if (!preview && api?.gatewayDecide) {
        const decisions = skip
          ? []
          : rows
              .filter(item => item.selected !== item.choice || item.state === "pending")
              .map(item => ({ providerId: item.providerId, choice: item.selected }));
        await api.gatewayDecide(profile.id, { version: review?.version ?? "", decisions });
      } else {
        setError("saveFailed");
        return;
      }
      dismiss();
    } catch {
      setError("saveFailed");
    } finally {
      setSaving(false);
    }
  }

  async function check(id: string) {
    setChecking(id);
    setResult(undefined);
    try {
      if (preview) {
        setResult({ id, ok: true });
        return;
      }
      if (!client || !sessionId) return;
      const handle = await client.command("models.provider.roster.refresh", { sessionId, providerId: id });
      const roster = await waitReceipt<ModelProviderRoster>(client, handle.requestId, 45_000);
      setResult({ id, ok: roster.status === "ready" && roster.authoritative });
    } catch {
      setResult({ id, ok: false });
    } finally {
      setChecking(undefined);
    }
  }

  const close = () => {
    void save(true);
  };
  return createPortal(
    <dialog
      ref={dialog}
      role="dialog"
      aria-labelledby={title}
      className="ssh-dialog model-gateway"
      onCancel={event => {
        event.preventDefault();
        close();
      }}
    >
      <SshDialogHead
        titleId={title}
        title={t("modelGateway.title")}
        icon="server"
        onClose={close}
        badge={preview && marks ? <span className="chip xs">{t("modelGateway.demo")}</span> : null}
        closeLabel={t("modelGateway.dismiss")}
        closeDisabled={saving}
        sub={
          <>
            <span className="ssh-tag">{wsl ? "WSL" : "SSH"}</span>
            <strong>{profile.name}</strong>
          </>
        }
      />
      <div className="ssh-dialog-body gateway-body">
        <dl className="gateway-network">
          <div>
            <dt>
              <Icon name="globe" extra="sm" />
              {t("modelGateway.policy")}
            </dt>
            <dd>{t("modelGateway." + (profile.networkMode ?? "remote-first"))}</dd>
          </div>
          <div>
            <dt>{t("modelGateway.recent")}</dt>
            <dd>{t("modelGateway." + route)}</dd>
          </div>
        </dl>
        {review && rows.length > 0 && (
          <>
            <p>{t(first ? "modelGateway.initial" : "modelGateway.intro")}</p>
            <ul className="gateway-providers">
              {rows.map(item => {
                const { providerId, outcome, selected, choice, restriction } = item;
                const changed = selected !== choice;
                const failed = outcome.state === "unreachable";
                const checkable = !first && !changed && choice === "on-host" && connected;
                return (
                  <li key={providerId} className="gateway-provider">
                    <div className="gateway-identity">
                      <div className="gateway-name">
                        <strong>{providerId}</strong>
                        {changed || failed || item.state === "pending" ? (
                          <span data-state={changed ? "edited" : outcome.state}>
                            {t("modelGateway." + (changed ? "changed" : failed ? "failed" : "pending"))}
                          </span>
                        ) : null}
                      </div>
                      <span className="gateway-api">{item.apis.join(" · ")}</span>
                      {item.destinations.map(value => (
                        <code key={value}>{value}</code>
                      ))}
                    </div>
                    <AppSelect
                      className="gateway-choice"
                      aria-label={t("modelGateway.accessFor", { name: providerId })}
                      disabled={saving || (!!restriction && !item.canUseTarget)}
                      value={selected}
                      onChange={event => {
                        setLastChanged(providerId);
                        setDraft(current => new Map(current).set(providerId, event.target.value as GatewayChoice));
                        setResult(undefined);
                      }}
                    >
                      {choices.map(value => (
                        <option
                          key={value}
                          value={value}
                          disabled={value === "on-host" ? !!restriction : value === "on-target" && !item.canUseTarget}
                        >
                          {t("modelGateway." + value)}
                        </option>
                      ))}
                    </AppSelect>
                    {restriction && <p className="gateway-reason">{t("modelGateway.restriction." + restriction)}</p>}
                    {direct === item && (
                      <div ref={directWarning} className="gateway-notes gateway-direct" aria-live="polite">
                        <p className="is-caution">
                          <Icon name="key" extra="sm" />
                          {t("modelGateway.targetWarning")}
                        </p>
                        {wsl && (
                          <p className="is-caution">
                            <Icon name="globe" extra="sm" />
                            {t("modelGateway.mirrored")}
                          </p>
                        )}
                      </div>
                    )}
                    {failed && !changed && outcome.error && !checkable && (
                      <p className="gateway-reason">{t("modelGateway.error." + outcome.error)}</p>
                    )}
                    {checkable && (
                      <div className="gateway-check">
                        <span role="status" className={failed ? "is-error" : ""}>
                          {outcome.error
                            ? t("modelGateway.error." + outcome.error)
                            : result?.id === providerId
                              ? t(result.ok ? "modelGateway.checked" : "modelGateway.unverified")
                              : null}
                        </span>
                        <button
                          type="button"
                          className="btn small outline"
                          onClick={() => void check(providerId)}
                          aria-label={t("modelGateway.checkProvider", { name: providerId })}
                          title={!preview && !sessionId ? t("modelGateway.needsSession") : undefined}
                          disabled={saving || !!checking || (!preview && !sessionId)}
                        >
                          {checking === providerId ? <span className="spinner" /> : <Icon name="refresh" extra="sm" />}
                          {t("modelGateway.check")}
                        </button>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
            <div className="gateway-notes" aria-live="polite">
              {rows.some(item => item.selected === "on-host") && (
                <p>
                  <Icon name="shield" extra="sm" />
                  {t("modelGateway.allowance")}
                </p>
              )}
              {review.migration && (
                <p>
                  <Icon name="info" extra="sm" />
                  {t("modelGateway.migration")}
                </p>
              )}
              {!connected && !first && (
                <p>
                  <Icon name="info" extra="sm" />
                  {t("modelGateway.offline")}
                </p>
              )}
              {revoke && (
                <p className="is-caution">
                  <Icon name="alert" extra="sm" />
                  {t("modelGateway.revoke")}
                </p>
              )}
              {!preview && status?.gatewayRefresh === "pending-verification" && (
                <p>
                  <Icon name="info" extra="sm" />
                  {t("modelGateway.verifying")}
                </p>
              )}
            </div>
          </>
        )}
        {review && !rows.length && (
          <div className="gateway-empty">
            <strong>{t("modelGateway.empty")}</strong>
            <p>{t("modelGateway.emptyHint")}</p>
          </div>
        )}
        {!review && !error && (
          <p role="status">
            <span className="spinner" /> {t("modelGateway.loading")}
          </p>
        )}
        {error && (
          <div className="gateway-failure" role="alert">
            <span>{t("modelGateway." + error)}</span>
            <button className="btn small outline" onClick={() => setReload(n => n + 1)}>
              {t("modelGateway.retry")}
            </button>
          </div>
        )}
      </div>
      <footer className="ssh-dialog-foot">
        <button className="btn outline" type="button" onClick={close} disabled={saving}>
          {t(first ? "modelGateway.skip" : rows.length ? "modelGateway.back" : "modelGateway.close")}
        </button>
        {!!rows.length && (
          <button
            className="btn primary"
            type="button"
            onClick={() => void save()}
            disabled={saving || !dirty || !!error}
          >
            {saving && <span className="spinner" />}
            {t(first ? "modelGateway.apply" : "modelGateway.save")}
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  );
}
