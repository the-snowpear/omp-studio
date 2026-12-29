import { useCallback, useState } from "react";
import type { StudioClient } from "@omp-studio/client-contract";
import type { MediaKind, CapabilityManifest } from "@omp-studio/studio-protocol";
import { LiveAudioPane } from "./media/LiveAudioPane";
import { ArtifactLibraryPane } from "./media/ArtifactLibraryPane";
import { useMediaCatalog } from "./media/useMediaCatalog";
import { MediaWorkbench } from "./media/MediaWorkbench";
import { WorkspacePanel, WorkspaceTabs } from "./workspaces/Workspace";
import { PageTabBar } from "./PageTabBar";
import { useI18n } from "./i18n";
import "./media/media.css";
import { setCanvasIntent, takeMediaIntent } from "./pageIntents";

type MediaView = "generate" | "voice" | "library";
const GENERATION_KINDS: readonly MediaKind[] = ["image", "video"];
const VOICE_KINDS: readonly MediaKind[] = ["transcription", "speech"];
const TRANSCRIPTION_KIND: readonly MediaKind[] = ["transcription"];
const SPEECH_KIND: readonly MediaKind[] = ["speech"];
const VIEW_ORDER: readonly MediaView[] = ["generate", "voice", "library"];
const VOICE_ORDER = ["transcription", "speech", "live"] as const;

export function MediaPage({
  client,
  workspaceId,
  sessionId,
  runtimeAvailable = false,
  remote = false,
  capabilities,
  onInsert,
  onRoute,
}: {
  client: StudioClient;
  workspaceId?: string | undefined;
  sessionId?: string | undefined;
  runtimeAvailable?: boolean;
  remote?: boolean;
  capabilities?: CapabilityManifest | undefined;
  onInsert?: (text: string) => void;
  onRoute?: (route: "canvas") => void;
}) {
  const { resolvedLanguage } = useI18n();
  const zh = resolvedLanguage === "zh";
  const [intent] = useState(takeMediaIntent);
  const [view, setView] = useState<MediaView>(() =>
    intent === "live" || VOICE_KINDS.includes(intent) ? "voice" : "generate",
  );
  const [voiceView, setVoiceView] = useState<
    "transcription" | "speech" | "live"
  >(intent === "live" || intent === "speech" ? intent : "transcription");
  const [refresh, setRefresh] = useState(0);
  // Which way the last tab switch went; unset until the first switch so the
  // page's own entrance is not played twice.
  const [dir, setDir] = useState<"fwd" | "back">();
  const [voiceDir, setVoiceDir] = useState<"fwd" | "back">();
  const switchView = (next: MediaView) => {
    if (next === view) return;
    setDir(VIEW_ORDER.indexOf(next) > VIEW_ORDER.indexOf(view) ? "fwd" : "back");
    setView(next);
  };
  const switchVoice = (next: "transcription" | "speech" | "live") => {
    if (next === voiceView) return;
    setVoiceDir(VOICE_ORDER.indexOf(next) > VOICE_ORDER.indexOf(voiceView) ? "fwd" : "back");
    setVoiceView(next);
  };
  const changed = useCallback(() => setRefresh((value) => value + 1), []);
  const catalog = useMediaCatalog(client, workspaceId, runtimeAvailable ? sessionId : undefined, capabilities);
  const common = {
    client, catalog, capabilities,
    workspaceId,
    sessionId,
    available: runtimeAvailable,
    onInsert,
    onArtifactsChanged: changed,
  };
  return (
    <div className="page-wide media-page" data-dir={dir}>
      <PageTabBar<MediaView>
        id="media-workspace"
        ariaLabel={zh ? "媒体工作区" : "Media workspace"}
        value={view}
        onChange={switchView}
        items={[
          { id: "generate", icon: "sparkles", label: zh ? "生成" : "Generate" },
          { id: "voice", icon: "mic", label: zh ? "语音" : "Voice" },
          { id: "library", icon: "layers", label: zh ? "产物库" : "Library" },
        ]}
      />
      <WorkspacePanel
        id="media-workspace"
        name="generate"
        active={view === "generate"}
      >
        <MediaWorkbench
          {...common}
          kinds={GENERATION_KINDS}
          onOpenCanvas={onRoute ? seedArtifactIds => { setCanvasIntent({ newProject: true, seedArtifactIds }); onRoute("canvas"); } : undefined}
          initialType={intent === "video" ? "video" : "image"}
          visible={view === "generate"}
          onOpenLibrary={() => switchView("library")}
        />
      </WorkspacePanel>
      <WorkspacePanel
        id="media-workspace"
        name="voice"
        active={view === "voice"}
      >
        <WorkspaceTabs<"transcription" | "speech" | "live">
          id="media-voice"
          label={zh ? "语音功能" : "Voice tools"}
          value={voiceView}
          onChange={switchVoice}
          items={[
            {
              id: "transcription",
              icon: "transcribe",
              label: zh ? "转写音频" : "Transcribe audio",
            },
            {
              id: "speech",
              icon: "speaker",
              label: zh ? "合成语音" : "Generate speech",
            },
            { id: "live", icon: "mic", label: "Live" },
          ]}
        />
        <div className="media-voice-panes" data-voice-dir={voiceDir}>
        <WorkspacePanel
          id="media-voice"
          name="transcription"
          active={voiceView === "transcription"}
        >
          <MediaWorkbench
            {...common}
            kinds={TRANSCRIPTION_KIND}
            initialType="transcription"
            visible={view === "voice" && voiceView === "transcription"}
            onOpenLibrary={() => switchView("library")}
          />
        </WorkspacePanel>
        <WorkspacePanel
          id="media-voice"
          name="speech"
          active={voiceView === "speech"}
        >
          <MediaWorkbench
            {...common}
            kinds={SPEECH_KIND}
            initialType="speech"
            visible={view === "voice" && voiceView === "speech"}
            onOpenLibrary={() => switchView("library")}
          />
        </WorkspacePanel>
        <WorkspacePanel
          id="media-voice"
          name="live"
          active={voiceView === "live"}
        >
          <LiveAudioPane
            remote={remote}
            nativeAvailable={capabilities?.capabilities.some(row => row.id === "live.audio.prepare" && row.version >= 2 && row.grade !== "unavailable") === true}
            webrtcAvailable={capabilities?.capabilities.some(row => row.id === "live.webrtc.connect" && row.grade !== "unavailable") === true}
            client={client}
            sessionId={sessionId}
            available={runtimeAvailable}
            visible={view === "voice" && voiceView === "live"}
          />
        </WorkspacePanel>
        </div>
      </WorkspacePanel>
      <WorkspacePanel
        id="media-workspace"
        name="library"
        active={view === "library"}
      >
        <ArtifactLibraryPane
          client={client}
          workspaceId={workspaceId}
          sessionId={sessionId}
          refreshKey={refresh}
          visible={view === "library"}
        />
      </WorkspacePanel>
    </div>
  );
}
