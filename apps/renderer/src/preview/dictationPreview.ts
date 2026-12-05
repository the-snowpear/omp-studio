import type { DictationConfiguration, DictationLocalModel, DictationProgress } from "@omp-studio/studio-protocol";
import { isZh } from "../i18n";

const localModels: Array<Omit<DictationLocalModel, "languageSupport"> & { coverage: "multilingual" | "english" | "unverified" }> = [
  { id: "whisper-base", label: "Whisper base", mode: "segmented", downloadSize: "~60 MB", coverage: "multilingual" },
  { id: "whisper-small", label: "Whisper small", mode: "segmented", downloadSize: "~190 MB", coverage: "multilingual" },
  { id: "whisper-large-v3-turbo", label: "Whisper large-v3-turbo", mode: "segmented", downloadSize: "~600 MB", coverage: "multilingual" },
  { id: "fluid-speech-pro", label: "Fluid Speech Pro", mode: "segmented", downloadSize: "~800 MB", coverage: "unverified" },
  { id: "parakeet-tdt-0.6b-v2", label: "Parakeet TDT 0.6B v2", mode: "segmented", downloadSize: "~650 MB", coverage: "english" },
  { id: "gigaam-multilingual-v2", label: "GigaAM Multilingual v2", mode: "segmented", downloadSize: "~800 MB", coverage: "unverified" },
  { id: "nemotron-streaming-en-0.6b", label: "Nemotron Speech 0.6B", mode: "streaming", downloadSize: "~630 MB", coverage: "english" },
];

export function getPreviewDictationConfiguration(zh = isZh()): DictationConfiguration {
  return {
    protocolVersion: 2,
    configurationId: "demo-dictation-only",
    available: true,
    enabled: true,
    model: "local/whisper-small",
    localModels: localModels.map(({ coverage, ...model }) => ({
      ...model,
      languageSupport: coverage === "unverified" ? "unknown" : coverage === "english" && zh ? "unsupported" : "supported",
    })),
    language: zh ? "zh" : "en",
    submitTrigger: "never",
    mode: "segmented",
    languageSupport: "supported",
    cloud: false,
    credentials: "local",
    downloadRequired: false,
    sources: { enabled: "global", language: "global", submitTrigger: "default" },
  };
}

export function getPreviewDictationText(zh = isZh()): string {
  return zh
    ? "请检查 session 恢复后，API 配置和附件是否保留。"
    : "Check whether the API configuration and attachments remain intact after restoring the session.";
}

export const PREVIEW_DICTATION_CONFIGURATION: DictationConfiguration = getPreviewDictationConfiguration();
export const PREVIEW_DICTATION_TEXT = getPreviewDictationText();

export const PREVIEW_DICTATION_PREPARATION: DictationProgress = { stage: "initiate", component: "sherpa-onnx-node", loaded: 0, total: 0 };
