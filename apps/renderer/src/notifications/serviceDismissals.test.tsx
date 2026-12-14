import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { activityHub } from "./activityStore";
import { DesktopShellBridge } from "./DesktopShellBridge";

const failed = {
  scopeKey: "local:ws", workspaceId: "ws", key: "service:web%3A1:dev",
  kind: "service", label: "dev", state: "failed", active: false, failed: true,
} as const;
const next = { ...failed, key: "service:web%3A2:dev" };

// Separate renderer module instances share the same origin's storage.
let peer: typeof activityHub;
beforeAll(async () => {
  vi.resetModules();
  peer = (await import("./activityStore")).activityHub;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  activityHub.resetForTests();
  peer.resetForTests();
});

function mountBridge() {
  render(<I18nProvider forcedLanguage="en"><DesktopShellBridge /></I18nProvider>);
}

it("persists both dismissals when another window writes just before the first write lands", () => {
  const write = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce((key, value) => {
    peer.dismissFailedService(next);
    write.call(localStorage, key, value);
  });
  activityHub.dismissFailedService(failed);
  activityHub.resetForTests();
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  expect(activityHub.getSnapshot().errorCount).toBe(0);
});

it("catches up on dismissals between loading the store and mounting the shell", () => {
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  activityHub.pushNotification({ kind: "backgroundTask", title: "Failed",
    target: { workspaceId: failed.workspaceId, focusKind: "background-task", itemKey: failed.key } });
  peer.dismissFailedService(failed);
  mountBridge();
  expect(activityHub.getSnapshot().backgroundTasks).toEqual([next]);
  expect(activityHub.getSnapshot().unreadCount).toBe(0);
});

it("keeps a quota-blocked dismissal when another window syncs a different failure", () => {
  mountBridge();
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  const writes = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  activityHub.dismissFailedService(failed);
  expect(activityHub.getSnapshot().backgroundTasks).toEqual([next]);
  peer.dismissFailedService(next);
  const [key, newValue] = writes.mock.calls.at(-1)!;
  act(() => { window.dispatchEvent(new StorageEvent("storage", { key, newValue, storageArea: localStorage })); });
  expect(activityHub.getSnapshot().errorCount).toBe(0);
  activityHub.resetForTests();
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  expect(activityHub.getSnapshot().backgroundTasks).toEqual([failed]);
});

it("keeps a visible workspace dismissed after 512 later failures elsewhere and a restart", () => {
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed]);
  activityHub.dismissFailedService(failed);
  for (let i = 0; i < 512; i++) {
    activityHub.dismissFailedService({ ...failed, scopeKey: "other", workspaceId: "other", key: `service:web%3A${i}:dev` });
  }
  expect(activityHub.getSnapshot().errorCount).toBe(0);
  activityHub.resetForTests();
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  expect(activityHub.getSnapshot().backgroundTasks).toEqual([next]);
});

it("honors v1 dismissals without hiding a new launch of the same service", () => {
  const id = JSON.stringify(["local", failed.workspaceId, failed.key]);
  localStorage.setItem("ompStudio.activity.dismissedServices.v1", JSON.stringify([id]));
  activityHub.resetForTests();
  activityHub.setBackgroundTaskScope(failed.scopeKey, [failed, next]);
  expect(activityHub.getSnapshot().backgroundTasks).toEqual([next]);
});
