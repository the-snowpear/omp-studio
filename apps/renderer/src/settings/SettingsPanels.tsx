import { useState } from "react";
import { NamedSecretsPane } from "./NamedSecretsPane";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { SettingRow, SettingSection, Switch } from "./SettingRow";
import { appSource, type SettingsCtl, type ApprovalModeId } from "./tabs";

export function InteractionTab({ ctl }: { ctl: SettingsCtl }) {
  const { t } = useI18n();
  const { app, updateApp } = ctl;
  return (
    <SettingSection title={t("settings.interaction.sectionReply")}>
      <SettingRow label={t("settings.interaction.showThinkingSummary")} desc={t("settings.interaction.showThinkingSummaryDesc")} source={appSource(app, "showThinkingSummary")}>
        <Switch checked={app.showThinkingSummary} onChange={(showThinkingSummary) => updateApp({ showThinkingSummary })} label={t("settings.interaction.showThinkingSummary")} />
      </SettingRow>
      <SettingRow label={t("settings.interaction.showToolIntent")} desc={t("settings.interaction.showToolIntentDesc")} source={appSource(app, "showToolIntent")}>
        <Switch checked={app.showToolIntent} onChange={(showToolIntent) => updateApp({ showToolIntent })} label={t("settings.interaction.showToolIntent")} />
      </SettingRow>
    </SettingSection>
  );
}

export function PermissionsTab({ ctl }: { ctl: SettingsCtl }) {
  const { t } = useI18n();
  const { approvalMode, setApprovalMode, forgetApprovals } = ctl;
  const [forgetState, setForgetState] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const runForget = () => {
    if (!forgetApprovals || forgetState === "busy") return;
    setForgetState("busy");
    forgetApprovals().then(
      () => setForgetState("done"),
      () => setForgetState("failed"),
    );
  };

  return (
    <>
      <SettingSection title={t("settings.permissions.sectionDefaultMode")} desc={t("settings.permissions.sectionDefaultModeDesc")}>
        <SettingRow
          label={t("settings.permissions.approvalMode")}
          desc={t("settings.permissions.approvalModeDesc")}
          source={approvalMode === undefined ? "unavailable" : "runtime"}
          reason={t("settings.permissions.approvalModeReason")}
        >
          <AppSelect
            className={`select${approvalMode === "yolo" ? " danger" : ""}`}
            value={approvalMode === undefined ? "" : approvalMode}
            disabled={approvalMode === undefined}
            onChange={(event) => {
              const mode = event.target.value as ApprovalModeId;
              if (mode === approvalMode) return;
              setApprovalMode(mode);
            }}
            aria-label={t("settings.permissions.approvalMode")}
          >
            {approvalMode === undefined ? <option value="" disabled>{t("settings.permissions.noRuntime")}</option> : null}
            <option value="always-ask">Always ask</option>
            <option value="always-ask-cached">Ask and remember</option>
            <option value="write">Write</option>
            <option value="yolo">Yolo</option>
          </AppSelect>
        </SettingRow>
        <SettingRow
          label={t("settings.permissions.forgetApprovals")}
          desc={t("settings.permissions.forgetApprovalsDesc")}
          source={forgetApprovals === undefined ? "unavailable" : "runtime"}
          reason={t("settings.permissions.noRuntime")}
        >
          <button
            type="button"
            className="btn small outline"
            disabled={forgetApprovals === undefined || forgetState === "busy"}
            onClick={runForget}
          >
            {forgetState === "done"
              ? t("settings.permissions.forgetApprovalsDone")
              : forgetState === "failed"
                ? t("settings.permissions.forgetApprovalsFailed")
                : t("settings.permissions.forgetApprovalsAction")}
          </button>
        </SettingRow>
      </SettingSection>
      <NamedSecretsPane />
    </>
  );
}
