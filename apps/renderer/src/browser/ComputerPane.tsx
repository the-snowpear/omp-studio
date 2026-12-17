import { usePreviewMode } from "../preview/PreviewContext";
import { ComputerWorkspace } from "../computer/ComputerWorkspace";
import type { ComputerPaneProps } from "../computer/types";

export function ComputerPane(props: ComputerPaneProps) {
  const { preview } = usePreviewMode();
  return (
    <ComputerWorkspace
      key={`${preview}:${props.scopeKey ?? ""}:${props.sessionId ?? ""}:${props.previewScenario ?? "running"}`}
      {...props}
    />
  );
}
