import { memo } from "react";
import { ContentView } from "../content";

/** Session files have no workspace base. Relative links must stay in the document. */
export default memo(function ResourceMarkdown({ text }: { text: string }) {
  return <ContentView preset="resource-viewer" text={text} />;
});
