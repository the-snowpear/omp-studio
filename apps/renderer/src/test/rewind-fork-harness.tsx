// Dev-only entry, excluded from production inputs. Full application and real routing.
import { createRoot } from "react-dom/client";
import { App } from "../App";
import { createRewindForkHost, REWIND_SOURCE_ID, REWIND_WORKSPACE_ID } from "./rewindForkHost";
import { updateAppSettings } from "../settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "../onboarding/onboardingState";
import { ConversationWorkspaceStore } from "../conversationWorkspace/store";
import { getDefaultThumbStore } from "../conversation/userMessageThumbs";
import { REWIND_SVG } from "./rewindForkHost";
import { sessionComposerDraftBook } from "../composer/draftStore";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/components.css";
import "../styles/sidebar.css";
import "../styles/workbench.css";
import "../styles/pages.css";
import "../styles/agent-hub.css";
import "../styles/model-picker.css";
import "../styles/btw.css";
import "../styles/typography.css";
import "../styles/tabs.css";
import "../App.css";

const query = new URL(location.href).searchParams;
const preview = query.get("preview") === "1";
const cold = query.has("cold");
const host = createRewindForkHost({ paths: query.has("paths"), legacy: query.has("legacy"), streaming: query.has("stream"), noFiles: query.has("noFiles"), singleClient: query.has("singleClient"), cold, unknownForkSupport: query.has("unknownForkSupport") });
localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
updateAppSettings({ startupPage: "workbench", restoreLastSession: true, language: query.get("lang") === "en" ? "en" : "zh", theme: query.get("theme") === "dark" ? "dark" : "light" });
if (!preview) {
  // Seed via the production store; never restore an unrelated acceptance layout.
  const writable = new ConversationWorkspaceStore({ getItem: () => null, setItem: (key, value) => localStorage.setItem(key, value) });
  const opened = writable.open({ targetId: null, workspaceId: REWIND_WORKSPACE_ID, sessionId: REWIND_SOURCE_ID,
    ...(cold ? { historyId: `history:${REWIND_SOURCE_ID}`, threadId: `thread:${REWIND_SOURCE_ID}` } : {}) }, "current", undefined, "Rewind / Fork acceptance");
  if (query.has("mdi")) writable.float(opened, { x: 60, y: 45, width: 800, height: 680 });
  writable.flush();
}
Object.assign(window, { rewindForkHarness: {
  ...host,
  locale: (language: "zh" | "en") => updateAppSettings({ language }),
  theme: (theme: "light" | "dark") => updateAppSettings({ theme }),
  draft: (id: string) => sessionComposerDraftBook(null, preview).get(id),
  seedThumbs: async () => { const store = getDefaultThumbStore(); for (const id of ["user-first", "user-second"]) await store.save(REWIND_SOURCE_ID, id, [{ label: "图1", image: REWIND_SVG }]); },
  thumbs: (id: string) => getDefaultThumbStore().load(id, ["user-first", "user-second"]),
  state: () => ({ calls: host.calls, sessions: [...host.sessions].map(([id, tree]) => ({ id, items: tree.page().items.map(item => item.itemId) })), streaming: [...host.streams] }),
} });
createRoot(document.getElementById("root")!).render(<App client={host.client} />);
