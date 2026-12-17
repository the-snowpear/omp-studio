import { memo } from "react";
import { ContentView, type ContentProps } from "./ContentView";

export const ContentInline = memo(function ContentInline(props: ContentProps & { k?: string }) {
  return <ContentView {...props} inline />;
});
