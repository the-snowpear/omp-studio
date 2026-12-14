import { memo } from "react";
import { ContentView, type ContentProps } from "./ContentView";

export const ContentInline = memo(function ContentInline({ preset = "tool-output", ...props }: ContentProps & { k?: string }) {
  return <ContentView {...props} preset={preset} inline />;
});
