import assert from "node:assert/strict";
import { test } from "node:test";

import { TITLEBAR_OVERLAY, TITLEBAR_OVERLAY_HEIGHT } from "../src/titlebar-overlay-shared.js";
import {
  TRAFFIC_LIGHT_POSITION,
  canRecolorTitleBarOverlay,
  floatWindowChromeKind,
  floatWindowChromeOptions,
  usesCustomWindowControls,
  windowChromeOptions,
} from "../src/platform/window-chrome.js";

test("Windows uses hidden titlebar with custom renderer controls and no native overlay", () => {
  assert.deepEqual(windowChromeOptions("win32"), {
    titleBarStyle: "hidden",
  });
  assert.deepEqual(windowChromeOptions("win32", "dark"), {
    titleBarStyle: "hidden",
  });
  assert.equal(usesCustomWindowControls("win32"), true);
  assert.equal(canRecolorTitleBarOverlay("win32"), false);
  assert.equal(floatWindowChromeKind("win32"), "custom-hidden");
  assert.deepEqual(floatWindowChromeOptions("win32", "dark"), { titleBarStyle: "hidden" });
});

test("Linux X11 keeps its colored caption-button overlay", () => {
  assert.deepEqual(windowChromeOptions("linux"), {
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#fbfbfc", symbolColor: "#1d2129", height: 36 },
  });
  assert.deepEqual(windowChromeOptions("linux", "dark"), {
    titleBarStyle: "hidden",
    titleBarOverlay: { ...TITLEBAR_OVERLAY.dark, height: TITLEBAR_OVERLAY_HEIGHT },
  });
  assert.equal(usesCustomWindowControls("linux"), false);
  assert.equal(canRecolorTitleBarOverlay("linux"), true);
  assert.equal(floatWindowChromeKind("linux", { XDG_SESSION_TYPE: "x11" }), "native-hidden");
  assert.equal(floatWindowChromeKind("linux", { WAYLAND_DISPLAY: "wayland-0" }), "frameless");
});

test("macOS keeps the traffic lights, centred in the same bar height, with no colors to set", () => {
  const options = windowChromeOptions("darwin", "dark");
  assert.deepEqual(options, {
    titleBarStyle: "hidden",
    titleBarOverlay: { height: 36 },
    trafficLightPosition: { x: 14, y: 12 },
  });
  assert.equal(TRAFFIC_LIGHT_POSITION.y * 2 + 12, TITLEBAR_OVERLAY_HEIGHT);
  assert.equal(usesCustomWindowControls("darwin"), false);
  assert.equal(canRecolorTitleBarOverlay("darwin"), false);
  assert.equal(floatWindowChromeKind("darwin"), "native-hidden");
});
