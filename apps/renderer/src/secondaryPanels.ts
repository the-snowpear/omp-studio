import { lazyPanel } from "./DeferredPanel";
import type { PageRoute } from "./SecondaryPage";

export const HomePage = lazyPanel(() => import("./HomePage").then(module => ({ default: module.HomePage })));

export const HistoryPage = lazyPanel(() => import("./HistoryPage").then(module => ({ default: module.HistoryPage })));

export const StatisticsPage = lazyPanel(() => import("./StatisticsPage").then(module => ({ default: module.StatisticsPage })));

export const EvaluationPage = lazyPanel(() => import("./evaluation/EvaluationWorkspace").then(module => ({ default: module.EvaluationPage })));

export const CanvasWorkspace = lazyPanel(() => import("./canvas/CanvasWorkspace"));
export const MediaPage = lazyPanel(() => import("./MediaPage").then(module => ({ default: module.MediaPage })));

export const AgentHubPage = lazyPanel(() => import("./AgentHub").then(module => ({ default: module.AgentHubPage })));

export const CapabilitiesPage = lazyPanel(() => import("./CapabilitiesPage").then(module => ({ default: module.CapabilitiesPage })));

export const ModelConfigPage = lazyPanel(() => import("./ModelConfigPage").then(module => ({ default: module.ModelConfigPage })));

export const SettingsPage = lazyPanel(() => import("./SettingsPage").then(module => ({ default: module.SettingsPage })));

export const DiagnosticsPage = lazyPanel(() => import("./DiagnosticsPage").then(module => ({ default: module.DiagnosticsPage })));

const pages = {
  home: HomePage, history: HistoryPage, statistics: StatisticsPage, evaluation: EvaluationPage,
  canvas: CanvasWorkspace, media: MediaPage, "agent-hub": AgentHubPage, capabilities: CapabilitiesPage,
  "model-config": ModelConfigPage, settings: SettingsPage, diagnostics: DiagnosticsPage,
};

export function preloadPage(route: PageRoute) {
  if (route !== "workbench") void pages[route].preload().catch(() => {});
}
