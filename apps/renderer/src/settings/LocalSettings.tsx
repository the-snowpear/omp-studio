import { lazyPanel } from "../DeferredPanel";
import { useState } from "react";
import { AppSelect } from "../AppSelect";
import { useI18n } from "../i18n";
import { detectPlatform } from "../platform";
import { ConversationWidthSettings } from "./ConversationWidthSettings";
import { CONVERSATION_WIDTH_KEYS, DEFAULT_APP_SETTINGS, LONG_TASK_MINUTES, type AppSettings, type LongTaskThresholdMinutes } from "./appSettings";
import { sendTestDesktopNotification } from "./desktopNotice";
import { pushGlobalToast } from "../ToastHost";
import { SettingRow, SettingSection, Switch } from "./SettingRow";
import type { SettingsCtl } from "./tabs";

function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<readonly [T, string]>; onChange(value: T): void }) {
  return <AppSelect className="select" aria-label={label} value={value} onChange={event => onChange(event.target.value as T)}>
    {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}
  </AppSelect>;
}

export function LocalSettings({ ctl, section }: { ctl: SettingsCtl; section: "general" | "appearance" | "interaction" | "maintenance" }) {
  const { t, resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const isMac = detectPlatform() === "darwin";
  const [testingNotify, setTestingNotify] = useState(false);
  const { app, updateApp } = ctl;
  const source = (key: keyof AppSettings) => app[key] === DEFAULT_APP_SETTINGS[key] ? "default" as const : "user" as const;
  const reset = (keys: readonly (keyof AppSettings)[], name: string) => <div className="set-toolbar"><button type="button" className="btn small outline" onClick={() => ctl.resetApp(keys)}>{name}</button></div>;

  if (section === "maintenance") return <UpdateAutomationSettings key={String(ctl.preview)} preview={ctl.preview} />;
  if (section === "appearance") return <>
    <SettingSection title={zh ? "外观" : "Appearance"}>
      {reset(["theme", "density", "light", "fileTypePalette"], zh ? "恢复外观默认值" : "Reset appearance")}
      <SettingRow label={t("settings.general.theme")} desc={t("settings.general.themeDesc")} source={source("theme")}>
        <Select label={t("settings.general.theme")} value={app.theme} options={[["light", t("settings.general.themeLight")], ["dark", t("settings.general.themeDark")]]} onChange={theme => updateApp({ theme })} />
      </SettingRow>
      <SettingRow label={t("settings.general.density")} desc={t("settings.general.densityDesc")} source={source("density")}>
        <Select label={t("settings.general.density")} value={app.density} options={[["compact", t("settings.general.densityCompact")], ["standard", t("settings.general.densityStandard")], ["cozy", t("settings.general.densityCozy")]]} onChange={density => updateApp({ density })} />
      </SettingRow>
      <SettingRow label={t("settings.general.light")} desc={t("settings.general.lightDesc")} source={source("light")}>
        <Select label={t("settings.general.light")} value={app.light} options={[["off", t("settings.general.lightOff")], ["soft", t("settings.general.lightSoft")], ["standard", t("settings.general.lightStandard")], ["vivid", t("settings.general.lightVivid")]]} onChange={light => updateApp({ light })} />
      </SettingRow>
      <SettingRow label={t("settings.general.fileTypePalette")} desc={t("settings.general.fileTypePaletteDesc")} source={source("fileTypePalette")}>
        <Switch label={t("settings.general.fileTypePalette")} checked={app.fileTypePalette === "cat"} onChange={on => updateApp({ fileTypePalette: on ? "cat" : "tri" })} />
      </SettingRow>
    </SettingSection>
    {reset(CONVERSATION_WIDTH_KEYS, zh ? "恢复阅读宽度默认值" : "Reset reading width")}
    <ConversationWidthSettings />
    <FontSettings key={String(ctl.preview)} ctl={ctl} />
    <DockSettings />
  </>;

  if (section === "interaction") return <>
    <SettingSection title={t("settings.interaction.sectionSessionActions")}>
      <SettingRow label={t("settings.interaction.completionRetention")} desc={t("settings.interaction.completionRetentionDesc")} source={source("completionRetention")}>
        <Select label={t("settings.interaction.completionRetention")} value={app.completionRetention}
          options={[["untilViewed", t("settings.interaction.untilViewed")], ["10m", t("settings.interaction.tenMinutes")]]}
          onChange={completionRetention => updateApp({ completionRetention })} />
      </SettingRow>
      <SettingRow label={t("settings.interaction.confirmBeforeArchive")} desc={t("settings.interaction.confirmBeforeArchiveDesc")} source={source("confirmBeforeArchive")}>
        <Switch label={t("settings.interaction.confirmBeforeArchive")} checked={app.confirmBeforeArchive} onChange={confirmBeforeArchive => updateApp({ confirmBeforeArchive })} />
      </SettingRow>
    </SettingSection>
    <SettingSection title={zh ? "对话显示" : "Conversation display"}>
      <SettingRow label={t("settings.general.streaming")} desc={t("settings.general.streamingDesc")} source={source("streaming")}>
        <Switch label={t("settings.general.streaming")} checked={app.streaming} onChange={streaming => updateApp({ streaming })} />
      </SettingRow>
      <SettingRow label={t("settings.general.streamingCadence")} desc={t("settings.general.streamingCadenceDesc")} source={source("streamingCadenceHz")}>
        <Select label={t("settings.general.streamingCadence")} value={String(app.streamingCadenceHz)} options={["30", "60", "90", "120"].map(value => [value, t("settings.general.streamingCadence" + value)] as const)} onChange={value => updateApp({ streamingCadenceHz: Number(value) as AppSettings["streamingCadenceHz"] })} />
      </SettingRow>
      <SettingRow label={t("settings.general.toolActivity")} desc={t("settings.general.toolActivityDesc")} source={source("toolActivity")}>
        <Select label={t("settings.general.toolActivity")} value={app.toolActivity} options={[["full", t("settings.general.toolFull")], ["concise", t("settings.general.toolConcise")], ["hidden", t("settings.general.toolHidden")]]} onChange={toolActivity => updateApp({ toolActivity })} />
      </SettingRow>
    </SettingSection>
  </>;

  return <>
    <WebAccessSettings />
    <MobileAccessSettings key={String(ctl.preview)} preview={ctl.preview} />
    <SettingSection title={t("settings.general.sectionApp")}>
      <SettingRow label={t("settings.general.language")} desc={t("settings.general.languageDesc")} source={source("language")}>
        <Select label={t("settings.general.language")} value={app.language} options={[["system", t("settings.general.langSystem")], ["zh", t("settings.general.langZh")], ["en", t("settings.general.langEn")]]} onChange={language => updateApp({ language })} />
      </SettingRow>
    </SettingSection>
    <SettingSection title={t("settings.general.sectionStartup")}>
      {reset(["restoreLastProject", "restoreLastSession", "startupPage"], zh ? "恢复启动默认值" : "Reset startup settings")}
      <SettingRow label={t("settings.general.restoreLastProject")} desc={t("settings.general.restoreLastProjectDesc")} source={source("restoreLastProject")}>
        <Switch label={t("settings.general.restoreLastProject")} checked={app.restoreLastProject} onChange={restoreLastProject => updateApp({ restoreLastProject })} />
      </SettingRow>
      <SettingRow label={t("settings.general.restoreLastSession")} desc={t("settings.general.restoreLastSessionDesc")} source={source("restoreLastSession")}>
        <Switch label={t("settings.general.restoreLastSession")} checked={app.restoreLastSession} onChange={restoreLastSession => updateApp({ restoreLastSession })} />
      </SettingRow>
      <SettingRow label={t("settings.general.startupPage")} desc={t("settings.general.startupPageDesc")} source={source("startupPage")}>
        <Select label={t("settings.general.startupPage")} value={app.startupPage} options={[["home", t("settings.general.startupHome")], ["workbench", t("settings.general.startupWorkbench")], ["last", t("settings.general.startupLast")]]} onChange={startupPage => updateApp({ startupPage })} />
      </SettingRow>
    </SettingSection>
    <SettingSection title={t("settings.general.sectionTaskbar")} desc={t("settings.general.taskbarDesc")}>
      {reset(["closeWindowBehavior", "taskbarBadges", "taskbarProgress", "taskbarFlash", "trayShowSessions"], t("settings.general.resetTaskbar"))}
      {!isMac ? (
        <SettingRow label={t("settings.general.closeWindowBehavior")} desc={t("settings.general.closeWindowBehaviorDesc")} source={source("closeWindowBehavior")}>
          <Select
            label={t("settings.general.closeWindowBehavior")}
            value={app.closeWindowBehavior}
            options={[["tray", t("settings.general.closeToTray")], ["quit", t("settings.general.closeQuit")]]}
            onChange={(closeWindowBehavior) => updateApp({ closeWindowBehavior })}
          />
        </SettingRow>
      ) : null}
      <SettingRow label={t("settings.general.taskbarBadges")} desc={t("settings.general.taskbarBadgesDesc")} source={source("taskbarBadges")}>
        <Switch label={t("settings.general.taskbarBadges")} checked={app.taskbarBadges} onChange={(taskbarBadges) => updateApp({ taskbarBadges })} />
      </SettingRow>
      <SettingRow label={t("settings.general.taskbarProgress")} desc={t("settings.general.taskbarProgressDesc")} source={source("taskbarProgress")}>
        <Switch label={t("settings.general.taskbarProgress")} checked={app.taskbarProgress} onChange={(taskbarProgress) => updateApp({ taskbarProgress })} />
      </SettingRow>
      <SettingRow label={t("settings.general.taskbarFlash")} desc={t("settings.general.taskbarFlashDesc")} source={source("taskbarFlash")}>
        <Switch label={t("settings.general.taskbarFlash")} checked={app.taskbarFlash} onChange={(taskbarFlash) => updateApp({ taskbarFlash })} />
      </SettingRow>
      <SettingRow label={t("settings.general.trayShowSessions")} desc={t("settings.general.trayShowSessionsDesc")} source={source("trayShowSessions")}>
        <Switch label={t("settings.general.trayShowSessions")} checked={app.trayShowSessions} onChange={(trayShowSessions) => updateApp({ trayShowSessions })} />
      </SettingRow>
    </SettingSection>
    <SettingSection title={t("settings.general.sectionNotify")} desc={t("settings.general.notifyDesc")}>
      {reset([
        "notifyDoNotDisturb",
        "notifyPolicy",
        "notifySound",
        "notifyTaskDone",
        "notifyErrors",
        "notifyConfirmations",
        "notifyPtyWait",
        "notifyBackgroundTasks",
        "notifyDownloads",
        "notifyLongTasks",
        "notifyLongTaskMinutes",
      ], t("settings.general.resetNotify"))}
      <SettingRow label={t("settings.general.notifyDoNotDisturb")} desc={t("settings.general.notifyDoNotDisturbDesc")} source={source("notifyDoNotDisturb")}>
        <Switch label={t("settings.general.notifyDoNotDisturb")} checked={app.notifyDoNotDisturb} onChange={(notifyDoNotDisturb) => updateApp({ notifyDoNotDisturb })} />
      </SettingRow>
      <SettingRow label={t("settings.general.notifyPolicy")} desc={t("settings.general.notifyPolicyDesc")} source={source("notifyPolicy")}>
        <Select
          label={t("settings.general.notifyPolicy")}
          value={app.notifyPolicy}
          options={[
            ["smart", t("settings.general.notifyPolicySmart")],
            ["unfocused", t("settings.general.notifyPolicyUnfocused")],
            ["always", t("settings.general.notifyPolicyAlways")],
          ]}
          onChange={(notifyPolicy) => updateApp({ notifyPolicy })}
        />
      </SettingRow>
      <SettingRow label={t("settings.general.notifySound")} desc={t("settings.general.notifySoundDesc")} source={source("notifySound")}>
        <Switch label={t("settings.general.notifySound")} checked={app.notifySound} onChange={(notifySound) => updateApp({ notifySound })} />
      </SettingRow>
      {(["notifyTaskDone", "notifyErrors", "notifyConfirmations", "notifyPtyWait", "notifyBackgroundTasks", "notifyDownloads", "notifyLongTasks"] as const).map((key) => (
        <SettingRow key={key} label={t("settings.general." + key)} desc={t("settings.general." + key + "Desc")} source={source(key)}>
          <Switch label={t("settings.general." + key)} checked={app[key]} onChange={(value) => updateApp({ [key]: value })} />
        </SettingRow>
      ))}
      <SettingRow label={t("settings.general.notifyLongTaskMinutes")} desc={t("settings.general.notifyLongTaskMinutesDesc")} source={source("notifyLongTaskMinutes")}>
        <Select
          label={t("settings.general.notifyLongTaskMinutes")}
          value={String(app.notifyLongTaskMinutes)}
          options={LONG_TASK_MINUTES.map((mins) => [String(mins), t(`settings.general.notifyLongTaskMin${mins}`)] as const)}
          onChange={(value) => updateApp({ notifyLongTaskMinutes: Number(value) as LongTaskThresholdMinutes })}
        />
      </SettingRow>
      <SettingRow label={t("settings.general.notifyTest")} desc={t("settings.general.notifyTestDesc")}>
        <button
          type="button"
          className="btn small outline"
          disabled={testingNotify}
          onClick={() => {
            if (ctl.preview) {
              pushGlobalToast({ message: t("settings.general.notifyTestSent"), icon: "bell" });
              return;
            }
            setTestingNotify(true);
            void sendTestDesktopNotification(zh).then((sent) => {
              pushGlobalToast({
                message: sent ? t("settings.general.notifyTestSent") : t("settings.general.notifyTestUnavailable"),
                icon: sent ? "bell" : "info",
              });
            }).finally(() => setTestingNotify(false));
          }}
        >
          {t("settings.general.notifyTestBtn")}
        </button>
      </SettingRow>
    </SettingSection>
  </>;
}

const FontSettings = lazyPanel(() => import("./FontSettings").then(module => ({ default: module.FontSettings })));

const UpdateAutomationSettings = lazyPanel(() => import("./UpdateAutomationSettings").then(module => ({ default: module.UpdateAutomationSettings })));

const DockSettings = lazyPanel(() => import("../dock/DockSettings").then(module => ({ default: module.DockSettings })));

const MobileAccessSettings = lazyPanel(() => import("./MobileAccessSettings").then(module => ({ default: module.MobileAccessSettings })));

const WebAccessSettings = lazyPanel(() => import("../web/WebAccessSettings").then(module => ({ default: module.WebAccessSettings })));
