import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import type { TerminalRightClickBehavior } from "./appSettings";
import { SettingRow, SettingSection } from "./SettingRow";
import { appSource, type SettingsCtl } from "./tabs";

export function TerminalSettings({ ctl }: { ctl: SettingsCtl }) {
  const { t } = useI18n();
  return <SettingSection title={t("settings.terminal.section")}>
    <div className="set-toolbar">
      <button type="button" className="btn small outline" onClick={() => ctl.resetApp(["terminalRightClickBehavior"])}>
        {t("settings.terminal.reset")}
      </button>
    </div>
    <SettingRow
      label={t("settings.terminal.rightClickBehavior")}
      desc={t("settings.terminal.rightClickBehaviorDesc")}
      source={appSource(ctl.app, "terminalRightClickBehavior")}
    >
      <AppSelect
        className="select"
        aria-label={t("settings.terminal.rightClickBehavior")}
        value={ctl.app.terminalRightClickBehavior}
        onChange={event => ctl.updateApp({ terminalRightClickBehavior: event.target.value as TerminalRightClickBehavior })}
      >
        <option value="menu">{t("settings.terminal.rightClickMenu")}</option>
        <option value="copyPaste">{t("settings.terminal.rightClickCopyPaste")}</option>
      </AppSelect>
    </SettingRow>
  </SettingSection>;
}
