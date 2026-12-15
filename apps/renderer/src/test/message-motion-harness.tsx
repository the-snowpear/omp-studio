// Dev-only entry, excluded from production inputs. Full application, scripted replies.
import { createRoot } from "react-dom/client";
import { App } from "../App";
import { createMessageMotionHost, MOTION_SESSION_ID, MOTION_WORKSPACE_ID } from "./messageMotionHost";
import { updateAppSettings } from "../settings/appSettings";
import { STARTUP_NOTICE_ID, STARTUP_NOTICE_STORAGE_KEY } from "../settings/startupNotice";
import { ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID } from "../onboarding/onboardingState";
import { ConversationWorkspaceStore } from "../conversationWorkspace/store";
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
const zh = query.get("lang") !== "en";
const host = createMessageMotionHost({ zh, empty: query.has("empty"), speed: Number(query.get("speed") ?? 1) || 1 });
localStorage.setItem(STARTUP_NOTICE_STORAGE_KEY, STARTUP_NOTICE_ID);
localStorage.setItem(ONBOARDING_STORAGE_KEY, ONBOARDING_TOUR_ID);
updateAppSettings({ startupPage: "workbench", restoreLastSession: true, language: zh ? "zh" : "en", theme: query.get("theme") === "dark" ? "dark" : "light" });
const writable = new ConversationWorkspaceStore({ getItem: () => null, setItem: (key, value) => localStorage.setItem(key, value) });
writable.open({ targetId: null, workspaceId: MOTION_WORKSPACE_ID, sessionId: MOTION_SESSION_ID }, "current", undefined, zh ? "消息动效" : "Message motion");
writable.flush();

/** Types into the real composer and presses Enter, exactly as a person would. */
function send(text: string) {
  const editor = document.querySelector<HTMLElement>("#composer .chip-composer-editor");
  if (!editor) return false;
  editor.focus();
  document.execCommand("selectAll");
  document.execCommand("insertText", false, text);
  editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
  return true;
}
/** Types without sending, so a still frame can show the draft. */
function type(text: string) {
  const editor = document.querySelector<HTMLElement>("#composer .chip-composer-editor");
  if (!editor) return false;
  editor.focus();
  document.execCommand("selectAll");
  document.execCommand("insertText", false, text);
  return true;
}
/** Freezes every running animation at `ms` from its start (WAAPI and CSS alike). */
/** Pauses the message animations at `ms` into each; the rest of the page keeps running. */
function messageAnimations(): Animation[] {
  return document.getAnimations().filter((animation) => {
    const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
    return target instanceof Element && target.closest(".msg-flight, .ev, .msg-leaving") !== null;
  });
}
function freeze(ms: number) {
  const animations = messageAnimations();
  for (const animation of animations) { animation.pause(); animation.currentTime = ms; }
  return animations.length;
}
function resume() {
  for (const animation of messageAnimations()) animation.play();
}
Object.assign(window, { motionHarness: { ...host, send, type, freeze, resume } });
createRoot(document.getElementById("root")!, { onUncaughtError: (error) => console.error("[motion-harness]", (error as Error)?.stack) }).render(<App client={host.client} />);
