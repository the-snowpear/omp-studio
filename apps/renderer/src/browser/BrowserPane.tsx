import { useEffect, useState } from "react";
import type { ClientBootstrap, StudioClient } from "@omp-studio/client-contract";
import { BrowserStartPanel } from "./ManagedBrowserPane";
import { usePreviewMode } from "../preview/PreviewContext";
import { useSurfaceChrome } from "../dock/SurfaceContext";
import "./browser.css";

interface BrowserPaneProps {
  client: StudioClient;
  /** The live Runtime session. */
  sessionId?: string | undefined;
  /** The chat being viewed; its web pages open as their own dock tabs. */
  chatId?: string | undefined;
  remote?: boolean;
  available: boolean;
  visible: boolean;
  capabilities?: ClientBootstrap["capabilityManifest"] | undefined;
}

/** New runtimes expose descriptors for every backend; Electron availability only authorizes the explicit local adapter. */
export function supportsNativeBrowser(available: boolean, capabilities: ClientBootstrap["capabilityManifest"] | undefined): boolean {
  return available && capabilities?.capabilities.some(item => item.id === "browser.native.open" && item.grade !== "unavailable") === true;
}

export function useManagedBrowserAvailable(available: boolean, capabilities: ClientBootstrap["capabilityManifest"] | undefined): boolean {
  const { preview } = usePreviewMode();
  const api = useSurfaceChrome()?.managedBrowser;
  const [native, setNative] = useState(false);
  const managed = !available || capabilities?.capabilities.some(item => item.id === "browser.managed.prepare" && item.grade !== "unavailable") === true;
  useEffect(() => {
    let current = true;
    if (!api || preview || !managed) { setNative(false); return; }
    void api.available().then(value => { if (current) setNative(value); }, () => { if (current) setNative(false); });
    return () => { current = false; };
  }, [api, managed, preview]);
  return preview || supportsNativeBrowser(available, capabilities) || native;
}

export function BrowserPane(props: BrowserPaneProps) {
  const bound = !props.chatId || props.chatId === props.sessionId;
  return (
    <BrowserStartPanel
      nativeClient={bound && supportsNativeBrowser(props.available, props.capabilities) ? props.client : undefined}
      relayClient={props.available && props.capabilities?.capabilities.some(item => item.id === "browser.relayHost.status" && item.grade !== "unavailable") ? props.client : undefined}
      relaySessionId={props.sessionId}
      remote={props.remote}
      sessionId={props.chatId ?? props.sessionId}
      visible={props.visible}
    />
  );
}
