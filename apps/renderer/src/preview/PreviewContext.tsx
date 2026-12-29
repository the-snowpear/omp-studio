import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { AppLanguage } from "../settings/appSettings";
import { I18nProvider } from "../i18n";
import { resetPreviewUpdate } from "./updatePreview";
import { closeAppUpdateDialog } from "../settings/updateDialogState";
import {
  PREVIEW_MODE_SWITCH_ENABLED,
  previewMarksHidden,
  previewForcedByQuery,
  readStoredPreviewMode,
  writeStoredPreviewMode,
} from "./mode";

export type PreviewModeValue = {
  readonly enabled: boolean;
  readonly preview: boolean;
  /**
   * 是否显示「演示 / 预览」提示。`false` 只出现在带 `?marks=off` 的预览数据
   * 启动（启动预览版.cmd）里：读的是 fixture，但页面按真实产品呈现。
   */
  readonly marks: boolean;
  readonly setPreview: (next: boolean) => void;
  readonly language: AppLanguage | undefined;
  readonly setLanguage: (next: AppLanguage) => void;
};

const PreviewModeContext = createContext<PreviewModeValue>({
  enabled: false,
  preview: false,
  marks: true,
  setPreview: () => undefined,
  language: undefined,
  setLanguage: () => undefined,
});

export function PreviewModeProvider({
  children,
  switchEnabled = PREVIEW_MODE_SWITCH_ENABLED,
}: {
  children: ReactNode;
  /** Tests keep the switch so fixture surfaces stay exercisable after ship. */
  switchEnabled?: boolean;
}) {
  const forced = previewForcedByQuery();
  const [stored, setStored] = useState(() => (forced ? true : (switchEnabled ? readStoredPreviewMode() : false)));
  const preview = forced || (switchEnabled ? stored : false);
  const marks = !previewMarksHidden();
  const [language, setLanguage] = useState<AppLanguage>();

  useEffect(() => {
    document.documentElement.setAttribute("data-preview", preview ? "on" : "off");
    document.documentElement.setAttribute("data-preview-marks", marks ? "on" : "off");
  }, [marks, preview]);

  useEffect(() => {
    if (preview) return () => { resetPreviewUpdate(); closeAppUpdateDialog(); };
  }, [preview]);

  const setPreview = useCallback((next: boolean) => {
    if (!switchEnabled) return;
    if (!next) setLanguage(undefined);
    setStored(next);
    writeStoredPreviewMode(next);
  }, [switchEnabled]);

  const value = useMemo<PreviewModeValue>(
    () => ({ enabled: switchEnabled, preview, marks, setPreview, language, setLanguage }),
    [marks, preview, setPreview, switchEnabled, language],
  );

  return <PreviewModeContext.Provider value={value}>{children}</PreviewModeContext.Provider>;
}

export function usePreviewMode(): PreviewModeValue {
  return useContext(PreviewModeContext);
}

/** Preview language switches stay in this window, without syncing a demo preference to Main. */
export function WorkbenchLanguage({ children }: { children: ReactNode }) {
  const { preview, language } = usePreviewMode();
  return <I18nProvider {...(preview && language ? { forcedLanguage: language } : {})}>{children}</I18nProvider>;
}

/** Parked workspaces keep their own data source while the global switch changes. */
export function PreviewSurface({ preview, children }: { preview: boolean; children: ReactNode }) {
  const mode = usePreviewMode();
  const value = useMemo(() => ({ ...mode, preview }), [mode, preview]);
  return <PreviewModeContext.Provider value={value}>{children}</PreviewModeContext.Provider>;
}
